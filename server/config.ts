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
    port: Number(process.env['PORT'] || 3000),
    databaseUrl,
    directUrl,
    pgSslMode,
    freePlanMaxMonitors: Math.max(1, Math.min(Number(process.env['FREE_PLAN_MAX_MONITORS'] || 10), 100)),
    defaultIntervalSeconds: Math.max(300, Number(process.env['FREE_PLAN_CHECK_INTERVAL_SECONDS'] || 300)),
    retentionDays: Math.max(1, Math.min(Number(process.env['FREE_PLAN_RETENTION_DAYS'] || 7), 90)),
    monitorConcurrency: Math.max(1, Math.min(Number(process.env['MONITOR_CONCURRENCY'] || 5), 20)),
    monitorTimeoutMs: Math.max(1000, Math.min(Number(process.env['MONITOR_TIMEOUT_MS'] || 10000), 30000)),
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
