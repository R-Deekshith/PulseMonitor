import crypto from 'node:crypto';

export interface AppConfig {
  port: number;
  databaseUrl: string;
  directUrl: string;
  pgSslMode: 'require' | 'disable';
  freePlanMaxMonitors: number;
  defaultIntervalSeconds: number;
  retentionDays: number;
  monitorConcurrency: number;
  monitorTimeoutMs: number;
  maxResponseBytes: number;
  maxRedirects: number;
  schedulerSecret: string;
  isSchedulerSecretConfigured: boolean;
  resendApiKey: string;
  emailFrom: string;
  webhookSigningSecret: string;
  allowedOrigins: string[];
}

const runtimeFallbackSchedulerSecret = crypto.randomBytes(32).toString('hex');

function readBoundedInteger(
  raw: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

export function getAppConfig(): AppConfig {
  const configuredSchedulerSecret = (process.env['SCHEDULER_SECRET'] || '').trim();
  const databaseUrl = (process.env['DATABASE_URL'] || '').trim();
  const directUrl = (process.env['DIRECT_URL'] || databaseUrl).trim();
  const pgSslRaw = (process.env['PGSSL'] || '').trim().toLowerCase();
  const isLocalDb =
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1');
  const pgSslMode: 'require' | 'disable' =
    pgSslRaw === 'disable' || pgSslRaw === 'false'
      ? 'disable'
      : isLocalDb && pgSslRaw !== 'require'
        ? 'disable'
        : 'require';

  const appUrl = (process.env['APP_URL'] || '').trim();
  const frontendUrl = (process.env['FRONTEND_URL'] || '').trim();
  const allowedOrigins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    appUrl,
    frontendUrl,
  ].filter(Boolean);

  return {
    port: readBoundedInteger(process.env['PORT'], 3000, 1, 65535),
    databaseUrl,
    directUrl,
    pgSslMode,
    freePlanMaxMonitors: readBoundedInteger(process.env['FREE_PLAN_MAX_MONITORS'], 10, 1, 100),
    defaultIntervalSeconds: readBoundedInteger(process.env['FREE_PLAN_CHECK_INTERVAL_SECONDS'], 300, 300, 86400),
    retentionDays: readBoundedInteger(process.env['FREE_PLAN_RETENTION_DAYS'], 7, 1, 90),
    monitorConcurrency: readBoundedInteger(process.env['MONITOR_CONCURRENCY'], 5, 1, 20),
    monitorTimeoutMs: readBoundedInteger(process.env['MONITOR_TIMEOUT_MS'], 10000, 1000, 30000),
    maxResponseBytes: 262144, // 256 KB
    maxRedirects: 3,
    schedulerSecret: configuredSchedulerSecret || runtimeFallbackSchedulerSecret,
    isSchedulerSecretConfigured: configuredSchedulerSecret.length > 0,
    resendApiKey: (process.env['RESEND_API_KEY'] || '').trim(),
    emailFrom: (process.env['EMAIL_FROM'] || '').trim(),
    webhookSigningSecret: (process.env['WEBHOOK_SIGNING_SECRET'] || '').trim(),
    allowedOrigins,
  };
}
