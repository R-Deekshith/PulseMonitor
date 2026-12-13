import crypto from 'node:crypto';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import { evaluateHealthTransition, type CheckResult, type MonitorStatus } from '../monitorEngine.ts';
import { getDbPool, withTransaction } from './pool.ts';
import type {
  AlertChannelRecord,
  AuditLogRecord,
  CheckExecutionRecordResult,
  CreateMonitorInput,
  HttpMethod,
  IncidentEventRecord,
  IncidentRecord,
  MonitorCheckRecord,
  MonitorChecksQueryOptions,
  MonitorRecord,
  MonitorType,
  NotificationDeliveryRecord,
  PublicStatusPageSnapshotRecord,
  PublishedSubscriberTarget,
  SchedulerRunRecord,
  StatusPageRecord,
  PulseMonitorStore,
  SubscriberActionResult,
  SubscriberDeliveryRecord,
  SubscriberSubscribeInput,
  SubscriberSubscribeResult,
  UpdateMonitorInput,
  UserProfileRecord,
} from './types.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCHEDULER_ADVISORY_LOCK_KEY = 84729104;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return new Date(val).toISOString();
  return new Date().toISOString();
}

function toNullableIso(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return new Date(val).toISOString();
  return null;
}

function mapUserRow(row: QueryResultRow): UserProfileRecord {
  return {
    uid: String(row.uid),
    email: String(row.email),
    displayName: String(row.display_name),
    plan: 'free',
    accountStatus: String(row.account_status || 'active'),
    monitorLimit: Number(row.monitor_limit),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapMonitorRow(row: QueryResultRow): MonitorRecord {
  return {
    id: String(row.id),
    ownerId: String(row.owner_uid),
    name: String(row.name),
    url: String(row.url),
    type: row.type as MonitorType,
    method: row.method as HttpMethod,
    expectedStatusCodes: Array.isArray(row.expected_status_codes)
      ? row.expected_status_codes.map(Number)
      : [200],
    customHeaders:
      row.custom_headers && typeof row.custom_headers === 'object'
        ? (row.custom_headers as Record<string, string>)
        : {},
    intervalSeconds: Number(row.interval_seconds),
    failureThreshold: Number(row.failure_threshold),
    recoveryThreshold: Number(row.recovery_threshold),
    status: row.status as MonitorStatus,
    consecutiveFailures: Number(row.consecutive_failures),
    consecutiveSuccesses: Number(row.consecutive_successes),
    lastCheckAt: toNullableIso(row.last_check_at),
    lastStatusCode: row.last_status_code !== null && row.last_status_code !== undefined ? Number(row.last_status_code) : null,
    lastResponseTimeMs:
      row.last_response_time_ms !== null && row.last_response_time_ms !== undefined
        ? Number(row.last_response_time_ms)
        : null,
    lastError: row.last_error ? String(row.last_error) : null,
    uptime24h: row.uptime_24h !== null && row.uptime_24h !== undefined ? Number(row.uptime_24h) : null,
    avgLatency24h: row.avg_latency_24h !== null && row.avg_latency_24h !== undefined ? Number(row.avg_latency_24h) : null,
    totalChecks: Number(row.total_checks),
    successfulChecks: Number(row.successful_checks),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapCheckRow(row: QueryResultRow): MonitorCheckRecord {
  return {
    id: String(row.id),
    ownerId: String(row.owner_uid),
    monitorId: String(row.monitor_id),
    checkedAt: toIso(row.checked_at),
    success: Boolean(row.success),
    statusCode: row.status_code !== null && row.status_code !== undefined ? Number(row.status_code) : null,
    responseTimeMs: Number(row.response_time_ms),
    errorCategory: String(row.error_category),
    errorMessage: row.error_message ? String(row.error_message) : null,
  };
}

function mapAlertChannelRow(row: QueryResultRow): AlertChannelRecord {
  return {
    id: String(row.id),
    ownerId: String(row.owner_uid),
    name: String(row.name),
    type: row.type as 'email' | 'webhook',
    target: String(row.target),
    enabled: Boolean(row.enabled),
    notifyDown: Boolean(row.notify_down),
    notifyRecovery: Boolean(row.notify_recovery),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export class PgPulseMonitorStore implements PulseMonitorStore {
  private poolOverride?: Pool;

  constructor(poolOverride?: Pool) {
    this.poolOverride = poolOverride;
  }

  private requirePool(): Pool {
    const pool = this.poolOverride || getDbPool();
    if (!pool) {
      throw new Error('DATABASE_UNCONFIGURED');
    }
    return pool;
  }

  public isConfigured(): boolean {
    return Boolean(this.poolOverride || getDbPool());
  }

  public async checkHealth(): Promise<{ configured: boolean; connected: boolean; error?: string }> {
    const pool = this.poolOverride || getDbPool();
    if (!pool) {
      return { configured: false, connected: false, error: 'DATABASE_URL is not configured.' };
    }
    try {
      await pool.query('SELECT 1 AS ok');
      return { configured: true, connected: true };
    } catch (err) {
      return {
        configured: true,
        connected: false,
        error: err instanceof Error ? err.message : 'Database connection check failed.',
      };
    }
  }

  public async ensureUserProfile(
    uid: string,
    email: string,
    displayName: string,
    defaultMonitorLimit: number,
  ): Promise<UserProfileRecord> {
    const pool = this.requirePool();
    const safeEmail = (email || 'user@example.com').trim().slice(0, 254);
    const safeName = (displayName || safeEmail.split('@')[0] || 'PulseMonitor User').trim().slice(0, 100);
    const boundedLimit = Math.min(Math.max(defaultMonitorLimit, 1), 100);

    const existing = await pool.query('SELECT * FROM users WHERE uid = $1', [uid]);
    if (existing.rows.length > 0) {
      return mapUserRow(existing.rows[0]);
    }

    const res = await pool.query(
      `INSERT INTO users (uid, email, display_name, plan, account_status, monitor_limit)
       VALUES ($1, $2, $3, 'free', 'active', $4)
       ON CONFLICT (uid) DO UPDATE SET
         email = COALESCE(NULLIF(EXCLUDED.email, ''), users.email),
         updated_at = NOW()
       RETURNING *`,
      [uid, safeEmail, safeName, boundedLimit],
    );

    await this.logAuditEvent(uid, 'account.created', 'user', uid, `Created PulseMonitor account for ${safeEmail}`);
    return mapUserRow(res.rows[0]);
  }

  public async getUserProfile(uid: string): Promise<UserProfileRecord | null> {
    const pool = this.requirePool();
    const res = await pool.query('SELECT * FROM users WHERE uid = $1', [uid]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  public async updateUserDisplayName(uid: string, email: string, displayName: string): Promise<UserProfileRecord> {
    const pool = this.requirePool();
    const cleanName = displayName.trim().slice(0, 100);
    const res = await pool.query(
      `UPDATE users
       SET display_name = $2, email = $3, updated_at = NOW()
       WHERE uid = $1
       RETURNING *`,
      [uid, cleanName, email.trim().slice(0, 254)],
    );
    if (res.rows.length === 0) {
      return this.ensureUserProfile(uid, email, cleanName, 10);
    }
    await this.logAuditEvent(uid, 'account.updated', 'user', uid, `Updated display name to ${cleanName}`);
    return mapUserRow(res.rows[0]);
  }

  public async listMonitors(uid: string): Promise<MonitorRecord[]> {
    const pool = this.requirePool();
    const res = await pool.query(
      'SELECT * FROM monitors WHERE owner_uid = $1 ORDER BY created_at DESC',
      [uid],
    );
    return res.rows.map(mapMonitorRow);
  }

  public async getMonitor(uid: string, monitorId: string): Promise<MonitorRecord | null> {
    if (!isValidUuid(monitorId)) return null;
    const pool = this.requirePool();
    const res = await pool.query('SELECT * FROM monitors WHERE id = $1 AND owner_uid = $2', [monitorId, uid]);
    return res.rows[0] ? mapMonitorRow(res.rows[0]) : null;
  }

  public async countUserMonitors(uid: string): Promise<number> {
    const pool = this.requirePool();
    const res = await pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM monitors WHERE owner_uid = $1', [uid]);
    return Number(res.rows[0]?.cnt || 0);
  }

  public async createMonitor(uid: string, input: CreateMonitorInput): Promise<MonitorRecord> {
    const pool = this.requirePool();
    const id = input.id && isValidUuid(input.id) ? input.id : crypto.randomUUID();
    const res = await pool.query(
      `INSERT INTO monitors (
         id, owner_uid, name, url, type, method,
         expected_status_codes, custom_headers, interval_seconds,
         failure_threshold, recovery_threshold, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, 'pending')
       RETURNING *`,
      [
        id,
        uid,
        input.name.trim().slice(0, 120),
        input.url.trim().slice(0, 500),
        input.type,
        input.method,
        input.expectedStatusCodes.slice(0, 10),
        JSON.stringify(input.customHeaders || {}),
        Math.max(300, input.intervalSeconds),
        Math.min(Math.max(input.failureThreshold, 1), 10),
        Math.min(Math.max(input.recoveryThreshold, 1), 10),
      ],
    );
    const created = mapMonitorRow(res.rows[0]);
    await this.logAuditEvent(uid, 'monitor.created', 'monitor', created.id, `Added monitor "${created.name}"`);
    return created;
  }

  public async updateMonitor(uid: string, monitorId: string, input: UpdateMonitorInput): Promise<MonitorRecord | null> {
    if (!isValidUuid(monitorId)) return null;
    const pool = this.requirePool();
    const res = await pool.query(
      `UPDATE monitors
       SET name = $3,
           url = $4,
           type = $5,
           method = $6,
           expected_status_codes = $7,
           custom_headers = $8::jsonb,
           interval_seconds = $9,
           failure_threshold = $10,
           recovery_threshold = $11,
           updated_at = NOW()
       WHERE id = $1 AND owner_uid = $2
       RETURNING *`,
      [
        monitorId,
        uid,
        input.name.trim().slice(0, 120),
        input.url.trim().slice(0, 500),
        input.type,
        input.method,
        input.expectedStatusCodes.slice(0, 10),
        JSON.stringify(input.customHeaders || {}),
        Math.max(300, input.intervalSeconds),
        Math.min(Math.max(input.failureThreshold, 1), 10),
        Math.min(Math.max(input.recoveryThreshold, 1), 10),
      ],
    );
    if (res.rows.length === 0) return null;
    const updated = mapMonitorRow(res.rows[0]);
    await this.logAuditEvent(uid, 'monitor.updated', 'monitor', updated.id, `Updated monitor "${updated.name}"`);
    return updated;
  }

  public async setMonitorPaused(uid: string, monitorId: string, paused: boolean): Promise<MonitorRecord | null> {
    if (!isValidUuid(monitorId)) return null;
    const pool = this.requirePool();
    const existing = await this.getMonitor(uid, monitorId);
    if (!existing) return null;

    const nextStatus: MonitorStatus = paused
      ? 'paused'
      : existing.lastCheckAt
        ? existing.consecutiveFailures >= existing.failureThreshold
          ? 'down'
          : 'operational'
        : 'pending';

    const res = await pool.query(
      `UPDATE monitors SET status = $3, updated_at = NOW()
       WHERE id = $1 AND owner_uid = $2
       RETURNING *`,
      [monitorId, uid, nextStatus],
    );
    if (res.rows.length === 0) return null;
    const updated = mapMonitorRow(res.rows[0]);
    await this.logAuditEvent(
      uid,
      paused ? 'monitor.paused' : 'monitor.resumed',
      'monitor',
      updated.id,
      `${paused ? 'Paused' : 'Resumed'} monitor "${updated.name}"`,
    );
    return updated;
  }

  public async deleteMonitor(uid: string, monitorId: string): Promise<boolean> {
    if (!isValidUuid(monitorId)) return false;
    const pool = this.requirePool();
    const res = await pool.query('DELETE FROM monitors WHERE id = $1 AND owner_uid = $2 RETURNING name', [
      monitorId,
      uid,
    ]);
    if (res.rows.length === 0) return false;
    await this.logAuditEvent(
      uid,
      'monitor.deleted',
      'monitor',
      monitorId,
      `Deleted monitor "${String(res.rows[0].name)}"`,
    );
    return true;
  }

  public async listDueMonitors(options: { forceAll?: boolean; ownerId?: string }): Promise<MonitorRecord[]> {
    const pool = this.requirePool();
    const res = await pool.query(
      `SELECT * FROM monitors
       WHERE status <> 'paused'
         AND ($1::text IS NULL OR owner_uid = $1)
         AND (
           $2::boolean = TRUE
           OR last_check_at IS NULL
           OR last_check_at <= NOW() - ((interval_seconds - 10) * INTERVAL '1 second')
         )
       ORDER BY last_check_at ASC NULLS FIRST`,
      [options.ownerId || null, Boolean(options.forceAll)],
    );
    return res.rows.map(mapMonitorRow);
  }

  public async recordMonitorCheckTransaction(
    monitorId: string,
    ownerUid: string,
    check: CheckResult,
  ): Promise<CheckExecutionRecordResult | null> {
    if (!isValidUuid(monitorId)) return null;
    const pool = this.requirePool();

    return withTransaction(pool, async (client) => {
      const monRes = await client.query(
        'SELECT * FROM monitors WHERE id = $1 AND owner_uid = $2 FOR UPDATE',
        [monitorId, ownerUid],
      );
      if (monRes.rows.length === 0) return null;
      const mon = mapMonitorRow(monRes.rows[0]);

      const activeIncRes = await client.query(
        `SELECT * FROM incidents WHERE monitor_id = $1 AND status = 'active' LIMIT 1`,
        [monitorId],
      );
      const activeInc = activeIncRes.rows[0] || null;

      const transition = evaluateHealthTransition(
        {
          status: mon.status,
          consecutiveFailures: mon.consecutiveFailures,
          consecutiveSuccesses: mon.consecutiveSuccesses,
          failureThreshold: mon.failureThreshold,
          recoveryThreshold: mon.recoveryThreshold,
          hasActiveIncident: Boolean(activeInc),
        },
        check.success,
      );

      const safeLatency = Math.max(0, Math.round(check.responseTimeMs));
      const checkInsert = await client.query(
        `INSERT INTO monitor_checks (
           monitor_id, owner_uid, checked_at, success, status_code, response_time_ms, error_category, error_message
         ) VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          monitorId,
          ownerUid,
          check.checkedAt || new Date().toISOString(),
          check.success,
          check.statusCode,
          safeLatency,
          check.errorCategory.slice(0, 64),
          check.errorMessage ? check.errorMessage.slice(0, 300) : null,
        ],
      );

      const statsRes = await client.query<{ total_24h: string; success_24h: string; avg_lat_24h: string | null }>(
        `SELECT
           COUNT(*)::text AS total_24h,
           COUNT(*) FILTER (WHERE success)::text AS success_24h,
           ROUND(AVG(response_time_ms))::text AS avg_lat_24h
         FROM monitor_checks
         WHERE monitor_id = $1 AND checked_at >= NOW() - INTERVAL '24 hours'`,
        [monitorId],
      );

      const total24h = Number(statsRes.rows[0]?.total_24h || 0);
      const success24h = Number(statsRes.rows[0]?.success_24h || 0);
      const uptime24h = total24h > 0 ? Math.round((success24h / total24h) * 10000) / 100 : null;
      const avgLatency24h = statsRes.rows[0]?.avg_lat_24h !== null ? Number(statsRes.rows[0].avg_lat_24h) : safeLatency;

      const updatedMonRes = await client.query(
        `UPDATE monitors
         SET status = $3,
             consecutive_failures = $4,
             consecutive_successes = $5,
             last_check_at = $6::timestamptz,
             last_status_code = $7,
             last_response_time_ms = $8,
             last_error = $9,
             uptime_24h = $10,
             avg_latency_24h = $11,
             total_checks = total_checks + 1,
             successful_checks = successful_checks + $12,
             updated_at = NOW()
         WHERE id = $1 AND owner_uid = $2
         RETURNING *`,
        [
          monitorId,
          ownerUid,
          transition.nextStatus,
          transition.consecutiveFailures,
          transition.consecutiveSuccesses,
          check.checkedAt || new Date().toISOString(),
          check.statusCode,
          safeLatency,
          check.success ? null : (check.errorMessage || check.errorCategory).slice(0, 300),
          uptime24h,
          avgLatency24h,
          check.success ? 1 : 0,
        ],
      );

      let incidentId: string | null = activeInc ? String(activeInc.id) : null;
      let openedIncident = false;
      let resolvedIncident = false;
      let durationSeconds: number | null = null;

      if (transition.incidentAction === 'open' && !activeInc) {
        const reason = (check.errorMessage || `Monitor failed with ${check.errorCategory}`).slice(0, 300);
        const newIncId = crypto.randomUUID();
        await client.query(
          `INSERT INTO incidents (id, monitor_id, owner_uid, monitor_name, status, started_at, reason)
           VALUES ($1, $2, $3, $4, 'active', NOW(), $5)`,
          [newIncId, monitorId, ownerUid, mon.name, reason],
        );
        await client.query(
          `INSERT INTO incident_events (incident_id, event_type, message)
           VALUES ($1, 'opened', $2)`,
          [newIncId, reason],
        );
        incidentId = newIncId;
        openedIncident = true;
      } else if (transition.incidentAction === 'resolve' && activeInc) {
        const resolvedRes = await client.query<{ duration_seconds: number }>(
          `UPDATE incidents
           SET status = 'resolved',
               resolved_at = NOW(),
               duration_seconds = GREATEST(1, ROUND(EXTRACT(EPOCH FROM (NOW() - started_at))))::integer,
               updated_at = NOW()
           WHERE id = $1 AND owner_uid = $2
           RETURNING duration_seconds`,
          [activeInc.id, ownerUid],
        );
        durationSeconds = resolvedRes.rows[0]?.duration_seconds ?? 1;
        await client.query(
          `INSERT INTO incident_events (incident_id, event_type, message)
           VALUES ($1, 'resolved', $2)`,
          [
            activeInc.id,
            `Recovered with HTTP ${check.statusCode ?? 'OK'} in ${safeLatency} ms.`,
          ],
        );
        incidentId = String(activeInc.id);
        resolvedIncident = true;
      }

      return {
        monitor: mapMonitorRow(updatedMonRes.rows[0]),
        check: mapCheckRow(checkInsert.rows[0]),
        incidentId,
        openedIncident,
        resolvedIncident,
        durationSeconds,
      };
    });
  }

  public async listMonitorChecks(
    uid: string,
    monitorId: string,
    options: MonitorChecksQueryOptions = {},
  ): Promise<{ checks: MonitorCheckRecord[]; total: number }> {
    if (!isValidUuid(monitorId)) return { checks: [], total: 0 };
    const pool = this.requirePool();
    const limit = Math.min(Math.max(options.limit ?? 250, 1), 500);
    const page = Math.max(options.page ?? 1, 1);
    const offset = (page - 1) * limit;

    const startIso = options.startDate ? new Date(options.startDate).toISOString() : null;
    const endIso = options.endDate ? new Date(options.endDate).toISOString() : null;

    const countRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM monitor_checks
       WHERE monitor_id = $1 AND owner_uid = $2
         AND ($3::timestamptz IS NULL OR checked_at >= $3::timestamptz)
         AND ($4::timestamptz IS NULL OR checked_at <= $4::timestamptz)`,
      [monitorId, uid, startIso, endIso],
    );

    const rowsRes = await pool.query(
      `SELECT * FROM monitor_checks
       WHERE monitor_id = $1 AND owner_uid = $2
         AND ($3::timestamptz IS NULL OR checked_at >= $3::timestamptz)
         AND ($4::timestamptz IS NULL OR checked_at <= $4::timestamptz)
       ORDER BY checked_at DESC
       LIMIT $5 OFFSET $6`,
      [monitorId, uid, startIso, endIso, limit, offset],
    );

    return {
      checks: rowsRes.rows.map(mapCheckRow),
      total: Number(countRes.rows[0]?.cnt || 0),
    };
  }

  public async cleanupOldChecks(uid: string, retentionDays: number): Promise<number> {
    const pool = this.requirePool();
    const safeDays = Math.min(Math.max(Math.round(retentionDays), 1), 365);
    const res = await pool.query(
      `DELETE FROM monitor_checks
       WHERE owner_uid = $1
         AND checked_at < NOW() - ($2::integer * INTERVAL '1 day')`,
      [uid, safeDays],
    );
    const removed = res.rowCount ?? 0;
    if (removed > 0) {
      await this.logAuditEvent(
        uid,
        'retention.cleanup',
        'monitorChecks',
        null,
        `Cleaned up ${removed} check record(s) older than ${safeDays} days`,
      );
    }
    return removed;
  }

  private async hydrateIncidents(pool: Pool, rows: QueryResultRow[]): Promise<IncidentRecord[]> {
    if (rows.length === 0) return [];
    const incidentIds = rows.map((r) => String(r.id));
    const eventsRes = await pool.query(
      `SELECT * FROM incident_events
       WHERE incident_id = ANY($1::uuid[])
       ORDER BY created_at ASC`,
      [incidentIds],
    );

    const eventMap = new Map<string, IncidentEventRecord[]>();
    for (const ev of eventsRes.rows) {
      const incId = String(ev.incident_id);
      const list = eventMap.get(incId) || [];
      list.push({
        id: String(ev.id),
        type: ev.event_type as 'opened' | 'update' | 'resolved',
        message: String(ev.message),
        timestamp: toIso(ev.created_at),
      });
      eventMap.set(incId, list);
    }

    return rows.map((row) => ({
      id: String(row.id),
      ownerId: String(row.owner_uid),
      monitorId: String(row.monitor_id),
      monitorName: String(row.monitor_name),
      status: row.status as 'active' | 'resolved',
      startedAt: toIso(row.started_at),
      resolvedAt: toNullableIso(row.resolved_at),
      durationSeconds:
        row.duration_seconds !== null && row.duration_seconds !== undefined ? Number(row.duration_seconds) : null,
      reason: String(row.reason),
      events: eventMap.get(String(row.id)) || [],
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    }));
  }

  public async listIncidents(uid: string): Promise<IncidentRecord[]> {
    const pool = this.requirePool();
    const res = await pool.query(
      'SELECT * FROM incidents WHERE owner_uid = $1 ORDER BY started_at DESC LIMIT 100',
      [uid],
    );
    return this.hydrateIncidents(pool, res.rows);
  }

  public async addIncidentEvent(uid: string, incidentId: string, message: string): Promise<IncidentRecord | null> {
    if (!isValidUuid(incidentId)) return null;
    const pool = this.requirePool();
    const cleanMessage = message.trim().slice(0, 240);
    if (!cleanMessage) return null;

    const incRes = await pool.query(
      'SELECT * FROM incidents WHERE id = $1 AND owner_uid = $2',
      [incidentId, uid],
    );
    if (incRes.rows.length === 0) return null;

    await pool.query(
      `INSERT INTO incident_events (incident_id, event_type, message) VALUES ($1, 'update', $2)`,
      [incidentId, cleanMessage],
    );
    await pool.query('UPDATE incidents SET updated_at = NOW() WHERE id = $1 AND owner_uid = $2', [incidentId, uid]);

    const refreshed = await pool.query('SELECT * FROM incidents WHERE id = $1 AND owner_uid = $2', [incidentId, uid]);
    const hydrated = await this.hydrateIncidents(pool, refreshed.rows);
    return hydrated[0] || null;
  }

  public async resolveIncident(uid: string, incidentId: string): Promise<IncidentRecord | null> {
    if (!isValidUuid(incidentId)) return null;
    const pool = this.requirePool();

    const updated = await withTransaction(pool, async (client) => {
      const res = await client.query(
        `UPDATE incidents
         SET status = 'resolved',
             resolved_at = NOW(),
             duration_seconds = GREATEST(1, ROUND(EXTRACT(EPOCH FROM (NOW() - started_at))))::integer,
             updated_at = NOW()
         WHERE id = $1 AND owner_uid = $2 AND status = 'active'
         RETURNING *`,
        [incidentId, uid],
      );
      if (res.rows.length === 0) {
        const existing = await client.query('SELECT * FROM incidents WHERE id = $1 AND owner_uid = $2', [
          incidentId,
          uid,
        ]);
        return existing.rows[0] || null;
      }

      await client.query(
        `INSERT INTO incident_events (incident_id, event_type, message)
         VALUES ($1, 'resolved', 'Marked resolved by operator.')`,
        [incidentId],
      );
      return res.rows[0];
    });

    if (!updated) return null;
    await this.logAuditEvent(
      uid,
      'incident.resolved',
      'incident',
      incidentId,
      `Resolved incident for "${String(updated.monitor_name)}"`,
    );
    const hydrated = await this.hydrateIncidents(pool, [updated]);
    return hydrated[0] || null;
  }

  public async listAlertChannels(uid: string): Promise<AlertChannelRecord[]> {
    const pool = this.requirePool();
    const res = await pool.query(
      'SELECT * FROM alert_channels WHERE owner_uid = $1 ORDER BY created_at DESC LIMIT 50',
      [uid],
    );
    return res.rows.map(mapAlertChannelRow);
  }

  public async getEnabledChannelsForEvent(uid: string, eventType: 'down' | 'recovery'): Promise<AlertChannelRecord[]> {
    const pool = this.requirePool();
    const flagColumn = eventType === 'down' ? 'notify_down' : 'notify_recovery';
    const res = await pool.query(
      `SELECT * FROM alert_channels
       WHERE owner_uid = $1 AND enabled = TRUE AND ${flagColumn} = TRUE
       ORDER BY created_at ASC`,
      [uid],
    );
    return res.rows.map(mapAlertChannelRow);
  }

  public async createAlertChannel(
    uid: string,
    input: { id?: string; name: string; type: 'email' | 'webhook'; target: string; notifyDown: boolean; notifyRecovery: boolean },
  ): Promise<AlertChannelRecord> {
    const pool = this.requirePool();
    const id = input.id && isValidUuid(input.id) ? input.id : crypto.randomUUID();
    const res = await pool.query(
      `INSERT INTO alert_channels (id, owner_uid, name, type, target, enabled, notify_down, notify_recovery)
       VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)
       RETURNING *`,
      [
        id,
        uid,
        input.name.trim().slice(0, 100),
        input.type,
        input.target.trim().slice(0, 300),
        Boolean(input.notifyDown),
        Boolean(input.notifyRecovery),
      ],
    );
    const created = mapAlertChannelRow(res.rows[0]);
    await this.logAuditEvent(
      uid,
      'alert_channel.created',
      'alertChannel',
      created.id,
      `Added ${created.type} channel "${created.name}"`,
    );
    return created;
  }

  public async updateAlertChannel(
    uid: string,
    channelId: string,
    updates: { enabled?: boolean; notifyDown?: boolean; notifyRecovery?: boolean; name?: string },
  ): Promise<AlertChannelRecord | null> {
    if (!isValidUuid(channelId)) return null;
    const pool = this.requirePool();
    const res = await pool.query(
      `UPDATE alert_channels
       SET enabled = COALESCE($3, enabled),
           notify_down = COALESCE($4, notify_down),
           notify_recovery = COALESCE($5, notify_recovery),
           name = COALESCE($6, name),
           updated_at = NOW()
       WHERE id = $1 AND owner_uid = $2
       RETURNING *`,
      [
        channelId,
        uid,
        updates.enabled ?? null,
        updates.notifyDown ?? null,
        updates.notifyRecovery ?? null,
        updates.name ? updates.name.trim().slice(0, 100) : null,
      ],
    );
    return res.rows[0] ? mapAlertChannelRow(res.rows[0]) : null;
  }

  public async deleteAlertChannel(uid: string, channelId: string): Promise<boolean> {
    if (!isValidUuid(channelId)) return false;
    const pool = this.requirePool();
    const res = await pool.query(
      'DELETE FROM alert_channels WHERE id = $1 AND owner_uid = $2 RETURNING name',
      [channelId, uid],
    );
    if (res.rows.length === 0) return false;
    await this.logAuditEvent(
      uid,
      'alert_channel.deleted',
      'alertChannel',
      channelId,
      `Removed alert channel "${String(res.rows[0].name)}"`,
    );
    return true;
  }

  public async recordNotificationDelivery(
    uid: string,
    delivery: {
      incidentId: string | null;
      channelId: string | null;
      channelType: 'email' | 'webhook';
      eventType: 'down' | 'recovery' | 'test';
      status: 'sent' | 'failed' | 'skipped';
      attempts: number;
      errorMessage?: string;
    },
  ): Promise<NotificationDeliveryRecord> {
    const pool = this.requirePool();
    const safeIncidentId = delivery.incidentId && isValidUuid(delivery.incidentId) ? delivery.incidentId : null;
    const safeChannelId = delivery.channelId && isValidUuid(delivery.channelId) ? delivery.channelId : null;
    const res = await pool.query(
      `INSERT INTO notification_deliveries (
         owner_uid, incident_id, channel_id, channel_type, event_type, status, attempts, error_message
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        uid,
        safeIncidentId,
        safeChannelId,
        delivery.channelType,
        delivery.eventType,
        delivery.status,
        Math.max(0, Math.round(delivery.attempts)),
        delivery.errorMessage ? delivery.errorMessage.slice(0, 300) : null,
      ],
    );
    const row = res.rows[0];
    return {
      id: String(row.id),
      ownerId: String(row.owner_uid),
      incidentId: row.incident_id ? String(row.incident_id) : null,
      channelId: row.channel_id ? String(row.channel_id) : null,
      channelType: row.channel_type as 'email' | 'webhook',
      eventType: row.event_type as 'down' | 'recovery' | 'test',
      status: row.status as 'sent' | 'failed' | 'skipped',
      attempts: Number(row.attempts),
      errorMessage: row.error_message ? String(row.error_message) : null,
      sentAt: toIso(row.sent_at),
    };
  }

  public async listNotificationDeliveries(uid: string): Promise<NotificationDeliveryRecord[]> {
    const pool = this.requirePool();
    const res = await pool.query(
      'SELECT * FROM notification_deliveries WHERE owner_uid = $1 ORDER BY sent_at DESC LIMIT 50',
      [uid],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      ownerId: String(row.owner_uid),
      incidentId: row.incident_id ? String(row.incident_id) : null,
      channelId: row.channel_id ? String(row.channel_id) : null,
      channelType: row.channel_type as 'email' | 'webhook',
      eventType: row.event_type as 'down' | 'recovery' | 'test',
      status: row.status as 'sent' | 'failed' | 'skipped',
      attempts: Number(row.attempts),
      errorMessage: row.error_message ? String(row.error_message) : null,
      sentAt: toIso(row.sent_at),
    }));
  }

  public async listStatusPages(uid: string): Promise<StatusPageRecord[]> {
    const pool = this.requirePool();
    const pagesRes = await pool.query(
      'SELECT * FROM status_pages WHERE owner_uid = $1 ORDER BY created_at DESC LIMIT 20',
      [uid],
    );
    if (pagesRes.rows.length === 0) return [];
    const pageIds = pagesRes.rows.map((p) => String(p.id));
    const linksRes = await pool.query<{ status_page_id: string; monitor_id: string }>(
      `SELECT status_page_id, monitor_id
       FROM status_page_monitors
       WHERE status_page_id = ANY($1::uuid[])
       ORDER BY display_order ASC`,
      [pageIds],
    );

    const monitorMap = new Map<string, string[]>();
    for (const l of linksRes.rows) {
      const list = monitorMap.get(String(l.status_page_id)) || [];
      list.push(String(l.monitor_id));
      monitorMap.set(String(l.status_page_id), list);
    }

    return pagesRes.rows.map((row) => ({
      id: String(row.id),
      ownerId: String(row.owner_uid),
      slug: String(row.slug),
      title: String(row.title),
      description: String(row.description || ''),
      monitorIds: monitorMap.get(String(row.id)) || [],
      isPublished: Boolean(row.is_published),
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    }));
  }

  public async saveStatusPage(
    uid: string,
    input: {
      id?: string;
      slug: string;
      title: string;
      description: string;
      monitorIds: string[];
      isPublished: boolean;
    },
  ): Promise<StatusPageRecord> {
    const pool = this.requirePool();
    const cleanSlug = input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);

    if (cleanSlug.length < 2) {
      throw new Error('Status page slug must be at least 2 characters (lowercase letters, numbers, hyphens).');
    }

    const pageId = input.id && isValidUuid(input.id) ? input.id : undefined;

    const saved = await withTransaction(pool, async (client) => {
      const slugClaim = await client.query<{ id: string; owner_uid: string }>(
        'SELECT id, owner_uid FROM status_pages WHERE slug = $1',
        [cleanSlug],
      );
      if (slugClaim.rows.length > 0) {
        const claimed = slugClaim.rows[0];
        if (claimed.owner_uid !== uid || (pageId && claimed.id !== pageId)) {
          throw new Error('That status page URL slug is already taken. Please choose another.');
        }
      }

      let row: QueryResultRow;
      if (pageId) {
        const upd = await client.query(
          `UPDATE status_pages
           SET slug = $3, title = $4, description = $5, is_published = $6, updated_at = NOW()
           WHERE id = $1 AND owner_uid = $2
           RETURNING *`,
          [
            pageId,
            uid,
            cleanSlug,
            input.title.trim().slice(0, 120),
            input.description.trim().slice(0, 400),
            Boolean(input.isPublished),
          ],
        );
        if (upd.rows.length === 0) {
          throw new Error('Status page not found.');
        }
        row = upd.rows[0];
      } else {
        const newId = crypto.randomUUID();
        const ins = await client.query(
          `INSERT INTO status_pages (id, owner_uid, slug, title, description, is_published)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING *`,
          [
            newId,
            uid,
            cleanSlug,
            input.title.trim().slice(0, 120),
            input.description.trim().slice(0, 400),
            Boolean(input.isPublished),
          ],
        );
        row = ins.rows[0];
      }

      const resolvedPageId = String(row.id);

      // Verify every monitorId belongs to this owner before linking
      const validMonitorIds = input.monitorIds.filter(isValidUuid).slice(0, 20);
      await client.query('DELETE FROM status_page_monitors WHERE status_page_id = $1', [resolvedPageId]);

      if (validMonitorIds.length > 0) {
        const ownedRes = await client.query<{ id: string }>(
          'SELECT id FROM monitors WHERE owner_uid = $1 AND id = ANY($2::uuid[])',
          [uid, validMonitorIds],
        );
        const ownedSet = new Set(ownedRes.rows.map((r) => String(r.id)));
        const orderedOwned = validMonitorIds.filter((id) => ownedSet.has(id));
        for (let idx = 0; idx < orderedOwned.length; idx++) {
          await client.query(
            `INSERT INTO status_page_monitors (status_page_id, monitor_id, display_order)
             VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
            [resolvedPageId, orderedOwned[idx], idx],
          );
        }
      }

      const finalLinks = await client.query<{ monitor_id: string }>(
        'SELECT monitor_id FROM status_page_monitors WHERE status_page_id = $1 ORDER BY display_order ASC',
        [resolvedPageId],
      );

      return {
        id: resolvedPageId,
        ownerId: String(row.owner_uid),
        slug: String(row.slug),
        title: String(row.title),
        description: String(row.description || ''),
        monitorIds: finalLinks.rows.map((r) => String(r.monitor_id)),
        isPublished: Boolean(row.is_published),
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
      };
    });

    await this.logAuditEvent(
      uid,
      pageId ? 'status_page.updated' : 'status_page.created',
      'statusPage',
      saved.id,
      `${saved.isPublished ? 'Published' : 'Saved draft'} status page "/status/${saved.slug}"`,
    );
    return saved;
  }

  public async deleteStatusPage(uid: string, pageId: string): Promise<boolean> {
    if (!isValidUuid(pageId)) return false;
    const pool = this.requirePool();
    const res = await pool.query(
      'DELETE FROM status_pages WHERE id = $1 AND owner_uid = $2 RETURNING slug',
      [pageId, uid],
    );
    if (res.rows.length === 0) return false;
    await this.logAuditEvent(
      uid,
      'status_page.deleted',
      'statusPage',
      pageId,
      `Deleted status page "/status/${String(res.rows[0].slug)}"`,
    );
    return true;
  }

  public async getPublicStatusPage(slug: string): Promise<PublicStatusPageSnapshotRecord | null> {
    const cleanSlug = slug.trim().toLowerCase();
    if (!/^[a-z0-9-]{2,64}$/.test(cleanSlug)) return null;
    const pool = this.requirePool();

    const pageRes = await pool.query(
      'SELECT * FROM status_pages WHERE slug = $1 AND is_published = TRUE',
      [cleanSlug],
    );
    if (pageRes.rows.length === 0) return null;
    const page = pageRes.rows[0];

    const monitorsRes = await pool.query(
      `SELECT m.id, m.name, m.status, m.uptime_24h, m.avg_latency_24h, m.last_check_at
       FROM status_page_monitors spm
       JOIN monitors m ON m.id = spm.monitor_id
       WHERE spm.status_page_id = $1
       ORDER BY spm.display_order ASC`,
      [page.id],
    );

    const monitors = monitorsRes.rows.map((m) => ({
      id: String(m.id),
      name: String(m.name),
      status: m.status as MonitorStatus,
      uptime24h: m.uptime_24h !== null && m.uptime_24h !== undefined ? Number(m.uptime_24h) : null,
      avgLatency24h: m.avg_latency_24h !== null && m.avg_latency_24h !== undefined ? Number(m.avg_latency_24h) : null,
      lastCheckAt: toNullableIso(m.last_check_at),
    }));

    const monitorIds = monitors.map((m) => m.id);
    const incidentsRes =
      monitorIds.length > 0
        ? await pool.query(
            `SELECT id, monitor_name, status, reason, started_at, resolved_at, duration_seconds
             FROM incidents
             WHERE monitor_id = ANY($1::uuid[])
             ORDER BY started_at DESC
             LIMIT 10`,
            [monitorIds],
          )
        : { rows: [] };

    const hasDown = monitors.some((m) => m.status === 'down');
    const hasDegraded = monitors.some((m) => m.status === 'degraded');
    const hasOperational = monitors.some((m) => m.status === 'operational');
    const overallStatus = hasDown
      ? 'down'
      : hasDegraded
        ? 'degraded'
        : hasOperational
          ? 'operational'
          : 'pending';

    return {
      slug: String(page.slug),
      title: String(page.title),
      description: String(page.description || ''),
      isPublished: Boolean(page.is_published),
      overallStatus,
      monitors,
      recentIncidents: incidentsRes.rows.map((inc) => ({
        id: String(inc.id),
        monitorName: String(inc.monitor_name),
        status: inc.status as 'active' | 'resolved',
        reason: String(inc.reason),
        startedAt: toIso(inc.started_at),
        resolvedAt: toNullableIso(inc.resolved_at),
        durationSeconds:
          inc.duration_seconds !== null && inc.duration_seconds !== undefined ? Number(inc.duration_seconds) : null,
      })),
      updatedAt: toIso(page.updated_at),
    };
  }

  public async subscribeToStatusPage(
    slug: string,
    email: string,
    tokens: SubscriberSubscribeInput,
  ): Promise<SubscriberSubscribeResult> {
    const cleanSlug = slug.trim().toLowerCase();
    const cleanEmail = email.trim().toLowerCase().slice(0, 254);
    const pool = this.requirePool();

    return withTransaction(pool, async (client) => {
      const pageRes = await client.query<{ id: string; slug: string; title: string }>(
        'SELECT id, slug, title FROM status_pages WHERE slug = $1 AND is_published = TRUE',
        [cleanSlug],
      );
      if (pageRes.rows.length === 0) {
        throw new Error('Status page not found or unpublished.');
      }
      const page = pageRes.rows[0];

      const existingRes = await client.query<{ id: string; status: string; confirmed_at: unknown; unsubscribed_at: unknown }>(
        `SELECT id, status, confirmed_at, unsubscribed_at
         FROM subscribers
         WHERE status_page_id = $1 AND email = $2
         FOR UPDATE`,
        [page.id, cleanEmail],
      );

      if (existingRes.rows.length > 0) {
        const sub = existingRes.rows[0];
        if (sub.status === 'active' && sub.confirmed_at && !sub.unsubscribed_at) {
          return {
            outcome: 'already_active',
            statusPageId: String(page.id),
            statusPageSlug: String(page.slug),
            statusPageTitle: String(page.title),
            subscriberId: String(sub.id),
          };
        }

        await client.query(
          `UPDATE subscribers
           SET status = 'pending',
               confirm_token_hash = $2,
               confirm_token_expires_at = $3::timestamptz,
               confirmed_at = NULL,
               unsubscribe_token_hash = $4,
               unsubscribed_at = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [sub.id, tokens.confirmTokenHash, tokens.confirmExpiresAt, tokens.unsubscribeTokenHash],
        );

        return {
          outcome: 'reissued_pending',
          statusPageId: String(page.id),
          statusPageSlug: String(page.slug),
          statusPageTitle: String(page.title),
          subscriberId: String(sub.id),
        };
      }

      const insRes = await client.query<{ id: string }>(
        `INSERT INTO subscribers (
           status_page_id, email, status, confirm_token_hash, confirm_token_expires_at, unsubscribe_token_hash
         ) VALUES ($1, $2, 'pending', $3, $4::timestamptz, $5)
         RETURNING id`,
        [page.id, cleanEmail, tokens.confirmTokenHash, tokens.confirmExpiresAt, tokens.unsubscribeTokenHash],
      );

      return {
        outcome: 'created_pending',
        statusPageId: String(page.id),
        statusPageSlug: String(page.slug),
        statusPageTitle: String(page.title),
        subscriberId: String(insRes.rows[0].id),
      };
    });
  }

  public async confirmStatusPageSubscriber(tokenHash: string): Promise<SubscriberActionResult> {
    if (!tokenHash) return { ok: false, reason: 'invalid_token' };
    const pool = this.requirePool();

    const lookup = await pool.query<{
      id: string;
      status: string;
      confirm_token_expires_at: unknown;
      slug: string;
      title: string;
      is_published: boolean;
    }>(
      `SELECT s.id, s.status, s.confirm_token_expires_at, sp.slug, sp.title, sp.is_published
       FROM subscribers s
       JOIN status_pages sp ON sp.id = s.status_page_id
       WHERE s.confirm_token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );

    if (lookup.rows.length === 0) {
      return { ok: false, reason: 'invalid_token' };
    }

    const row = lookup.rows[0];
    if (!row.is_published) {
      return { ok: false, reason: 'page_unavailable' };
    }

    const expiresAtMs = row.confirm_token_expires_at ? new Date(String(row.confirm_token_expires_at)).getTime() : 0;
    if (!expiresAtMs || expiresAtMs <= Date.now()) {
      return {
        ok: false,
        reason: 'expired_token',
        statusPageSlug: String(row.slug),
        statusPageTitle: String(row.title),
      };
    }

    if (row.status === 'active') {
      return {
        ok: true,
        alreadyDone: true,
        statusPageSlug: String(row.slug),
        statusPageTitle: String(row.title),
      };
    }

    await pool.query(
      `UPDATE subscribers
       SET status = 'active',
           confirmed_at = COALESCE(confirmed_at, NOW()),
           unsubscribed_at = NULL,
           confirm_token_hash = NULL,
           confirm_token_expires_at = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [row.id],
    );

    return {
      ok: true,
      alreadyDone: false,
      statusPageSlug: String(row.slug),
      statusPageTitle: String(row.title),
    };
  }

  public async unsubscribeStatusPageSubscriber(tokenHash: string): Promise<SubscriberActionResult> {
    if (!tokenHash) return { ok: false, reason: 'invalid_token' };
    const pool = this.requirePool();

    const lookup = await pool.query<{
      id: string;
      status: string;
      slug: string;
      title: string;
    }>(
      `SELECT s.id, s.status, sp.slug, sp.title
       FROM subscribers s
       JOIN status_pages sp ON sp.id = s.status_page_id
       WHERE s.unsubscribe_token_hash = $1
          OR EXISTS (
            SELECT 1
            FROM subscriber_notification_deliveries snd
            WHERE snd.subscriber_id = s.id AND snd.unsubscribe_token_hash = $1
          )
       LIMIT 1`,
      [tokenHash],
    );

    if (lookup.rows.length === 0) {
      return { ok: false, reason: 'invalid_token' };
    }

    const row = lookup.rows[0];
    if (row.status === 'unsubscribed') {
      return {
        ok: true,
        alreadyDone: true,
        statusPageSlug: String(row.slug),
        statusPageTitle: String(row.title),
      };
    }

    await pool.query(
      `UPDATE subscribers
       SET status = 'unsubscribed',
           unsubscribed_at = NOW(),
           confirm_token_hash = NULL,
           confirm_token_expires_at = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [row.id],
    );

    return {
      ok: true,
      alreadyDone: false,
      statusPageSlug: String(row.slug),
      statusPageTitle: String(row.title),
    };
  }

  public async listPublishedSubscriberTargetsForMonitor(
    monitorId: string,
    incidentId: string | null,
    eventType: 'down' | 'recovery',
  ): Promise<PublishedSubscriberTarget[]> {
    if (!isValidUuid(monitorId)) return [];
    const pool = this.requirePool();
    const safeIncidentId = incidentId && isValidUuid(incidentId) ? incidentId : null;

    const res = await pool.query<{
      subscriber_id: string;
      email: string;
      status_page_id: string;
      status_page_slug: string;
      status_page_title: string;
    }>(
      `SELECT
         s.id AS subscriber_id,
         s.email AS email,
         sp.id AS status_page_id,
         sp.slug AS status_page_slug,
         sp.title AS status_page_title
       FROM status_page_monitors spm
       JOIN status_pages sp ON sp.id = spm.status_page_id
       JOIN subscribers s ON s.status_page_id = sp.id
       WHERE spm.monitor_id = $1
         AND sp.is_published = TRUE
         AND s.status = 'active'
         AND s.confirmed_at IS NOT NULL
         AND s.unsubscribed_at IS NULL
         AND (
           $2::uuid IS NULL
           OR NOT EXISTS (
             SELECT 1
             FROM subscriber_notification_deliveries snd
             WHERE snd.subscriber_id = s.id
               AND snd.incident_id = $2::uuid
               AND snd.event_type = $3
               AND snd.status = 'sent'
           )
         )
       ORDER BY sp.created_at ASC, s.created_at ASC`,
      [monitorId, safeIncidentId, eventType],
    );

    return res.rows.map((row) => ({
      subscriberId: String(row.subscriber_id),
      email: String(row.email),
      statusPageId: String(row.status_page_id),
      statusPageSlug: String(row.status_page_slug),
      statusPageTitle: String(row.status_page_title),
    }));
  }

  public async recordSubscriberNotificationDelivery(delivery: {
    statusPageId: string;
    subscriberId: string;
    incidentId: string | null;
    eventType: 'confirm' | 'down' | 'recovery';
    status: 'sent' | 'failed' | 'skipped';
    attempts: number;
    errorMessage?: string;
    unsubscribeTokenHash?: string;
  }): Promise<SubscriberDeliveryRecord> {
    const pool = this.requirePool();
    const safeIncidentId = delivery.incidentId && isValidUuid(delivery.incidentId) ? delivery.incidentId : null;
    const res = await pool.query(
      `INSERT INTO subscriber_notification_deliveries (
         status_page_id, subscriber_id, incident_id, event_type, status, attempts, error_message, unsubscribe_token_hash
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (subscriber_id, incident_id, event_type)
       WHERE incident_id IS NOT NULL AND status = 'sent'
       DO NOTHING
       RETURNING id, status_page_id, subscriber_id, incident_id, event_type, status, attempts, error_message, sent_at`,
      [
        delivery.statusPageId,
        delivery.subscriberId,
        safeIncidentId,
        delivery.eventType,
        delivery.status,
        Math.max(0, Math.round(delivery.attempts)),
        delivery.errorMessage ? delivery.errorMessage.slice(0, 300) : null,
        delivery.unsubscribeTokenHash || null,
      ],
    );

    if (res.rows.length > 0) {
      const row = res.rows[0];
      return {
        id: String(row.id),
        statusPageId: String(row.status_page_id),
        subscriberId: String(row.subscriber_id),
        incidentId: row.incident_id ? String(row.incident_id) : null,
        eventType: row.event_type as 'confirm' | 'down' | 'recovery',
        status: row.status as 'sent' | 'failed' | 'skipped',
        attempts: Number(row.attempts),
        errorMessage: row.error_message ? String(row.error_message) : null,
        sentAt: toIso(row.sent_at),
      };
    }

    const existing = await pool.query(
      `SELECT id, status_page_id, subscriber_id, incident_id, event_type, status, attempts, error_message, sent_at
       FROM subscriber_notification_deliveries
       WHERE subscriber_id = $1 AND incident_id = $2 AND event_type = $3 AND status = 'sent'
       LIMIT 1`,
      [delivery.subscriberId, safeIncidentId, delivery.eventType],
    );
    const row = existing.rows[0];
    return {
      id: row ? String(row.id) : 'dedup',
      statusPageId: delivery.statusPageId,
      subscriberId: delivery.subscriberId,
      incidentId: safeIncidentId,
      eventType: delivery.eventType,
      status: row ? (row.status as 'sent' | 'failed' | 'skipped') : delivery.status,
      attempts: row ? Number(row.attempts) : delivery.attempts,
      errorMessage: row?.error_message ? String(row.error_message) : null,
      sentAt: row ? toIso(row.sent_at) : new Date().toISOString(),
    };
  }

  public async listSubscriberNotificationDeliveries(statusPageId: string): Promise<SubscriberDeliveryRecord[]> {
    if (!isValidUuid(statusPageId)) return [];
    const pool = this.requirePool();
    const res = await pool.query(
      `SELECT id, status_page_id, subscriber_id, incident_id, event_type, status, attempts, error_message, sent_at
       FROM subscriber_notification_deliveries
       WHERE status_page_id = $1
       ORDER BY sent_at DESC
       LIMIT 100`,
      [statusPageId],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      statusPageId: String(row.status_page_id),
      subscriberId: String(row.subscriber_id),
      incidentId: row.incident_id ? String(row.incident_id) : null,
      eventType: row.event_type as 'confirm' | 'down' | 'recovery',
      status: row.status as 'sent' | 'failed' | 'skipped',
      attempts: Number(row.attempts),
      errorMessage: row.error_message ? String(row.error_message) : null,
      sentAt: toIso(row.sent_at),
    }));
  }

  public async logAuditEvent(
    uid: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    summary: string,
  ): Promise<void> {
    const pool = this.requirePool();
    try {
      await pool.query(
        `INSERT INTO audit_logs (owner_uid, action, resource_type, resource_id, summary)
         VALUES ($1, $2, $3, $4, $5)`,
        [uid, action.slice(0, 80), resourceType.slice(0, 64), resourceId, summary.slice(0, 240)],
      );
    } catch {
      // Non-blocking audit logging
    }
  }

  public async listAuditLogs(uid: string): Promise<AuditLogRecord[]> {
    const pool = this.requirePool();
    const res = await pool.query(
      'SELECT * FROM audit_logs WHERE owner_uid = $1 ORDER BY created_at DESC LIMIT 40',
      [uid],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      ownerId: String(row.owner_uid),
      action: String(row.action),
      resourceType: String(row.resource_type),
      resourceId: row.resource_id ? String(row.resource_id) : null,
      summary: String(row.summary),
      createdAt: toIso(row.created_at),
    }));
  }

  public async tryAcquireSchedulerLock(): Promise<{ acquired: boolean; release: () => Promise<void> }> {
    const pool = this.requirePool();
    const client: PoolClient = await pool.connect();
    try {
      const res = await client.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS acquired',
        [SCHEDULER_ADVISORY_LOCK_KEY],
      );
      const acquired = Boolean(res.rows[0]?.acquired);
      if (!acquired) {
        client.release();
        return { acquired: false, release: async () => undefined };
      }
      return {
        acquired: true,
        release: async () => {
          try {
            await client.query('SELECT pg_advisory_unlock($1)', [SCHEDULER_ADVISORY_LOCK_KEY]);
          } finally {
            client.release();
          }
        },
      };
    } catch (err) {
      client.release();
      throw err;
    }
  }

  public async recordSchedulerRunStart(run: SchedulerRunRecord): Promise<void> {
    const pool = this.requirePool();
    await pool.query(
      `INSERT INTO scheduler_runs (
         run_id, trigger_source, started_at, finished_at, due_count, checked_count, success_count, failure_count, skipped_overlap, status
       ) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (run_id) DO NOTHING`,
      [
        run.runId,
        run.trigger,
        run.startedAt,
        run.finishedAt,
        run.dueCount,
        run.checkedCount,
        run.successCount,
        run.failureCount,
        run.skippedOverlap,
        run.status,
      ],
    );
  }

  public async recordSchedulerRunFinish(run: SchedulerRunRecord): Promise<void> {
    const pool = this.requirePool();
    await pool.query(
      `UPDATE scheduler_runs
       SET finished_at = $2::timestamptz,
           due_count = $3,
           checked_count = $4,
           success_count = $5,
           failure_count = $6,
           skipped_overlap = $7,
           status = $8
       WHERE run_id = $1`,
      [
        run.runId,
        run.finishedAt || new Date().toISOString(),
        run.dueCount,
        run.checkedCount,
        run.successCount,
        run.failureCount,
        run.skippedOverlap,
        run.status,
      ],
    );
  }

  public async listSchedulerRuns(limit = 25): Promise<SchedulerRunRecord[]> {
    const pool = this.requirePool();
    const res = await pool.query(
      'SELECT * FROM scheduler_runs ORDER BY started_at DESC LIMIT $1',
      [Math.min(Math.max(limit, 1), 100)],
    );
    return res.rows.map((row) => ({
      runId: String(row.run_id),
      trigger: row.trigger_source as 'cron' | 'manual' | 'internal',
      startedAt: toIso(row.started_at),
      finishedAt: toNullableIso(row.finished_at),
      dueCount: Number(row.due_count),
      checkedCount: Number(row.checked_count),
      successCount: Number(row.success_count),
      failureCount: Number(row.failure_count),
      skippedOverlap: Boolean(row.skipped_overlap),
      status: row.status as 'running' | 'completed' | 'skipped' | 'failed',
    }));
  }
}
