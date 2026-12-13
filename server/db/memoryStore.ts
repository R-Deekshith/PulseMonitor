import crypto from 'node:crypto';
import { evaluateHealthTransition, type CheckResult, type MonitorStatus } from '../monitorEngine.ts';
import type {
  AlertChannelRecord,
  AuditLogRecord,
  CheckExecutionRecordResult,
  CreateMonitorInput,
  IncidentRecord,
  MonitorCheckRecord,
  MonitorChecksQueryOptions,
  MonitorRecord,
  NotificationDeliveryRecord,
  PublicStatusPageSnapshotRecord,
  PublishedSubscriberTarget,
  SchedulerRunRecord,
  StatusPageRecord,
  PulseMonitorStore,
  SubscriberActionResult,
  SubscriberDeliveryRecord,
  SubscriberStatus,
  SubscriberSubscribeInput,
  SubscriberSubscribeResult,
  UpdateMonitorInput,
  UserProfileRecord,
} from './types.ts';

export interface MemorySubscriberRecord {
  id: string;
  statusPageId: string;
  email: string;
  status: SubscriberStatus;
  confirmTokenHash: string | null;
  confirmTokenExpiresAt: string | null;
  confirmedAt: string | null;
  unsubscribeTokenHash: string | null;
  unsubscribedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemorySubscriberDeliveryEntry extends SubscriberDeliveryRecord {
  unsubscribeTokenHash: string | null;
}

/**
 * In-memory relational test double for automated unit/integration tests
 * when a live PostgreSQL DATABASE_URL is not injected into the test environment.
 * Never instantiated by server.ts or production code.
 */
export class MemoryPulseMonitorStore implements PulseMonitorStore {
  public users = new Map<string, UserProfileRecord>();
  public monitors = new Map<string, MonitorRecord>();
  public checks: MonitorCheckRecord[] = [];
  public incidents = new Map<string, IncidentRecord>();
  public channels = new Map<string, AlertChannelRecord>();
  public deliveries: NotificationDeliveryRecord[] = [];
  public statusPages = new Map<string, StatusPageRecord>();
  public subscribers = new Map<string, MemorySubscriberRecord>();
  public subscriberDeliveries: MemorySubscriberDeliveryEntry[] = [];
  public auditLogs: AuditLogRecord[] = [];
  public schedulerRuns: SchedulerRunRecord[] = [];
  private schedulerLocked = false;
  private seq = 1;

  public isConfigured(): boolean {
    return true;
  }

  public async checkHealth() {
    return { configured: true, connected: true };
  }

