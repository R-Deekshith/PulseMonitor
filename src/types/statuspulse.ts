export type MonitorStatus = 'operational' | 'degraded' | 'down' | 'paused' | 'pending';
export type MonitorType = 'website' | 'api';
export type HttpMethod = 'GET' | 'HEAD' | 'POST';

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  plan: 'free';
  monitorLimit: number;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface Monitor {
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
  lastCheckAt: Date | null;
  lastStatusCode: number | null;
  lastResponseTimeMs: number | null;
  lastError: string | null;
  uptime24h: number | null;
  avgLatency24h: number | null;
  totalChecks: number;
  successfulChecks: number;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface MonitorCheck {
  id: string;
  ownerId: string;
  monitorId: string;
  checkedAt: Date;
  success: boolean;
  statusCode: number | null;
  responseTimeMs: number;
  errorCategory: string;
  errorMessage: string | null;
}

export interface IncidentEvent {
  type: 'opened' | 'update' | 'resolved';
  message: string;
  timestamp: string;
}

export interface Incident {
  id: string;
  ownerId: string;
  monitorId: string;
  monitorName: string;
  status: 'active' | 'resolved';
  startedAt: Date | null;
  resolvedAt: Date | null;
  durationSeconds: number | null;
  reason: string;
  events: IncidentEvent[];
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface AlertChannel {
  id: string;
  ownerId: string;
  name: string;
  type: 'email' | 'webhook';
  target: string;
  enabled: boolean;
  notifyDown: boolean;
  notifyRecovery: boolean;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface NotificationDelivery {
  id: string;
  ownerId: string;
  incidentId: string | null;
  channelId: string | null;
  channelType: 'email' | 'webhook';
  eventType: 'down' | 'recovery' | 'test';
  status: 'sent' | 'failed' | 'skipped';
  attempts: number;
  errorMessage: string | null;
  sentAt: Date | null;
}

export interface StatusPageConfig {
  id: string;
  ownerId: string;
  slug: string;
  title: string;
  description: string;
  monitorIds: string[];
  isPublished: boolean;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface PublicMonitorSummary {
  id: string;
  name: string;
  status: MonitorStatus;
  uptime24h: number | null;
  avgLatency24h: number | null;
  lastCheckAt: string | null;
}

export interface PublicIncidentSummary {
  id: string;
  monitorName: string;
  status: 'active' | 'resolved';
  reason: string;
  startedAt: string;
  resolvedAt: string | null;
  durationSeconds: number | null;
}

export interface PublicStatusPageSnapshot {
  slug: string;
  title: string;
  description: string;
  isPublished: boolean;
  overallStatus: 'operational' | 'degraded' | 'down' | 'pending';
  monitors: PublicMonitorSummary[];
  recentIncidents: PublicIncidentSummary[];
  updatedAt: Date | null;
}

export interface PublicSubscribeResponse {
  subscribed: boolean;
  pendingConfirmation: boolean;
  alreadySubscribed: boolean;
  emailSent: boolean;
  deliveryStatus: 'sent' | 'failed' | 'skipped' | 'already_active';
  message: string;
}

export interface SubscriberActionResponse {
  confirmed?: boolean;
  alreadyConfirmed?: boolean;
  unsubscribed?: boolean;
  alreadyUnsubscribed?: boolean;
  statusPageSlug?: string;
  statusPageTitle?: string;
  message?: string;
  error?: string;
}

export interface AuditLogEntry {
  id: string;
  ownerId: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  summary: string;
  createdAt: Date | null;
}

export interface ServerCapabilities {
  databaseConfigured?: boolean;
  databaseConnected?: boolean;
  resendConfigured: boolean;
  schedulerSecretConfigured: boolean;
  webhookSigningConfigured: boolean;
}

export interface PlanLimits {
  freePlanMaxMonitors: number;
  defaultIntervalSeconds: number;
  retentionDays: number;
  monitorConcurrency: number;
  monitorTimeoutMs: number;
}
