import type { CheckResult, MonitorStatus } from '../monitorEngine.ts';

export type MonitorType = 'website' | 'api';
export type HttpMethod = 'GET' | 'HEAD' | 'POST';

export interface UserProfileRecord {
  uid: string;
  email: string;
  displayName: string;
  plan: 'free';
  accountStatus: string;
  monitorLimit: number;
  createdAt: string;
  updatedAt: string;
}

export interface MonitorRecord {
  id: string;
  ownerId: string;
  name: string;
  url: string;
  type: MonitorType;
  method: HttpMethod;
  expectedStatusCodes: number[];
  customHeaders: Record<string, string>;
  intervalSeconds: number;
  failureThreshold: number;
  recoveryThreshold: number;
  status: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastCheckAt: string | null;
  lastStatusCode: number | null;
  lastResponseTimeMs: number | null;
  lastError: string | null;
  uptime24h: number | null;
  avgLatency24h: number | null;
  totalChecks: number;
  successfulChecks: number;
  createdAt: string;
  updatedAt: string;
}

export interface MonitorCheckRecord {
  id: string;
  ownerId: string;
  monitorId: string;
  checkedAt: string;
  success: boolean;
  statusCode: number | null;
  responseTimeMs: number;
  errorCategory: string;
  errorMessage: string | null;
}

export interface IncidentEventRecord {
  id?: string;
  type: 'opened' | 'update' | 'resolved';
  message: string;
  timestamp: string;
}