  public async ensureUserProfile(
    uid: string,
    email: string,
    displayName: string,
    defaultMonitorLimit: number,
  ): Promise<UserProfileRecord> {
    const existing = this.users.get(uid);
    if (existing) return existing;
    const now = new Date().toISOString();
    const profile: UserProfileRecord = {
      uid,
      email: email || 'user@example.com',
      displayName: (displayName || email.split('@')[0] || 'PulseMonitor User').slice(0, 100),
      plan: 'free',
      accountStatus: 'active',
      monitorLimit: Math.min(Math.max(defaultMonitorLimit, 1), 100),
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(uid, profile);
    await this.logAuditEvent(uid, 'account.created', 'user', uid, `Created PulseMonitor account for ${profile.email}`);
    return profile;
  }

  public async getUserProfile(uid: string): Promise<UserProfileRecord | null> {
    return this.users.get(uid) || null;
  }

  public async updateUserDisplayName(uid: string, email: string, displayName: string): Promise<UserProfileRecord> {
    const existing = await this.ensureUserProfile(uid, email, displayName, 10);
    const updated: UserProfileRecord = {
      ...existing,
      email,
      displayName: displayName.trim().slice(0, 100),
      updatedAt: new Date().toISOString(),
    };
    this.users.set(uid, updated);
    await this.logAuditEvent(uid, 'account.updated', 'user', uid, `Updated display name to ${updated.displayName}`);
    return updated;
  }

  public async listMonitors(uid: string): Promise<MonitorRecord[]> {
    return Array.from(this.monitors.values())
      .filter((m) => m.ownerId === uid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public async getMonitor(uid: string, monitorId: string): Promise<MonitorRecord | null> {
    const m = this.monitors.get(monitorId);
    return m && m.ownerId === uid ? m : null;
  }

  public async countUserMonitors(uid: string): Promise<number> {
    return Array.from(this.monitors.values()).filter((m) => m.ownerId === uid).length;
  }

  public async createMonitor(uid: string, input: CreateMonitorInput): Promise<MonitorRecord> {
    const now = new Date().toISOString();
    const mon: MonitorRecord = {
      id: input.id || crypto.randomUUID(),
      ownerId: uid,
      name: input.name.trim().slice(0, 120),
      url: input.url.trim().slice(0, 500),
      type: input.type,
      method: input.method,
      expectedStatusCodes: input.expectedStatusCodes.slice(0, 10),
      customHeaders: { ...input.customHeaders },
      intervalSeconds: Math.max(300, input.intervalSeconds),
      failureThreshold: Math.min(Math.max(input.failureThreshold, 1), 10),
      recoveryThreshold: Math.min(Math.max(input.recoveryThreshold, 1), 10),
      status: 'pending',
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      lastCheckAt: null,
      lastStatusCode: null,
      lastResponseTimeMs: null,
      lastError: null,
      uptime24h: null,
      avgLatency24h: null,
      totalChecks: 0,
      successfulChecks: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.monitors.set(mon.id, mon);
    await this.logAuditEvent(uid, 'monitor.created', 'monitor', mon.id, `Added monitor "${mon.name}"`);
    return mon;
  }

  public async updateMonitor(uid: string, monitorId: string, input: UpdateMonitorInput): Promise<MonitorRecord | null> {
    const existing = await this.getMonitor(uid, monitorId);
    if (!existing) return null;
    const updated: MonitorRecord = {
      ...existing,
      name: input.name.trim().slice(0, 120),
      url: input.url.trim().slice(0, 500),
      type: input.type,
      method: input.method,
      expectedStatusCodes: input.expectedStatusCodes.slice(0, 10),
      customHeaders: { ...input.customHeaders },
      intervalSeconds: Math.max(300, input.intervalSeconds),
      failureThreshold: Math.min(Math.max(input.failureThreshold, 1), 10),
      recoveryThreshold: Math.min(Math.max(input.recoveryThreshold, 1), 10),
      updatedAt: new Date().toISOString(),
    };
    this.monitors.set(monitorId, updated);
    await this.logAuditEvent(uid, 'monitor.updated', 'monitor', updated.id, `Updated monitor "${updated.name}"`);
    return updated;
  }

  public async setMonitorPaused(uid: string, monitorId: string, paused: boolean): Promise<MonitorRecord | null> {
    const existing = await this.getMonitor(uid, monitorId);
    if (!existing) return null;
    const nextStatus: MonitorStatus = paused
      ? 'paused'
      : existing.lastCheckAt
        ? existing.consecutiveFailures >= existing.failureThreshold
          ? 'down'
          : 'operational'
        : 'pending';
    const updated = { ...existing, status: nextStatus, updatedAt: new Date().toISOString() };
    this.monitors.set(monitorId, updated);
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
    const existing = await this.getMonitor(uid, monitorId);
    if (!existing) return false;
    this.monitors.delete(monitorId);
    this.checks = this.checks.filter((c) => c.monitorId !== monitorId);
    for (const [incId, inc] of this.incidents.entries()) {
      if (inc.monitorId === monitorId) this.incidents.delete(incId);
    }
    for (const [pageId, page] of this.statusPages.entries()) {
      if (page.monitorIds.includes(monitorId)) {
        this.statusPages.set(pageId, { ...page, monitorIds: page.monitorIds.filter((id) => id !== monitorId) });
      }
    }
    await this.logAuditEvent(uid, 'monitor.deleted', 'monitor', monitorId, `Deleted monitor "${existing.name}"`);
    return true;
  }

  public async listDueMonitors(options: { forceAll?: boolean; ownerId?: string; nowMs?: number }): Promise<MonitorRecord[]> {
    const nowMs = options.nowMs ?? Date.now();
    return Array.from(this.monitors.values()).filter((m) => {
      if (options.ownerId && m.ownerId !== options.ownerId) return false;
      if (m.status === 'paused') return false;
      if (options.forceAll) return true;
      if (!m.lastCheckAt) return true;
      const elapsedMs = nowMs - new Date(m.lastCheckAt).getTime();
      return elapsedMs >= (Math.max(300, m.intervalSeconds) - 10) * 1000;
    });
  }

  public async recordMonitorCheckTransaction(
    monitorId: string,
    ownerUid: string,
    check: CheckResult,
  ): Promise<CheckExecutionRecordResult | null> {
    const mon = await this.getMonitor(ownerUid, monitorId);
    if (!mon) return null;
    const activeInc = Array.from(this.incidents.values()).find(
      (i) => i.monitorId === monitorId && i.status === 'active',
    );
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
    const checkRecord: MonitorCheckRecord = {
      id: String(this.seq++),
      ownerId: ownerUid,
      monitorId,
      checkedAt: check.checkedAt || new Date().toISOString(),
      success: check.success,
      statusCode: check.statusCode,
      responseTimeMs: safeLatency,
      errorCategory: check.errorCategory.slice(0, 64),
      errorMessage: check.errorMessage ? check.errorMessage.slice(0, 300) : null,
    };
    this.checks.unshift(checkRecord);

    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    const recent24 = this.checks.filter(
      (c) => c.monitorId === monitorId && new Date(c.checkedAt).getTime() >= cutoffMs,
    );
    const total24 = recent24.length;
    const success24 = recent24.filter((c) => c.success).length;
    const uptime24h = total24 > 0 ? Math.round((success24 / total24) * 10000) / 100 : null;
    const avgLatency24h =
      total24 > 0 ? Math.round(recent24.reduce((acc, c) => acc + c.responseTimeMs, 0) / total24) : safeLatency;

    const updatedMon: MonitorRecord = {
      ...mon,
      status: transition.nextStatus,
      consecutiveFailures: transition.consecutiveFailures,
      consecutiveSuccesses: transition.consecutiveSuccesses,
      lastCheckAt: checkRecord.checkedAt,
      lastStatusCode: check.statusCode,
      lastResponseTimeMs: safeLatency,
      lastError: check.success ? null : (check.errorMessage || check.errorCategory).slice(0, 300),
      uptime24h,
      avgLatency24h,
      totalChecks: mon.totalChecks + 1,
      successfulChecks: mon.successfulChecks + (check.success ? 1 : 0),
      updatedAt: new Date().toISOString(),
    };
    this.monitors.set(monitorId, updatedMon);

    let incidentId: string | null = activeInc?.id ?? null;
    let openedIncident = false;
    let resolvedIncident = false;
    let durationSeconds: number | null = null;

    if (transition.incidentAction === 'open' && !activeInc) {
      incidentId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const reason = (check.errorMessage || `Monitor failed with ${check.errorCategory}`).slice(0, 300);
      this.incidents.set(incidentId, {
        id: incidentId,
        ownerId: ownerUid,
        monitorId,
        monitorName: mon.name,
        status: 'active',
        startedAt: nowIso,
        resolvedAt: null,
        durationSeconds: null,
        reason,
        events: [{ id: String(this.seq++), type: 'opened', message: reason, timestamp: nowIso }],
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      openedIncident = true;
    } else if (transition.incidentAction === 'resolve' && activeInc) {
      const nowIso = new Date().toISOString();
      durationSeconds = Math.max(1, Math.round((Date.now() - new Date(activeInc.startedAt).getTime()) / 1000));
      const updatedInc: IncidentRecord = {
        ...activeInc,
        status: 'resolved',
        resolvedAt: nowIso,
        durationSeconds,
        events: [
          ...activeInc.events,
          {
            id: String(this.seq++),
            type: 'resolved',
            message: `Recovered with HTTP ${check.statusCode ?? 'OK'} in ${safeLatency} ms.`,
            timestamp: nowIso,
          },
        ],
        updatedAt: nowIso,
      };
      this.incidents.set(activeInc.id, updatedInc);
      incidentId = activeInc.id;
      resolvedIncident = true;
    }

    return {
      monitor: updatedMon,
      check: checkRecord,
      incidentId,
      openedIncident,
      resolvedIncident,
      durationSeconds,
    };
  }

  public async listMonitorChecks(
    uid: string,
    monitorId: string,
    options: MonitorChecksQueryOptions = {},
  ): Promise<{ checks: MonitorCheckRecord[]; total: number }> {
    const startMs = options.startDate ? new Date(options.startDate).getTime() : 0;
    const endMs = options.endDate ? new Date(options.endDate).getTime() : Number.MAX_SAFE_INTEGER;
    const matching = this.checks
      .filter((c) => {
        if (c.ownerId !== uid || c.monitorId !== monitorId) return false;
        const t = new Date(c.checkedAt).getTime();
        return t >= startMs && t <= endMs;
      })
      .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
    const limit = Math.min(Math.max(options.limit ?? 250, 1), 500);
    const page = Math.max(options.page ?? 1, 1);
    const offset = (page - 1) * limit;
    return { checks: matching.slice(offset, offset + limit), total: matching.length };
  }

  public async cleanupOldChecks(uid: string, retentionDays: number): Promise<number> {
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const before = this.checks.length;
    this.checks = this.checks.filter((c) => !(c.ownerId === uid && new Date(c.checkedAt).getTime() < cutoff));
    const removed = before - this.checks.length;
    if (removed > 0) {
      await this.logAuditEvent(
        uid,
        'retention.cleanup',
        'monitorChecks',
        null,
        `Cleaned up ${removed} check record(s) older than ${retentionDays} days`,
      );
    }
    return removed;
  }

  public async listIncidents(uid: string): Promise<IncidentRecord[]> {
    return Array.from(this.incidents.values())
      .filter((i) => i.ownerId === uid)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  public async addIncidentEvent(uid: string, incidentId: string, message: string): Promise<IncidentRecord | null> {
    const inc = this.incidents.get(incidentId);
    if (!inc || inc.ownerId !== uid) return null;
    const clean = message.trim().slice(0, 240);
    if (!clean) return null;
    const updated: IncidentRecord = {
      ...inc,
      events: [...inc.events, { id: String(this.seq++), type: 'update', message: clean, timestamp: new Date().toISOString() }],
      updatedAt: new Date().toISOString(),
    };
    this.incidents.set(incidentId, updated);
    return updated;
  }

  public async resolveIncident(uid: string, incidentId: string): Promise<IncidentRecord | null> {
    const inc = this.incidents.get(incidentId);
    if (!inc || inc.ownerId !== uid) return null;
    if (inc.status === 'resolved') return inc;
    const nowIso = new Date().toISOString();
    const durationSeconds = Math.max(1, Math.round((Date.now() - new Date(inc.startedAt).getTime()) / 1000));
    const updated: IncidentRecord = {
      ...inc,
      status: 'resolved',
      resolvedAt: nowIso,
      durationSeconds,
      events: [
        ...inc.events,
        { id: String(this.seq++), type: 'resolved', message: 'Marked resolved by operator.', timestamp: nowIso },
      ],
      updatedAt: nowIso,
    };
    this.incidents.set(incidentId, updated);
    await this.logAuditEvent(uid, 'incident.resolved', 'incident', incidentId, `Resolved incident for "${inc.monitorName}"`);
    return updated;
  }

  public async listAlertChannels(uid: string): Promise<AlertChannelRecord[]> {
    return Array.from(this.channels.values())
      .filter((c) => c.ownerId === uid)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public async getEnabledChannelsForEvent(uid: string, eventType: 'down' | 'recovery'): Promise<AlertChannelRecord[]> {
    return Array.from(this.channels.values()).filter(
      (c) => c.ownerId === uid && c.enabled && (eventType === 'down' ? c.notifyDown : c.notifyRecovery),
    );
  }

  public async createAlertChannel(
    uid: string,
    input: { id?: string; name: string; type: 'email' | 'webhook'; target: string; notifyDown: boolean; notifyRecovery: boolean },
  ): Promise<AlertChannelRecord> {
    const now = new Date().toISOString();
    const channel: AlertChannelRecord = {
      id: input.id || crypto.randomUUID(),
      ownerId: uid,
      name: input.name.trim().slice(0, 100),
      type: input.type,
      target: input.target.trim().slice(0, 300),
      enabled: true,
      notifyDown: input.notifyDown,
      notifyRecovery: input.notifyRecovery,
      createdAt: now,
      updatedAt: now,
    };
    this.channels.set(channel.id, channel);
    await this.logAuditEvent(uid, 'alert_channel.created', 'alertChannel', channel.id, `Added ${channel.type} channel "${channel.name}"`);
    return channel;
  }

  public async updateAlertChannel(
    uid: string,
    channelId: string,
    updates: { enabled?: boolean; notifyDown?: boolean; notifyRecovery?: boolean; name?: string },
  ): Promise<AlertChannelRecord | null> {
    const ch = this.channels.get(channelId);
    if (!ch || ch.ownerId !== uid) return null;
    const updated: AlertChannelRecord = {
      ...ch,
      enabled: updates.enabled ?? ch.enabled,
      notifyDown: updates.notifyDown ?? ch.notifyDown,
      notifyRecovery: updates.notifyRecovery ?? ch.notifyRecovery,
      name: updates.name ? updates.name.trim().slice(0, 100) : ch.name,
      updatedAt: new Date().toISOString(),
    };
    this.channels.set(channelId, updated);
    return updated;
  }

  public async deleteAlertChannel(uid: string, channelId: string): Promise<boolean> {
    const ch = this.channels.get(channelId);
    if (!ch || ch.ownerId !== uid) return false;
    this.channels.delete(channelId);
    await this.logAuditEvent(uid, 'alert_channel.deleted', 'alertChannel', channelId, `Removed alert channel "${ch.name}"`);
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
    const rec: NotificationDeliveryRecord = {
      id: String(this.seq++),
      ownerId: uid,
      incidentId: delivery.incidentId,
      channelId: delivery.channelId,
      channelType: delivery.channelType,
      eventType: delivery.eventType,
      status: delivery.status,
      attempts: delivery.attempts,
      errorMessage: delivery.errorMessage ? delivery.errorMessage.slice(0, 300) : null,
      sentAt: new Date().toISOString(),
    };
    this.deliveries.unshift(rec);
    return rec;
  }

  public async listNotificationDeliveries(uid: string): Promise<NotificationDeliveryRecord[]> {
    return this.deliveries.filter((d) => d.ownerId === uid).slice(0, 50);
  }

  public async listStatusPages(uid: string): Promise<StatusPageRecord[]> {
    return Array.from(this.statusPages.values()).filter((p) => p.ownerId === uid);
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
    const cleanSlug = input.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
    if (cleanSlug.length < 2) {
      throw new Error('Status page slug must be at least 2 characters (lowercase letters, numbers, hyphens).');
    }

    for (const existing of this.statusPages.values()) {
      if (existing.slug === cleanSlug && (existing.ownerId !== uid || (input.id && existing.id !== input.id))) {
        throw new Error('That status page URL slug is already taken. Please choose another.');
      }
    }

    const now = new Date().toISOString();
    const ownedMonitorIds = input.monitorIds.filter((id) => this.monitors.get(id)?.ownerId === uid).slice(0, 20);
    if (input.id) {
      const existing = this.statusPages.get(input.id);
      if (!existing || existing.ownerId !== uid) throw new Error('Status page not found.');
      const updated: StatusPageRecord = {
        ...existing,
        slug: cleanSlug,
        title: input.title.trim().slice(0, 120),
        description: input.description.trim().slice(0, 400),
        monitorIds: ownedMonitorIds,
        isPublished: input.isPublished,
        updatedAt: now,
      };
      this.statusPages.set(input.id, updated);
      await this.logAuditEvent(uid, 'status_page.updated', 'statusPage', updated.id, `Updated status page "/status/${cleanSlug}"`);
      return updated;
    }

    const created: StatusPageRecord = {
      id: crypto.randomUUID(),
      ownerId: uid,
      slug: cleanSlug,
      title: input.title.trim().slice(0, 120),
      description: input.description.trim().slice(0, 400),
      monitorIds: ownedMonitorIds,
      isPublished: input.isPublished,
      createdAt: now,
      updatedAt: now,
    };
    this.statusPages.set(created.id, created);
    await this.logAuditEvent(uid, 'status_page.created', 'statusPage', created.id, `Created status page "/status/${cleanSlug}"`);
    return created;
  }

  public async deleteStatusPage(uid: string, pageId: string): Promise<boolean> {
    const existing = this.statusPages.get(pageId);
    if (!existing || existing.ownerId !== uid) return false;
    this.statusPages.delete(pageId);
    await this.logAuditEvent(uid, 'status_page.deleted', 'statusPage', pageId, `Deleted status page "/status/${existing.slug}"`);
    return true;
  }

  public async getPublicStatusPage(slug: string): Promise<PublicStatusPageSnapshotRecord | null> {
    const cleanSlug = slug.trim().toLowerCase();
    const page = Array.from(this.statusPages.values()).find((p) => p.slug === cleanSlug && p.isPublished);
    if (!page) return null;

    const monitors = page.monitorIds
      .map((id) => this.monitors.get(id))
      .filter((m): m is MonitorRecord => Boolean(m))
      .map((m) => ({
        id: m.id,
        name: m.name,
        status: m.status,
        uptime24h: m.uptime24h,
        avgLatency24h: m.avgLatency24h,
        lastCheckAt: m.lastCheckAt,
      }));

    const hasDown = monitors.some((m) => m.status === 'down');
    const hasDegraded = monitors.some((m) => m.status === 'degraded');
    const hasOperational = monitors.some((m) => m.status === 'operational');
    const overallStatus = hasDown ? 'down' : hasDegraded ? 'degraded' : hasOperational ? 'operational' : 'pending';

    const recentIncidents = Array.from(this.incidents.values())
      .filter((inc) => page.monitorIds.includes(inc.monitorId))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 10)
      .map((inc) => ({
        id: inc.id,
        monitorName: inc.monitorName,
        status: inc.status,
        reason: inc.reason,
        startedAt: inc.startedAt,
        resolvedAt: inc.resolvedAt,
        durationSeconds: inc.durationSeconds,
      }));

    return {
      slug: page.slug,
      title: page.title,
      description: page.description,
      isPublished: page.isPublished,
      overallStatus,
      monitors,
      recentIncidents,
      updatedAt: page.updatedAt,
    };
  }

  public async subscribeToStatusPage(
    slug: string,
    email: string,
    tokens: SubscriberSubscribeInput,
  ): Promise<SubscriberSubscribeResult> {
    const cleanSlug = slug.trim().toLowerCase();
    const cleanEmail = email.trim().toLowerCase().slice(0, 254);
    const page = Array.from(this.statusPages.values()).find((p) => p.slug === cleanSlug && p.isPublished);
    if (!page) throw new Error('Status page not found or unpublished.');

    const existing = Array.from(this.subscribers.values()).find(
      (s) => s.statusPageId === page.id && s.email === cleanEmail,
    );
    const now = new Date().toISOString();

    if (existing) {
      if (existing.status === 'active' && existing.confirmedAt && !existing.unsubscribedAt) {
        return {
          outcome: 'already_active',
          statusPageId: page.id,
          statusPageSlug: page.slug,
          statusPageTitle: page.title,
          subscriberId: existing.id,
        };
      }
      const updated: MemorySubscriberRecord = {
        ...existing,
        status: 'pending',
        confirmTokenHash: tokens.confirmTokenHash,
        confirmTokenExpiresAt: tokens.confirmExpiresAt,
        confirmedAt: null,
        unsubscribeTokenHash: tokens.unsubscribeTokenHash,
        unsubscribedAt: null,
        updatedAt: now,
      };
      this.subscribers.set(existing.id, updated);
      return {
        outcome: 'reissued_pending',
        statusPageId: page.id,
        statusPageSlug: page.slug,
        statusPageTitle: page.title,
        subscriberId: existing.id,
      };
    }

    const created: MemorySubscriberRecord = {
      id: crypto.randomUUID(),
      statusPageId: page.id,
      email: cleanEmail,
      status: 'pending',
      confirmTokenHash: tokens.confirmTokenHash,
      confirmTokenExpiresAt: tokens.confirmExpiresAt,
      confirmedAt: null,
      unsubscribeTokenHash: tokens.unsubscribeTokenHash,
      unsubscribedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.subscribers.set(created.id, created);
    return {
      outcome: 'created_pending',
      statusPageId: page.id,
      statusPageSlug: page.slug,
      statusPageTitle: page.title,
      subscriberId: created.id,
    };
  }

  public async confirmStatusPageSubscriber(tokenHash: string): Promise<SubscriberActionResult> {
    if (!tokenHash) return { ok: false, reason: 'invalid_token' };
    const sub = Array.from(this.subscribers.values()).find((s) => s.confirmTokenHash === tokenHash);
    if (!sub) return { ok: false, reason: 'invalid_token' };
    const page = this.statusPages.get(sub.statusPageId);
    if (!page || !page.isPublished) return { ok: false, reason: 'page_unavailable' };

    const expiresMs = sub.confirmTokenExpiresAt ? new Date(sub.confirmTokenExpiresAt).getTime() : 0;
    if (!expiresMs || expiresMs <= Date.now()) {
      return {
        ok: false,
        reason: 'expired_token',
        statusPageSlug: page.slug,
        statusPageTitle: page.title,
      };
    }

    if (sub.status === 'active') {
      return {
        ok: true,
        alreadyDone: true,
        statusPageSlug: page.slug,
        statusPageTitle: page.title,
      };
    }

    const now = new Date().toISOString();
    this.subscribers.set(sub.id, {
      ...sub,
      status: 'active',
      confirmedAt: sub.confirmedAt || now,
      unsubscribedAt: null,
      confirmTokenHash: null,
      confirmTokenExpiresAt: null,
      updatedAt: now,
    });

    return {
      ok: true,
      alreadyDone: false,
      statusPageSlug: page.slug,
      statusPageTitle: page.title,
    };
  }

  public async unsubscribeStatusPageSubscriber(tokenHash: string): Promise<SubscriberActionResult> {
    if (!tokenHash) return { ok: false, reason: 'invalid_token' };
    let sub = Array.from(this.subscribers.values()).find((s) => s.unsubscribeTokenHash === tokenHash);
    if (!sub) {
      const deliveryMatch = this.subscriberDeliveries.find((d) => d.unsubscribeTokenHash === tokenHash);
      if (deliveryMatch) {
        sub = this.subscribers.get(deliveryMatch.subscriberId);
      }
    }
    if (!sub) return { ok: false, reason: 'invalid_token' };
    const page = this.statusPages.get(sub.statusPageId);
    if (!page) return { ok: false, reason: 'invalid_token' };

    if (sub.status === 'unsubscribed') {
      return {
        ok: true,
        alreadyDone: true,
        statusPageSlug: page.slug,
        statusPageTitle: page.title,
      };
    }

    const now = new Date().toISOString();
    this.subscribers.set(sub.id, {
      ...sub,
      status: 'unsubscribed',
      unsubscribedAt: now,
      confirmTokenHash: null,
      confirmTokenExpiresAt: null,
      updatedAt: now,
    });

    return {
      ok: true,
      alreadyDone: false,
      statusPageSlug: page.slug,
      statusPageTitle: page.title,
    };
  }

  public async listPublishedSubscriberTargetsForMonitor(
    monitorId: string,
    incidentId: string | null,
    eventType: 'down' | 'recovery',
  ): Promise<PublishedSubscriberTarget[]> {
    const pages = Array.from(this.statusPages.values()).filter(
      (p) => p.isPublished && p.monitorIds.includes(monitorId),
    );
    const targets: PublishedSubscriberTarget[] = [];

    for (const page of pages) {
      for (const sub of this.subscribers.values()) {
        if (
          sub.statusPageId === page.id &&
          sub.status === 'active' &&
          sub.confirmedAt !== null &&
          sub.unsubscribedAt === null
        ) {
          const alreadySent =
            incidentId !== null &&
            this.subscriberDeliveries.some(
              (d) =>
                d.subscriberId === sub.id &&
                d.incidentId === incidentId &&
                d.eventType === eventType &&
                d.status === 'sent',
            );
          if (!alreadySent) {
            targets.push({
              subscriberId: sub.id,
              email: sub.email,
              statusPageId: page.id,
              statusPageSlug: page.slug,
              statusPageTitle: page.title,
            });
          }
        }
      }
    }
    return targets;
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
    if (delivery.incidentId && delivery.status === 'sent') {
      const existing = this.subscriberDeliveries.find(
        (d) =>
          d.subscriberId === delivery.subscriberId &&
          d.incidentId === delivery.incidentId &&
          d.eventType === delivery.eventType &&
          d.status === 'sent',
      );
      if (existing) {
        return existing;
      }
    }
    const rec: MemorySubscriberDeliveryEntry = {
      id: String(this.seq++),
      statusPageId: delivery.statusPageId,
      subscriberId: delivery.subscriberId,
      incidentId: delivery.incidentId,
      eventType: delivery.eventType,
      status: delivery.status,
      attempts: delivery.attempts,
      errorMessage: delivery.errorMessage ? delivery.errorMessage.slice(0, 300) : null,
      unsubscribeTokenHash: delivery.unsubscribeTokenHash || null,
      sentAt: new Date().toISOString(),
    };
    this.subscriberDeliveries.unshift(rec);
    return rec;
  }

  public async listSubscriberNotificationDeliveries(statusPageId: string): Promise<SubscriberDeliveryRecord[]> {
    return this.subscriberDeliveries.filter((d) => d.statusPageId === statusPageId).slice(0, 100);
  }

  public async logAuditEvent(
    uid: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    summary: string,
  ): Promise<void> {
    this.auditLogs.unshift({
      id: String(this.seq++),
      ownerId: uid,
      action,
      resourceType,
      resourceId,
      summary,
      createdAt: new Date().toISOString(),
    });
  }

  public async listAuditLogs(uid: string): Promise<AuditLogRecord[]> {
    return this.auditLogs.filter((l) => l.ownerId === uid).slice(0, 40);
  }

  public async tryAcquireSchedulerLock(): Promise<{ acquired: boolean; release: () => Promise<void> }> {
    if (this.schedulerLocked) {
      return { acquired: false, release: async () => undefined };
    }
    this.schedulerLocked = true;
    return {
      acquired: true,
      release: async () => {
        this.schedulerLocked = false;
      },
    };
  }

  public async recordSchedulerRunStart(run: SchedulerRunRecord): Promise<void> {
    this.schedulerRuns.unshift(run);
  }

  public async recordSchedulerRunFinish(run: SchedulerRunRecord): Promise<void> {
    const idx = this.schedulerRuns.findIndex((r) => r.runId === run.runId);
    if (idx >= 0) this.schedulerRuns[idx] = run;
    else this.schedulerRuns.unshift(run);
  }

  public async listSchedulerRuns(limit = 25): Promise<SchedulerRunRecord[]> {
    return this.schedulerRuns.slice(0, limit);
  }
}
