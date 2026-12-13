import type {
  AlertChannel,
  AuditLogEntry,
  HttpMethod,
  Incident,
  Monitor,
  MonitorCheck,
  MonitorType,
  NotificationDelivery,
  PublicStatusPageSnapshot,
  StatusPageConfig,
  UserProfile,
} from '../types/pulsemonitor.ts';

async function authenticatedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const { authFetch } = await import('./firebase.ts');
  return authFetch(input, init);
}

function toDate(val: string | null | undefined): Date | null {
  if (!val) return null;
  const parsed = new Date(val);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function parseJsonOrThrow<T>(resp: Response, fallbackMessage: string): Promise<T> {
  const data = (await resp.json().catch(() => ({}))) as { error?: string } & T;
  if (!resp.ok) {
    throw new Error(data.error || fallbackMessage);
  }
  return data;
}

function hydrateProfile(raw: Record<string, unknown>): UserProfile {
  return {
    uid: String(raw.uid),
    email: String(raw.email || ''),
    displayName: String(raw.displayName || 'PulseMonitor User'),
    plan: 'free',
    monitorLimit: Number(raw.monitorLimit || 10),
    createdAt: toDate(raw.createdAt as string | null),
    updatedAt: toDate(raw.updatedAt as string | null),
  };
}

function hydrateMonitor(raw: Record<string, unknown>): Monitor {
  return {
    id: String(raw.id),
    ownerId: String(raw.ownerId),
    name: String(raw.name),
    url: String(raw.url),
    type: raw.type as MonitorType,
    method: raw.method as HttpMethod,
    expectedStatusCodes: Array.isArray(raw.expectedStatusCodes) ? raw.expectedStatusCodes.map(Number) : [200],
    customHeaders:
      raw.customHeaders && typeof raw.customHeaders === 'object'
        ? (raw.customHeaders as Record<string, string>)
        : {},
    intervalSeconds: Number(raw.intervalSeconds || 300),
    failureThreshold: Number(raw.failureThreshold || 2),
    recoveryThreshold: Number(raw.recoveryThreshold || 1),
    status: raw.status as Monitor['status'],
    consecutiveFailures: Number(raw.consecutiveFailures || 0),
    consecutiveSuccesses: Number(raw.consecutiveSuccesses || 0),
    lastCheckAt: toDate(raw.lastCheckAt as string | null),
    lastStatusCode: raw.lastStatusCode !== null && raw.lastStatusCode !== undefined ? Number(raw.lastStatusCode) : null,
    lastResponseTimeMs:
      raw.lastResponseTimeMs !== null && raw.lastResponseTimeMs !== undefined
        ? Number(raw.lastResponseTimeMs)
        : null,
    lastError: raw.lastError ? String(raw.lastError) : null,
    uptime24h: raw.uptime24h !== null && raw.uptime24h !== undefined ? Number(raw.uptime24h) : null,
    avgLatency24h: raw.avgLatency24h !== null && raw.avgLatency24h !== undefined ? Number(raw.avgLatency24h) : null,
    totalChecks: Number(raw.totalChecks || 0),
    successfulChecks: Number(raw.successfulChecks || 0),
    createdAt: toDate(raw.createdAt as string | null),
    updatedAt: toDate(raw.updatedAt as string | null),
  };
}

function hydrateCheck(raw: Record<string, unknown>): MonitorCheck {
  return {
    id: String(raw.id),
    ownerId: String(raw.ownerId),
    monitorId: String(raw.monitorId),
    checkedAt: toDate(raw.checkedAt as string) || new Date(),
    success: Boolean(raw.success),
    statusCode: raw.statusCode !== null && raw.statusCode !== undefined ? Number(raw.statusCode) : null,
    responseTimeMs: Number(raw.responseTimeMs || 0),
    errorCategory: String(raw.errorCategory || 'ok'),
    errorMessage: raw.errorMessage ? String(raw.errorMessage) : null,
  };
}

function hydrateIncident(raw: Record<string, unknown>): Incident {
  return {
    id: String(raw.id),
    ownerId: String(raw.ownerId),
    monitorId: String(raw.monitorId),
    monitorName: String(raw.monitorName),
    status: raw.status as 'active' | 'resolved',
    startedAt: toDate(raw.startedAt as string | null),
    resolvedAt: toDate(raw.resolvedAt as string | null),
    durationSeconds:
      raw.durationSeconds !== null && raw.durationSeconds !== undefined ? Number(raw.durationSeconds) : null,
    reason: String(raw.reason),
    events: Array.isArray(raw.events) ? raw.events : [],
    createdAt: toDate(raw.createdAt as string | null),
    updatedAt: toDate(raw.updatedAt as string | null),
  };
}

function hydrateChannel(raw: Record<string, unknown>): AlertChannel {
  return {
    id: String(raw.id),
    ownerId: String(raw.ownerId),
    name: String(raw.name),
    type: raw.type as 'email' | 'webhook',
    target: String(raw.target),
    enabled: Boolean(raw.enabled),
    notifyDown: Boolean(raw.notifyDown),
    notifyRecovery: Boolean(raw.notifyRecovery),
    createdAt: toDate(raw.createdAt as string | null),
    updatedAt: toDate(raw.updatedAt as string | null),
  };
}

function hydrateDelivery(raw: Record<string, unknown>): NotificationDelivery {
  return {
    id: String(raw.id),
    ownerId: String(raw.ownerId),
    incidentId: raw.incidentId ? String(raw.incidentId) : null,
    channelId: raw.channelId ? String(raw.channelId) : null,
    channelType: raw.channelType as 'email' | 'webhook',
    eventType: raw.eventType as 'down' | 'recovery' | 'test',
    status: raw.status as 'sent' | 'failed' | 'skipped',
    attempts: Number(raw.attempts || 1),
    errorMessage: raw.errorMessage ? String(raw.errorMessage) : null,
    sentAt: toDate(raw.sentAt as string | null),
  };
}

function hydrateStatusPage(raw: Record<string, unknown>): StatusPageConfig {
  return {
    id: String(raw.id),
    ownerId: String(raw.ownerId),
    slug: String(raw.slug),
    title: String(raw.title),
    description: String(raw.description || ''),
    monitorIds: Array.isArray(raw.monitorIds) ? raw.monitorIds.map(String) : [],
    isPublished: Boolean(raw.isPublished),
    createdAt: toDate(raw.createdAt as string | null),
    updatedAt: toDate(raw.updatedAt as string | null),
  };
}

function hydrateAuditLog(raw: Record<string, unknown>): AuditLogEntry {
  return {
    id: String(raw.id),
    ownerId: String(raw.ownerId),
    action: String(raw.action),
    resourceType: String(raw.resourceType),
    resourceId: raw.resourceId ? String(raw.resourceId) : null,
    summary: String(raw.summary),
    createdAt: toDate(raw.createdAt as string | null),
  };
}

export async function fetchMyProfile(): Promise<UserProfile> {
  const resp = await authenticatedFetch('/api/me');
  const data = await parseJsonOrThrow<{ profile: Record<string, unknown> }>(resp, 'Failed to load profile.');
  return hydrateProfile(data.profile);
}

export async function updateMyDisplayName(displayName: string): Promise<UserProfile> {
  const resp = await authenticatedFetch('/api/me', {
    method: 'PATCH',
    body: JSON.stringify({ displayName }),
  });
  const data = await parseJsonOrThrow<{ profile: Record<string, unknown> }>(resp, 'Failed to update profile.');
  return hydrateProfile(data.profile);
}

export async function listMonitors(): Promise<Monitor[]> {
  const resp = await authenticatedFetch('/api/monitors');
  const data = await parseJsonOrThrow<{ monitors: Record<string, unknown>[] }>(resp, 'Failed to load monitors.');
  return data.monitors.map(hydrateMonitor);
}

export async function createMonitor(input: {
  name: string;
  url: string;
  type: MonitorType;
  method: HttpMethod;
  expectedStatusCodes: number[];
  customHeaders: Record<string, string>;
  intervalSeconds: number;
  failureThreshold: number;
  recoveryThreshold: number;
}): Promise<Monitor> {
  const resp = await authenticatedFetch('/api/monitors', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ monitor: Record<string, unknown> }>(resp, 'Failed to create monitor.');
  return hydrateMonitor(data.monitor);
}

export async function updateMonitor(
  monitorId: string,
  input: {
    name: string;
    url: string;
    type: MonitorType;
    method: HttpMethod;
    expectedStatusCodes: number[];
    customHeaders: Record<string, string>;
    intervalSeconds: number;
    failureThreshold: number;
    recoveryThreshold: number;
  },
): Promise<Monitor> {
  const resp = await authenticatedFetch(`/api/monitors/${encodeURIComponent(monitorId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ monitor: Record<string, unknown> }>(resp, 'Failed to update monitor.');
  return hydrateMonitor(data.monitor);
}

export async function setMonitorPaused(monitorId: string, paused: boolean): Promise<Monitor> {
  const action = paused ? 'pause' : 'resume';
  const resp = await authenticatedFetch(`/api/monitors/${encodeURIComponent(monitorId)}/${action}`, {
    method: 'POST',
  });
  const data = await parseJsonOrThrow<{ monitor: Record<string, unknown> }>(resp, 'Failed to update monitor state.');
  return hydrateMonitor(data.monitor);
}

export async function deleteMonitor(monitorId: string): Promise<void> {
  const resp = await authenticatedFetch(`/api/monitors/${encodeURIComponent(monitorId)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow<{ deleted: boolean }>(resp, 'Failed to delete monitor.');
}

export async function runMonitorCheck(monitorId: string): Promise<void> {
  const resp = await authenticatedFetch(`/api/monitors/${encodeURIComponent(monitorId)}/check`, {
    method: 'POST',
  });
  await parseJsonOrThrow<Record<string, unknown>>(resp, 'Failed to run monitor check.');
}

export async function runDueMonitorChecks(): Promise<Monitor[]> {
  const resp = await authenticatedFetch('/api/monitors/run-due', {
    method: 'POST',
  });
  const data = await parseJsonOrThrow<{ monitors: Record<string, unknown>[] }>(resp, 'Failed to run monitor checks.');
  return data.monitors.map(hydrateMonitor);
}

export async function listMonitorChecks(monitorId: string, limit = 250): Promise<MonitorCheck[]> {
  const resp = await authenticatedFetch(`/api/monitors/${encodeURIComponent(monitorId)}/checks?limit=${limit}`);
  const data = await parseJsonOrThrow<{ checks: Record<string, unknown>[] }>(resp, 'Failed to load check history.');
  return data.checks.map(hydrateCheck);
}

export async function listIncidents(): Promise<Incident[]> {
  const resp = await authenticatedFetch('/api/incidents');
  const data = await parseJsonOrThrow<{ incidents: Record<string, unknown>[] }>(resp, 'Failed to load incidents.');
  return data.incidents.map(hydrateIncident);
}

export async function addIncidentEvent(incidentId: string, message: string): Promise<Incident> {
  const resp = await authenticatedFetch(`/api/incidents/${encodeURIComponent(incidentId)}/events`, {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
  const data = await parseJsonOrThrow<{ incident: Record<string, unknown> }>(resp, 'Failed to add incident update.');
  return hydrateIncident(data.incident);
}

export async function resolveIncident(incidentId: string): Promise<Incident> {
  const resp = await authenticatedFetch(`/api/incidents/${encodeURIComponent(incidentId)}/resolve`, {
    method: 'POST',
  });
  const data = await parseJsonOrThrow<{ incident: Record<string, unknown> }>(resp, 'Failed to resolve incident.');
  return hydrateIncident(data.incident);
}

export async function listAlertChannels(): Promise<AlertChannel[]> {
  const resp = await authenticatedFetch('/api/alert-channels');
  const data = await parseJsonOrThrow<{ channels: Record<string, unknown>[] }>(resp, 'Failed to load alert channels.');
  return data.channels.map(hydrateChannel);
}

export async function createAlertChannel(input: {
  name: string;
  type: 'email' | 'webhook';
  target: string;
  notifyDown: boolean;
  notifyRecovery: boolean;
}): Promise<AlertChannel> {
  const resp = await authenticatedFetch('/api/alert-channels', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const data = await parseJsonOrThrow<{ channel: Record<string, unknown> }>(resp, 'Failed to create alert channel.');
  return hydrateChannel(data.channel);
}

export async function toggleAlertChannel(channelId: string, enabled: boolean): Promise<AlertChannel> {
  const resp = await authenticatedFetch(`/api/alert-channels/${encodeURIComponent(channelId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled }),
  });
  const data = await parseJsonOrThrow<{ channel: Record<string, unknown> }>(resp, 'Failed to update alert channel.');
  return hydrateChannel(data.channel);
}

export async function deleteAlertChannel(channelId: string): Promise<void> {
  const resp = await authenticatedFetch(`/api/alert-channels/${encodeURIComponent(channelId)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow<{ deleted: boolean }>(resp, 'Failed to delete alert channel.');
}

export async function testAlertChannel(channelId: string): Promise<NotificationDelivery> {
  const resp = await authenticatedFetch(`/api/alert-channels/${encodeURIComponent(channelId)}/test`, {
    method: 'POST',
    body: JSON.stringify({ originUrl: window.location.origin }),
  });
  const data = await parseJsonOrThrow<{ delivery: Record<string, unknown> }>(resp, 'Failed to test alert channel.');
  return hydrateDelivery(data.delivery);
}

export async function listNotificationDeliveries(): Promise<NotificationDelivery[]> {
  const resp = await authenticatedFetch('/api/notifications/deliveries');
  const data = await parseJsonOrThrow<{ deliveries: Record<string, unknown>[] }>(
    resp,
    'Failed to load delivery history.',
  );
  return data.deliveries.map(hydrateDelivery);
}

export async function listStatusPages(): Promise<StatusPageConfig[]> {
  const resp = await authenticatedFetch('/api/status-pages');
  const data = await parseJsonOrThrow<{ pages: Record<string, unknown>[] }>(resp, 'Failed to load status pages.');
  return data.pages.map(hydrateStatusPage);
}

export async function saveStatusPage(input: {
  existingId?: string;
  slug: string;
  title: string;
  description: string;
  monitorIds: string[];
  isPublished: boolean;
}): Promise<StatusPageConfig> {
  const endpoint = input.existingId
    ? `/api/status-pages/${encodeURIComponent(input.existingId)}`
    : '/api/status-pages';
  const method = input.existingId ? 'PATCH' : 'POST';
  const resp = await authenticatedFetch(endpoint, {
    method,
    body: JSON.stringify({
      slug: input.slug,
      title: input.title,
      description: input.description,
      monitorIds: input.monitorIds,
      isPublished: input.isPublished,
    }),
  });
  const data = await parseJsonOrThrow<{ page: Record<string, unknown> }>(resp, 'Failed to save status page.');
  return hydrateStatusPage(data.page);
}

export async function deleteStatusPage(pageId: string): Promise<void> {
  const resp = await authenticatedFetch(`/api/status-pages/${encodeURIComponent(pageId)}`, {
    method: 'DELETE',
  });
  await parseJsonOrThrow<{ deleted: boolean }>(resp, 'Failed to delete status page.');
}

export async function listAuditLogs(): Promise<AuditLogEntry[]> {
  const resp = await authenticatedFetch('/api/audit-logs');
  const data = await parseJsonOrThrow<{ auditLogs: Record<string, unknown>[] }>(resp, 'Failed to load audit logs.');
  return data.auditLogs.map(hydrateAuditLog);
}

export async function runRetentionCleanup(): Promise<number> {
  const resp = await authenticatedFetch('/api/retention/cleanup', { method: 'POST' });
  const data = await parseJsonOrThrow<{ removed: number }>(resp, 'Retention cleanup failed.');
  return Number(data.removed || 0);
}

export async function fetchPublicStatusPage(slug: string): Promise<PublicStatusPageSnapshot | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!/^[a-z0-9-]{2,64}$/.test(cleanSlug)) return null;
  const resp = await fetch(`/api/public/status/${encodeURIComponent(cleanSlug)}`);
  if (!resp.ok) return null;
  const data = (await resp.json()) as { snapshot?: Record<string, unknown> };
  if (!data.snapshot) return null;
  const s = data.snapshot;
  return {
    slug: String(s.slug),
    title: String(s.title),
    description: String(s.description || ''),
    isPublished: Boolean(s.isPublished),
    overallStatus: (s.overallStatus as PublicStatusPageSnapshot['overallStatus']) || 'pending',
    monitors: Array.isArray(s.monitors) ? s.monitors : [],
    recentIncidents: Array.isArray(s.recentIncidents) ? s.recentIncidents : [],
    updatedAt: toDate(s.updatedAt as string | null),
  };
}

export async function subscribeToPublicStatusPage(slug: string, email: string) {
  const cleanSlug = slug.trim().toLowerCase();
  const resp = await fetch(`/api/public/status/${encodeURIComponent(cleanSlug)}/subscribers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return parseJsonOrThrow<{
    subscribed: boolean;
    pendingConfirmation: boolean;
    alreadySubscribed: boolean;
    emailSent: boolean;
    deliveryStatus: 'sent' | 'failed' | 'skipped' | 'already_active';
    message: string;
  }>(resp, 'Unable to subscribe right now.');
}

export async function confirmSubscriberToken(token: string) {
  const resp = await fetch('/api/public/subscribers/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  return parseJsonOrThrow<{
    confirmed: boolean;
    alreadyConfirmed?: boolean;
    statusPageSlug?: string;
    statusPageTitle?: string;
    message: string;
  }>(resp, 'Unable to confirm subscription.');
}

export async function unsubscribeSubscriberToken(token: string) {
  const resp = await fetch('/api/public/subscribers/unsubscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  return parseJsonOrThrow<{
    unsubscribed: boolean;
    alreadyUnsubscribed?: boolean;
    statusPageSlug?: string;
    statusPageTitle?: string;
    message: string;
  }>(resp, 'Unable to process unsubscribe request.');
}
