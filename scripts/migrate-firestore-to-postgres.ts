import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { getAppConfig } from '../server/config.ts';
import { runSqlMigrations } from '../server/db/migrate.ts';
import { createPoolFromUrl, withTransaction } from '../server/db/pool.ts';

/**
 * Deterministic UUID generator from legacy Firestore document IDs.
 * Ensures idempotent re-runs and preserves foreign keys across tables.
 */
export function firestoreIdToUuid(firestoreId: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(firestoreId)) {
    return firestoreId.toLowerCase();
  }
  // Keep this historical namespace stable: changing it would generate different UUIDs
  // for already-migrated Firestore records and could break idempotent imports.
  const hash = crypto.createHash('sha256').update(`statuspulse-firestore:${firestoreId}`).digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `4${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-');
}

function toIsoDate(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'object' && val !== null && '_seconds' in val) {
    return new Date(Number((val as { _seconds: number })._seconds) * 1000).toISOString();
  }
  if (typeof val === 'string') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  return new Date().toISOString();
}

function toNullableIsoDate(val: unknown): string | null {
  if (!val) return null;
  return toIsoDate(val);
}

interface ExportBundle {
  users: Array<Record<string, unknown>>;
  monitors: Array<Record<string, unknown>>;
  monitorChecks: Array<Record<string, unknown>>;
  incidents: Array<Record<string, unknown>>;
  alertChannels: Array<Record<string, unknown>>;
  notificationDeliveries: Array<Record<string, unknown>>;
  statusPages: Array<Record<string, unknown>>;
  subscribers: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
}

async function readFromFirestore(): Promise<ExportBundle> {
  const adminApp = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseConfig.projectId });
  const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

  const [usersSnap, monitorsSnap, incidentsSnap, channelsSnap, deliveriesSnap, pagesSnap, publicPagesSnap, auditSnap] =
    await Promise.all([
      db.collection('users').get(),
      db.collection('monitors').get(),
      db.collection('incidents').get(),
      db.collection('alertChannels').get(),
      db.collection('notificationDeliveries').get(),
      db.collection('statusPages').get(),
      db.collection('publicStatusPages').get(),
      db.collection('auditLogs').get(),
    ]);

  const monitorChecks: Array<Record<string, unknown>> = [];
  for (const monDoc of monitorsSnap.docs) {
    const checksSnap = await monDoc.ref.collection('checks').get();
    for (const chkDoc of checksSnap.docs) {
      monitorChecks.push({ id: chkDoc.id, monitorDocId: monDoc.id, ...chkDoc.data() });
    }
  }

  const subscribers: Array<Record<string, unknown>> = [];
  for (const pubDoc of publicPagesSnap.docs) {
    const subsSnap = await pubDoc.ref.collection('subscribers').get();
    for (const subDoc of subsSnap.docs) {
      subscribers.push({ id: subDoc.id, slug: pubDoc.id, ...subDoc.data() });
    }
  }

  return {
    users: usersSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    monitors: monitorsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    monitorChecks,
    incidents: incidentsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    alertChannels: channelsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    notificationDeliveries: deliveriesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    statusPages: pagesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    subscribers,
    auditLogs: auditSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
  };
}

async function runMigration() {
  const config = getAppConfig();
  const targetUrl = config.directUrl || config.databaseUrl;
  if (!targetUrl) {
    console.error('Missing DIRECT_URL or DATABASE_URL. Configure Supabase PostgreSQL connection string first.');
    process.exit(1);
  }

  const jsonArg = process.argv.find((a) => a.startsWith('--from-json='));
  const exportFlag = process.argv.find((a) => a.startsWith('--export-json='));

  console.log('Loading Firestore source records (read-only; existing Firestore data is preserved)...');
  const bundle: ExportBundle = jsonArg
    ? JSON.parse(await fs.readFile(jsonArg.slice('--from-json='.length), 'utf8'))
    : await readFromFirestore();

  if (exportFlag) {
    const outPath = exportFlag.slice('--export-json='.length);
    await fs.writeFile(outPath, JSON.stringify(bundle, null, 2), 'utf8');
    console.log(`Saved Firestore export backup to ${outPath}`);
  }

  const pool = createPoolFromUrl(targetUrl, config.pgSslMode);

  try {
    await runSqlMigrations(pool);

    await withTransaction(pool, async (client) => {
      // 1. Users
      for (const u of bundle.users) {
        const uid = String(u.uid || u.id);
        await client.query(
          `INSERT INTO users (uid, email, display_name, plan, monitor_limit, created_at, updated_at)
           VALUES ($1, $2, $3, 'free', $4, $5::timestamptz, $6::timestamptz)
           ON CONFLICT (uid) DO UPDATE SET
             email = EXCLUDED.email,
             display_name = EXCLUDED.display_name,
             monitor_limit = EXCLUDED.monitor_limit`,
          [
            uid,
            String(u.email || 'user@example.com'),
            String(u.displayName || 'PulseMonitor User'),
            Number(u.monitorLimit || 10),
            toIsoDate(u.createdAt),
            toIsoDate(u.updatedAt),
          ],
        );
      }

      // 2. Monitors
      const monitorUuidByOldId = new Map<string, string>();
      for (const m of bundle.monitors) {
        const oldId = String(m.id);
        const uuid = firestoreIdToUuid(oldId);
        monitorUuidByOldId.set(oldId, uuid);
        await client.query(
          `INSERT INTO monitors (
             id, owner_uid, name, url, type, method, expected_status_codes, custom_headers,
             interval_seconds, failure_threshold, recovery_threshold, status,
             consecutive_failures, consecutive_successes, last_check_at, last_status_code,
             last_response_time_ms, last_error, uptime_24h, avg_latency_24h,
             total_checks, successful_checks, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8::jsonb,
             $9, $10, $11, $12,
             $13, $14, $15::timestamptz, $16,
             $17, $18, $19, $20,
             $21, $22, $23::timestamptz, $24::timestamptz
           ) ON CONFLICT (id) DO NOTHING`,
          [
            uuid,
            String(m.ownerId),
            String(m.name || 'Monitor'),
            String(m.url),
            m.type === 'api' ? 'api' : 'website',
            m.method === 'HEAD' || m.method === 'POST' ? m.method : 'GET',
            Array.isArray(m.expectedStatusCodes) ? m.expectedStatusCodes.map(Number) : [200],
            JSON.stringify(m.customHeaders || {}),
            Math.max(300, Number(m.intervalSeconds || 300)),
            Math.min(Math.max(Number(m.failureThreshold || 2), 1), 10),
            Math.min(Math.max(Number(m.recoveryThreshold || 1), 1), 10),
            String(m.status || 'pending'),
            Number(m.consecutiveFailures || 0),
            Number(m.consecutiveSuccesses || 0),
            toNullableIsoDate(m.lastCheckAt),
            m.lastStatusCode !== undefined && m.lastStatusCode !== null ? Number(m.lastStatusCode) : null,
            m.lastResponseTimeMs !== undefined && m.lastResponseTimeMs !== null ? Number(m.lastResponseTimeMs) : null,
            m.lastError ? String(m.lastError) : null,
            m.uptime24h !== undefined && m.uptime24h !== null ? Number(m.uptime24h) : null,
            m.avgLatency24h !== undefined && m.avgLatency24h !== null ? Number(m.avgLatency24h) : null,
            Number(m.totalChecks || 0),
            Number(m.successfulChecks || 0),
            toIsoDate(m.createdAt),
            toIsoDate(m.updatedAt),
          ],
        );
      }

      // 3. Monitor Checks
      for (const c of bundle.monitorChecks) {
        const monUuid = monitorUuidByOldId.get(String(c.monitorId || c.monitorDocId));
        if (!monUuid) continue;
        await client.query(
          `INSERT INTO monitor_checks (
             monitor_id, owner_uid, checked_at, success, status_code, response_time_ms, error_category, error_message
           ) VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, $8)`,
          [
            monUuid,
            String(c.ownerId),
            toIsoDate(c.checkedAt),
            Boolean(c.success),
            c.statusCode !== undefined && c.statusCode !== null ? Number(c.statusCode) : null,
            Math.max(0, Number(c.responseTimeMs || 0)),
            String(c.errorCategory || 'ok'),
            c.errorMessage ? String(c.errorMessage) : null,
          ],
        );
      }

      // 4. Incidents & Incident Events
      const incidentUuidByOldId = new Map<string, string>();
      for (const inc of bundle.incidents) {
        const oldId = String(inc.id);
        const uuid = firestoreIdToUuid(oldId);
        const monUuid = monitorUuidByOldId.get(String(inc.monitorId));
        if (!monUuid) continue;
        incidentUuidByOldId.set(oldId, uuid);

        const ins = await client.query(
          `INSERT INTO incidents (
             id, monitor_id, owner_uid, monitor_name, status, started_at, resolved_at, duration_seconds, reason, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9, $10::timestamptz, $11::timestamptz)
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [
            uuid,
            monUuid,
            String(inc.ownerId),
            String(inc.monitorName || 'Monitor'),
            inc.status === 'resolved' ? 'resolved' : 'active',
            toIsoDate(inc.startedAt),
            toNullableIsoDate(inc.resolvedAt),
            inc.durationSeconds !== undefined && inc.durationSeconds !== null ? Number(inc.durationSeconds) : null,
            String(inc.reason || 'Incident migrated'),
            toIsoDate(inc.createdAt),
            toIsoDate(inc.updatedAt),
          ],
        );
        if (ins.rows.length > 0 && Array.isArray(inc.events)) {
          for (const ev of inc.events as Array<Record<string, unknown>>) {
            await client.query(
              `INSERT INTO incident_events (incident_id, event_type, message, created_at)
               VALUES ($1, $2, $3, $4::timestamptz)`,
              [
                uuid,
                ev.type === 'resolved' ? 'resolved' : ev.type === 'update' ? 'update' : 'opened',
                String(ev.message || ''),
                toIsoDate(ev.timestamp),
              ],
            );
          }
        }
      }

      // 5. Alert Channels
      const channelUuidByOldId = new Map<string, string>();
      for (const ch of bundle.alertChannels) {
        const oldId = String(ch.id);
        const uuid = firestoreIdToUuid(oldId);
        channelUuidByOldId.set(oldId, uuid);
        await client.query(
          `INSERT INTO alert_channels (
             id, owner_uid, name, type, target, enabled, notify_down, notify_recovery, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz)
           ON CONFLICT (id) DO NOTHING`,
          [
            uuid,
            String(ch.ownerId),
            String(ch.name || 'Alert Channel'),
            ch.type === 'webhook' ? 'webhook' : 'email',
            String(ch.target || ''),
            Boolean(ch.enabled),
            ch.notifyDown !== false,
            ch.notifyRecovery !== false,
            toIsoDate(ch.createdAt),
            toIsoDate(ch.updatedAt),
          ],
        );
      }

      // 6. Notification Deliveries
      for (const d of bundle.notificationDeliveries) {
        await client.query(
          `INSERT INTO notification_deliveries (
             owner_uid, incident_id, channel_id, channel_type, event_type, status, attempts, error_message, sent_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)`,
          [
            String(d.ownerId),
            d.incidentId ? incidentUuidByOldId.get(String(d.incidentId)) || null : null,
            d.channelId ? channelUuidByOldId.get(String(d.channelId)) || null : null,
            d.channelType === 'webhook' ? 'webhook' : 'email',
            d.eventType === 'recovery' ? 'recovery' : d.eventType === 'test' ? 'test' : 'down',
            d.status === 'sent' ? 'sent' : d.status === 'failed' ? 'failed' : 'skipped',
            Number(d.attempts || 1),
            d.errorMessage ? String(d.errorMessage) : null,
            toIsoDate(d.sentAt),
          ],
        );
      }

      // 7. Status Pages & Monitor Links
      const pageIdBySlug = new Map<string, string>();
      for (const sp of bundle.statusPages) {
        const uuid = firestoreIdToUuid(String(sp.id));
        const slug = String(sp.slug).toLowerCase();
        pageIdBySlug.set(slug, uuid);
        await client.query(
          `INSERT INTO status_pages (id, owner_uid, slug, title, description, is_published, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz)
           ON CONFLICT (id) DO NOTHING`,
          [
            uuid,
            String(sp.ownerId),
            slug,
            String(sp.title || 'Status Page'),
            String(sp.description || ''),
            Boolean(sp.isPublished),
            toIsoDate(sp.createdAt),
            toIsoDate(sp.updatedAt),
          ],
        );
        if (Array.isArray(sp.monitorIds)) {
          for (let idx = 0; idx < sp.monitorIds.length; idx++) {
            const monUuid = monitorUuidByOldId.get(String(sp.monitorIds[idx]));
            if (!monUuid) continue;
            await client.query(
              `INSERT INTO status_page_monitors (status_page_id, monitor_id, display_order)
               VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
              [uuid, monUuid, idx],
            );
          }
        }
      }

      // 8. Subscribers
      for (const sub of bundle.subscribers) {
        const pageId = pageIdBySlug.get(String(sub.slug).toLowerCase());
        if (!pageId || !sub.email) continue;
        await client.query(
          `INSERT INTO subscribers (status_page_id, email, created_at)
           VALUES ($1, $2, $3::timestamptz)
           ON CONFLICT (status_page_id, email) DO NOTHING`,
          [pageId, String(sub.email).toLowerCase(), toIsoDate(sub.createdAt)],
        );
      }

      // 9. Audit Logs
      for (const log of bundle.auditLogs) {
        await client.query(
          `INSERT INTO audit_logs (owner_uid, action, resource_type, resource_id, summary, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
          [
            String(log.ownerId),
            String(log.action || 'migrated'),
            String(log.resourceType || 'system'),
            log.resourceId ? String(log.resourceId) : null,
            String(log.summary || ''),
            toIsoDate(log.createdAt),
          ],
        );
      }
    });

    // Verification summary: record counts + ownership verification
    const tables = [
      'users',
      'monitors',
      'monitor_checks',
      'incidents',
      'incident_events',
      'alert_channels',
      'notification_deliveries',
      'status_pages',
      'subscribers',
      'audit_logs',
    ];
    console.log('\nPostgreSQL Verification Summary:');
    for (const table of tables) {
      const res = await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM ${table}`);
      console.log(`- ${table}: ${res.rows[0].cnt} rows`);
    }

    const orphanCheck = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM monitors m LEFT JOIN users u ON m.owner_uid = u.uid WHERE u.uid IS NULL`,
    );
    console.log(`- Ownership integrity check (orphan monitors): ${orphanCheck.rows[0].cnt}`);
    console.log('Migration complete. Firestore data and Firebase Auth users were preserved untouched.');
  } finally {
    await pool.end();
  }
}

const __filename = fileURLToPath(import.meta.url);
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectCli) {
  runMigration().catch((err) => {
    console.error('Firestore-to-PostgreSQL migration failed:', err);
    process.exit(1);
  });
}