export interface IncidentRecord {
  id: string;
  ownerId: string;
  monitorId: string;
  monitorName: string;
  status: 'active' | 'resolved';
  startedAt: string;
  resolvedAt: string | null;
  durationSeconds: number | null;
  reason: string;
  events: IncidentEventRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface AlertChannelRecord {
  id: string;
  ownerId: string;
  name: string;
  type: 'email' | 'webhook';
  target: string;
  enabled: boolean;
  notifyDown: boolean;
  notifyRecovery: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDeliveryRecord {
  id: string;
  ownerId: string;
  incidentId: string | null;
  channelId: string | null;
  channelType: 'email' | 'webhook';
  eventType: 'down' | 'recovery' | 'test';
  status: 'sent' | 'failed' | 'skipped';
  attempts: number;
  errorMessage: string | null;
  sentAt: string;
}

export interface StatusPageRecord {
  id: string;
  ownerId: string;
  slug: string;
  title: string;
  description: string;
  monitorIds: string[];
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicStatusPageSnapshotRecord {
  slug: string;
  title: string;
  description: string;
  isPublished: boolean;
  overallStatus: 'operational' | 'degraded' | 'down' | 'pending';
  monitors: Array<{
    id: string;
    name: string;
    status: MonitorStatus;
    uptime24h: number | null;
    avgLatency24h: number | null;
    lastCheckAt: string | null;
  }>;
  recentIncidents: Array<{
    id: string;
    monitorName: string;
    status: 'active' | 'resolved';
    reason: string;
    startedAt: string;
    resolvedAt: string | null;
    durationSeconds: number | null;
  }>;
  updatedAt: string;
}

export type SubscriberStatus = 'pending' | 'active' | 'unsubscribed';

export interface SubscriberSubscribeInput {
  confirmTokenHash: string;
  confirmExpiresAt: string;
  unsubscribeTokenHash: string;
}

export interface SubscriberSubscribeResult {
  outcome: 'created_pending' | 'reissued_pending' | 'already_active';
  statusPageId: string;
  statusPageSlug: string;
  statusPageTitle: string;
  subscriberId: string;
}

export interface SubscriberActionResult {
  ok: boolean;
  reason?: 'invalid_token' | 'expired_token' | 'page_unavailable';
  alreadyDone?: boolean;
  statusPageSlug?: string;
  statusPageTitle?: string;
}

export interface PublishedSubscriberTarget {
  subscriberId: string;
  email: string;
  statusPageId: string;
  statusPageSlug: string;
  statusPageTitle: string;
}

export interface SubscriberDeliveryRecord {
  id: string;
  statusPageId: string;
  subscriberId: string;
  incidentId: string | null;
  eventType: 'confirm' | 'down' | 'recovery';
  status: 'sent' | 'failed' | 'skipped';
  attempts: number;
  errorMessage: string | null;
  sentAt: string;
}

export interface AuditLogRecord {
  id: string;
  ownerId: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  summary: string;
  createdAt: string;
}

export interface SchedulerRunRecord {
  runId: string;
  trigger: 'cron' | 'manual' | 'internal';
  startedAt: string;
  finishedAt: string | null;
  dueCount: number;
  checkedCount: number;
  successCount: number;
  failureCount: number;
  skippedOverlap: boolean;
  status: 'running' | 'completed' | 'skipped' | 'failed';
}

export interface CheckExecutionRecordResult {
  monitor: MonitorRecord;
  check: MonitorCheckRecord;
  incidentId: string | null;
  openedIncident: boolean;
  resolvedIncident: boolean;
  durationSeconds: number | null;
}

export interface CreateMonitorInput {
  id?: string;
  name: string;
  url: string;
  type: MonitorType;
  method: HttpMethod;
  expectedStatusCodes: number[];
  customHeaders: Record<string, string>;
  intervalSeconds: number;
  failureThreshold: number;
  recoveryThreshold: number;
}

export interface UpdateMonitorInput extends CreateMonitorInput {
  status?: MonitorStatus;
}

export interface MonitorChecksQueryOptions {
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}

export interface PulseMonitorStore {
  isConfigured(): boolean;
  checkHealth(): Promise<{ configured: boolean; connected: boolean; error?: string }>;

  ensureUserProfile(uid: string, email: string, displayName: string, defaultMonitorLimit: number): Promise<UserProfileRecord>;
  getUserProfile(uid: string): Promise<UserProfileRecord | null>;
  updateUserDisplayName(uid: string, email: string, displayName: string): Promise<UserProfileRecord>;

  listMonitors(uid: string): Promise<MonitorRecord[]>;
  getMonitor(uid: string, monitorId: string): Promise<MonitorRecord | null>;
  countUserMonitors(uid: string): Promise<number>;
  createMonitor(uid: string, input: CreateMonitorInput): Promise<MonitorRecord>;
  updateMonitor(uid: string, monitorId: string, input: UpdateMonitorInput): Promise<MonitorRecord | null>;
  setMonitorPaused(uid: string, monitorId: string, paused: boolean): Promise<MonitorRecord | null>;
  deleteMonitor(uid: string, monitorId: string): Promise<boolean>;

  listDueMonitors(options: { forceAll?: boolean; ownerId?: string; nowMs?: number }): Promise<MonitorRecord[]>;
  recordMonitorCheckTransaction(monitorId: string, ownerUid: string, check: CheckResult): Promise<CheckExecutionRecordResult | null>;
  listMonitorChecks(
    uid: string,
    monitorId: string,
    options?: MonitorChecksQueryOptions,
  ): Promise<{ checks: MonitorCheckRecord[]; total: number }>;
  cleanupOldChecks(uid: string, retentionDays: number): Promise<number>;

  listIncidents(uid: string): Promise<IncidentRecord[]>;
  addIncidentEvent(uid: string, incidentId: string, message: string): Promise<IncidentRecord | null>;
  resolveIncident(uid: string, incidentId: string): Promise<IncidentRecord | null>;

  listAlertChannels(uid: string): Promise<AlertChannelRecord[]>;
  getEnabledChannelsForEvent(uid: string, eventType: 'down' | 'recovery'): Promise<AlertChannelRecord[]>;
  createAlertChannel(
    uid: string,
    input: { id?: string; name: string; type: 'email' | 'webhook'; target: string; notifyDown: boolean; notifyRecovery: boolean },
  ): Promise<AlertChannelRecord>;
  updateAlertChannel(uid: string, channelId: string, updates: { enabled?: boolean; notifyDown?: boolean; notifyRecovery?: boolean; name?: string }): Promise<AlertChannelRecord | null>;
  deleteAlertChannel(uid: string, channelId: string): Promise<boolean>;

  recordNotificationDelivery(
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
  ): Promise<NotificationDeliveryRecord>;
  listNotificationDeliveries(uid: string): Promise<NotificationDeliveryRecord[]>;

  listStatusPages(uid: string): Promise<StatusPageRecord[]>;
  saveStatusPage(
    uid: string,
    input: {
      id?: string;
      slug: string;
      title: string;
      description: string;
      monitorIds: string[];
      isPublished: boolean;
    },
  ): Promise<StatusPageRecord>;
  deleteStatusPage(uid: string, pageId: string): Promise<boolean>;
  getPublicStatusPage(slug: string): Promise<PublicStatusPageSnapshotRecord | null>;

  subscribeToStatusPage(
    slug: string,
    email: string,
    tokens: SubscriberSubscribeInput,
  ): Promise<SubscriberSubscribeResult>;
  confirmStatusPageSubscriber(tokenHash: string): Promise<SubscriberActionResult>;
  unsubscribeStatusPageSubscriber(tokenHash: string): Promise<SubscriberActionResult>;
  listPublishedSubscriberTargetsForMonitor(
    monitorId: string,
    incidentId: string | null,
    eventType: 'down' | 'recovery',
  ): Promise<PublishedSubscriberTarget[]>;
  recordSubscriberNotificationDelivery(delivery: {
    statusPageId: string;
    subscriberId: string;
    incidentId: string | null;
    eventType: 'confirm' | 'down' | 'recovery';
    status: 'sent' | 'failed' | 'skipped';
    attempts: number;
    errorMessage?: string;
    unsubscribeTokenHash?: string;
  }): Promise<SubscriberDeliveryRecord>;
  listSubscriberNotificationDeliveries(statusPageId: string): Promise<SubscriberDeliveryRecord[]>;

  logAuditEvent(uid: string, action: string, resourceType: string, resourceId: string | null, summary: string): Promise<void>;
  listAuditLogs(uid: string): Promise<AuditLogRecord[]>;

  tryAcquireSchedulerLock(): Promise<{ acquired: boolean; release: () => Promise<void> }>;
  recordSchedulerRunStart(run: SchedulerRunRecord): Promise<void>;
  recordSchedulerRunFinish(run: SchedulerRunRecord): Promise<void>;
  listSchedulerRuns(limit?: number): Promise<SchedulerRunRecord[]>;
}
