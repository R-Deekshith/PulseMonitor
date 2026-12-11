import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import * as Sentry from '@sentry/node';
import {
  dispatchAlertsForTransition,
  dispatchChannelNotification,
  dispatchSubscriberAlertsForMonitorTransition,
  generateSubscriberToken,
  hashSubscriberToken,
  resolvePublicAppBaseUrl,
  sendSubscriberConfirmationEmail,
  type AlertDispatchOptions,
} from './alertDispatcher.ts';
import { getAppConfig } from './config.ts';
import { PgStatusPulseStore } from './db/pgRepository.ts';
import type { HttpMethod, MonitorType, StatusPulseStore } from './db/types.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from './firebaseAdmin.ts';
import { executeHttpCheck, runBoundedBatch, sanitizeCustomHeaders } from './monitorEngine.ts';
import type { SendEmailOptions } from './notifications.ts';
import { MonitorScheduler } from './scheduler.ts';
import { SsrfValidationError, validateMonitorUrl } from './ssrf.ts';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, RateLimitBucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    if (buckets.size > 1000) {
      for (const [bucketKey, entry] of buckets.entries()) {
        if (now >= entry.resetAt) {
          buckets.delete(bucketKey);
        }
      }
    }
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count++;
    if (bucket.count > maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.' });
      return;
    }
    next();
  };
}

function safeCompareSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

class InputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputValidationError';
  }
}

function parseBoundedInteger(
  value: unknown,
  field: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || value === null) return fallback;
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new InputValidationError(`${field} must be a valid whole number.`);
  }
  return Math.min(maximum, Math.max(minimum, parsed));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseMonitorInput(body: Record<string, unknown>, defaultIntervalSeconds: number) {
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
  const url = typeof body.url === 'string' ? body.url.trim().slice(0, 500) : '';
  const type: MonitorType = body.type === 'api' ? 'api' : 'website';
  const method: HttpMethod = body.method === 'HEAD' || body.method === 'POST' ? body.method : 'GET';
  const expectedStatusCodes = Array.isArray(body.expectedStatusCodes)
    ? body.expectedStatusCodes
        .filter((c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 100 && c <= 599)
        .slice(0, 10)
    : [200, 201, 202, 204, 301, 302];

  const customHeaders = sanitizeCustomHeaders(
    body.customHeaders && typeof body.customHeaders === 'object' && !Array.isArray(body.customHeaders)
      ? (body.customHeaders as Record<string, string>)
      : {},
  );

  const intervalSeconds = parseBoundedInteger(
    body.intervalSeconds,
    'intervalSeconds',
    defaultIntervalSeconds,
    defaultIntervalSeconds,
    86400,
  );
  const failureThreshold = parseBoundedInteger(body.failureThreshold, 'failureThreshold', 2, 1, 10);
  const recoveryThreshold = parseBoundedInteger(body.recoveryThreshold, 'recoveryThreshold', 1, 1, 10);

  return {
    name,
    url,
    type,
    method,
    expectedStatusCodes: expectedStatusCodes.length > 0 ? expectedStatusCodes : [200],
    customHeaders,
    intervalSeconds,
    failureThreshold,
    recoveryThreshold,
  };
}

export interface CreateApiAppOptions {
  authMiddleware?: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  allowLoopbackInTest?: boolean;
  schedulerSecretOverride?: string;
  store?: StatusPulseStore;
  emailOptions?: SendEmailOptions;
  publicBaseUrl?: string;
}

export function createApiApp(options: CreateApiAppOptions = {}) {
  const app = express();
  const config = getAppConfig();
  const store = options.store || new PgStatusPulseStore();
  const scheduler = new MonitorScheduler(store);
  const requireAuth = options.authMiddleware || requireFirebaseAuth;
  const dispatchOpts: AlertDispatchOptions = {
    allowLoopbackInTest: Boolean(options.allowLoopbackInTest),
    emailOptions: options.emailOptions,
    publicBaseUrl: options.publicBaseUrl,
  };

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Baseline browser security headers. CSP is intentionally not forced here because
  // the app uses Firebase popup auth, Google Fonts, and user-configured status-page embeds.
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '100kb' }));

  // Mutating API routes accept JSON objects only. Empty bodies are normalized to {}.
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      if (req.body === undefined) req.body = {};
      if (!isPlainObject(req.body)) {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }
    }
    next();
  });

  // Secure CORS policy for /api/* routes (never trust spoofable x-forwarded-host or wildcard origins)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    const isSameHost =
      Boolean(origin && hostHeader) &&
      (origin === `https://${hostHeader}` || origin === `http://${hostHeader}`);

    const normalizedAllowed = config.allowedOrigins
      .map((o) => o.replace(/\/+$/, ''))
      .filter((o) => /^https?:\/\//i.test(o));

    if (origin && (normalizedAllowed.includes(origin) || isSameHost)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Scheduler-Secret');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/api', createRateLimiter(180, 60_000));
  const checkLimiter = createRateLimiter(45, 60_000);
  const publicSubscribeLimiter = createRateLimiter(15, 60_000);
  const publicTokenLimiter = createRateLimiter(30, 60_000);

  const requireDatabase = (_req: Request, res: Response, next: NextFunction) => {
    if (!store.isConfigured()) {
      res.status(503).json({
        error: 'PostgreSQL database is not configured. Set DATABASE_URL on the server.',
      });
      return;
    }
    next();
  };

  const ensureCurrentUser = async (req: AuthenticatedRequest) => {
    const liveConfig = getAppConfig();
    const uid = req.user!.uid;
    const email = req.user!.email || 'user@example.com';
    const displayName =
      typeof req.user!.name === 'string' && req.user!.name.trim()
        ? req.user!.name
        : email.split('@')[0] || 'StatusPulse User';
    return store.ensureUserProfile(uid, email, displayName, liveConfig.freePlanMaxMonitors);
  };

  // Health & capabilities probe
  app.get('/api/health', async (_req: Request, res: Response) => {
    const liveConfig = getAppConfig();
    const dbStatus = await store.checkHealth();
    const databaseReady = dbStatus.configured && dbStatus.connected;
    const isProduction = process.env['NODE_ENV'] === 'production';
    res.status(isProduction && !databaseReady ? 503 : 200).json({
      ok: databaseReady,
      service: 'StatusPulse',
      timestamp: new Date().toISOString(),
      database: dbStatus,
      capabilities: {
        databaseConfigured: dbStatus.configured,
        databaseConnected: dbStatus.connected,
        resendConfigured: Boolean(liveConfig.resendApiKey && liveConfig.emailFrom),
        schedulerSecretConfigured: liveConfig.isSchedulerSecretConfigured,
        webhookSigningConfigured: Boolean(liveConfig.webhookSigningSecret),
      },
      limits: {
        freePlanMaxMonitors: liveConfig.freePlanMaxMonitors,
        defaultIntervalSeconds: liveConfig.defaultIntervalSeconds,
        retentionDays: liveConfig.retentionDays,
        monitorConcurrency: liveConfig.monitorConcurrency,
        monitorTimeoutMs: liveConfig.monitorTimeoutMs,
      },
    });
  });

  // --- User Profile & Plan Limits ---
  app.get('/api/me', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const profile = await ensureCurrentUser(req);
      const monitorCount = await store.countUserMonitors(req.user!.uid);
      res.json({ profile, usage: { monitorCount } });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load profile.' });
    }
  });

  app.patch('/api/me', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { displayName } = req.body as { displayName?: unknown };
      if (typeof displayName !== 'string' || !displayName.trim()) {
        res.status(400).json({ error: 'Display name is required.' });
        return;
      }
      await ensureCurrentUser(req);
      const profile = await store.updateUserDisplayName(
        req.user!.uid,
        req.user!.email || 'user@example.com',
        displayName,
      );
      res.json({ profile });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update profile.' });
    }
  });

  // --- SSRF URL Validation ---
  app.post('/api/monitors/validate-url', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const { url } = req.body as { url?: unknown };
    if (typeof url !== 'string' || !url.trim()) {
      res.status(400).json({ valid: false, error: 'A valid HTTP or HTTPS URL is required.' });
      return;
    }

    try {
      await validateMonitorUrl(url, dispatchOpts);
      res.json({ valid: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'URL validation failed.';
      const code = err instanceof SsrfValidationError ? err.code : 'INVALID_URL';
      res.status(400).json({ valid: false, code, error: message });
    }
  });

  // --- Monitors CRUD & Execution ---
  app.get('/api/monitors', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await ensureCurrentUser(req);
      const monitors = await store.listMonitors(req.user!.uid);
      res.json({ monitors });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list monitors.' });
    }
  });

  app.post('/api/monitors', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const liveConfig = getAppConfig();
      const profile = await ensureCurrentUser(req);
      const existingCount = await store.countUserMonitors(req.user!.uid);
      if (existingCount >= profile.monitorLimit) {
        res.status(403).json({
          error: `Monitor limit reached (${profile.monitorLimit} monitors). Delete an unused monitor to add another.`,
        });
        return;
      }

      const input = parseMonitorInput((req.body || {}) as Record<string, unknown>, liveConfig.defaultIntervalSeconds);
      if (!input.name) {
        res.status(400).json({ error: 'Monitor name is required.' });
        return;
      }
      if (!input.url) {
        res.status(400).json({ error: 'Monitor URL is required.' });
        return;
      }

      try {
        await validateMonitorUrl(input.url, dispatchOpts);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Target URL failed security validation.';
        const code = err instanceof SsrfValidationError ? err.code : 'INVALID_URL';
        res.status(400).json({ error: message, code });
        return;
      }

      const monitor = await store.createMonitor(req.user!.uid, input);
      res.status(201).json({ monitor });
    } catch (err) {
      const status = err instanceof InputValidationError ? 400 : 500;
      if (status >= 500) Sentry.captureException(err);
      res.status(status).json({ error: err instanceof Error ? err.message : 'Failed to create monitor.' });
    }
  });

  app.get('/api/monitors/:id', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const monitor = await store.getMonitor(req.user!.uid, String(req.params.id));
      if (!monitor) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }
      res.json({ monitor });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to fetch monitor.' });
    }
  });

  app.patch('/api/monitors/:id', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const liveConfig = getAppConfig();
      const existing = await store.getMonitor(req.user!.uid, String(req.params.id));
      if (!existing) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }

      const input = parseMonitorInput((req.body || {}) as Record<string, unknown>, liveConfig.defaultIntervalSeconds);
      if (!input.name || !input.url) {
        res.status(400).json({ error: 'Monitor name and URL are required.' });
        return;
      }

      try {
        await validateMonitorUrl(input.url, dispatchOpts);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Target URL failed security validation.';
        const code = err instanceof SsrfValidationError ? err.code : 'INVALID_URL';
        res.status(400).json({ error: message, code });
        return;
      }

      const monitor = await store.updateMonitor(req.user!.uid, existing.id, input);
      res.json({ monitor });
    } catch (err) {
      const status = err instanceof InputValidationError ? 400 : 500;
      if (status >= 500) Sentry.captureException(err);
      res.status(status).json({ error: err instanceof Error ? err.message : 'Failed to update monitor.' });
    }
  });

  app.post('/api/monitors/:id/pause', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const monitor = await store.setMonitorPaused(req.user!.uid, String(req.params.id), true);
      if (!monitor) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }
      res.json({ monitor });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to pause monitor.' });
    }
  });

  app.post('/api/monitors/:id/resume', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const monitor = await store.setMonitorPaused(req.user!.uid, String(req.params.id), false);
      if (!monitor) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }
      res.json({ monitor });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resume monitor.' });
    }
  });

  app.delete('/api/monitors/:id', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const deleted = await store.deleteMonitor(req.user!.uid, String(req.params.id));
      if (!deleted) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete monitor.' });
    }
  });

  // Execute an immediate real HTTP check for an owned monitor, persist result + update incidents + dispatch alerts
  app.post('/api/monitors/:id/check', requireAuth, requireDatabase, checkLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const monitor = await store.getMonitor(req.user!.uid, String(req.params.id));
      if (!monitor) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }
      if (monitor.status === 'paused') {
        res.status(400).json({ error: 'Resume this paused monitor before running a check.' });
        return;
      }

      const result = await executeHttpCheck(
        {
          url: monitor.url,
          method: monitor.method,
          expectedStatusCodes: monitor.expectedStatusCodes,
          customHeaders: monitor.customHeaders,
        },
        dispatchOpts,
      );

      const recorded = await store.recordMonitorCheckTransaction(monitor.id, req.user!.uid, result);
      if (!recorded) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }

      const reqBaseUrl = options.publicBaseUrl || resolvePublicAppBaseUrl(`${req.protocol}://${req.get('host') || 'localhost:3000'}`);
      const transitionDispatchOpts: AlertDispatchOptions = { ...dispatchOpts, publicBaseUrl: reqBaseUrl };

      if (recorded.openedIncident) {
        const reason = result.errorMessage || result.errorCategory;
        await Promise.all([
          dispatchAlertsForTransition(
            {
              ownerId: req.user!.uid,
              incidentId: recorded.incidentId,
              eventType: 'down',
              monitorName: monitor.name,
              monitorUrl: monitor.url,
              reason,
              durationSeconds: null,
            },
            store,
            transitionDispatchOpts,
          ).catch(() => undefined),
          dispatchSubscriberAlertsForMonitorTransition(
            {
              monitorId: monitor.id,
              incidentId: recorded.incidentId,
              eventType: 'down',
              monitorName: monitor.name,
              reason,
              durationSeconds: null,
            },
            store,
            transitionDispatchOpts,
          ).catch(() => undefined),
        ]);
      } else if (recorded.resolvedIncident) {
        const reason = `Recovered with HTTP ${result.statusCode ?? 'OK'} in ${result.responseTimeMs} ms.`;
        await Promise.all([
          dispatchAlertsForTransition(
            {
              ownerId: req.user!.uid,
              incidentId: recorded.incidentId,
              eventType: 'recovery',
              monitorName: monitor.name,
              monitorUrl: monitor.url,
              reason,
              durationSeconds: recorded.durationSeconds,
            },
            store,
            transitionDispatchOpts,
          ).catch(() => undefined),
          dispatchSubscriberAlertsForMonitorTransition(
            {
              monitorId: monitor.id,
              incidentId: recorded.incidentId,
              eventType: 'recovery',
              monitorName: monitor.name,
              reason,
              durationSeconds: recorded.durationSeconds,
            },
            store,
            transitionDispatchOpts,
          ).catch(() => undefined),
        ]);
      }

      res.json(recorded);
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to run check.' });
    }
  });

  // Run checks immediately for all active monitors belonging to the signed-in user
  app.post('/api/monitors/run-due', requireAuth, requireDatabase, checkLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const liveConfig = getAppConfig();
      const monitors = (await store.listMonitors(req.user!.uid)).filter((m) => m.status !== 'paused');
      const reqBaseUrl = options.publicBaseUrl || resolvePublicAppBaseUrl(`${req.protocol}://${req.get('host') || 'localhost:3000'}`);
      const transitionDispatchOpts: AlertDispatchOptions = { ...dispatchOpts, publicBaseUrl: reqBaseUrl };

      const settled = await runBoundedBatch(monitors, liveConfig.monitorConcurrency, async (mon) => {
        const result = await executeHttpCheck(
          {
            url: mon.url,
            method: mon.method,
            expectedStatusCodes: mon.expectedStatusCodes,
            customHeaders: mon.customHeaders,
          },
          dispatchOpts,
        );
        const recorded = await store.recordMonitorCheckTransaction(mon.id, req.user!.uid, result);
        if (recorded?.openedIncident) {
          const reason = result.errorMessage || result.errorCategory;
          await Promise.all([
            dispatchAlertsForTransition(
              {
                ownerId: req.user!.uid,
                incidentId: recorded.incidentId,
                eventType: 'down',
                monitorName: mon.name,
                monitorUrl: mon.url,
                reason,
                durationSeconds: null,
              },
              store,
              transitionDispatchOpts,
            ).catch(() => undefined),
            dispatchSubscriberAlertsForMonitorTransition(
              {
                monitorId: mon.id,
                incidentId: recorded.incidentId,
                eventType: 'down',
                monitorName: mon.name,
                reason,
                durationSeconds: null,
              },
              store,
              transitionDispatchOpts,
            ).catch(() => undefined),
          ]);
        } else if (recorded?.resolvedIncident) {
          const reason = `Recovered with HTTP ${result.statusCode ?? 'OK'} in ${result.responseTimeMs} ms.`;
          await Promise.all([
            dispatchAlertsForTransition(
              {
                ownerId: req.user!.uid,
                incidentId: recorded.incidentId,
                eventType: 'recovery',
                monitorName: mon.name,
                monitorUrl: mon.url,
                reason,
                durationSeconds: recorded.durationSeconds,
              },
              store,
              transitionDispatchOpts,
            ).catch(() => undefined),
            dispatchSubscriberAlertsForMonitorTransition(
              {
                monitorId: mon.id,
                incidentId: recorded.incidentId,
                eventType: 'recovery',
                monitorName: mon.name,
                reason,
                durationSeconds: recorded.durationSeconds,
              },
              store,
              transitionDispatchOpts,
            ).catch(() => undefined),
          ]);
        }
        return recorded;
      });

      const refreshed = await store.listMonitors(req.user!.uid);
      res.json({
        checkedCount: settled.filter((r) => r.status === 'fulfilled').length,
        monitors: refreshed,
      });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to run monitors.' });
    }
  });

  app.get('/api/monitors/:id/checks', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const monitor = await store.getMonitor(req.user!.uid, String(req.params.id));
      if (!monitor) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }
      const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
      const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
      const page = req.query.page ? Number(req.query.page) : 1;
      const limit = req.query.limit ? Number(req.query.limit) : 250;

      const result = await store.listMonitorChecks(req.user!.uid, monitor.id, {
        startDate,
        endDate,
        page,
        limit,
      });
      res.json(result);
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list monitor checks.' });
    }
  });

  // --- Incidents & Timeline Events ---
  app.get('/api/incidents', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const incidents = await store.listIncidents(req.user!.uid);
      res.json({ incidents });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list incidents.' });
    }
  });

  app.post('/api/incidents/:id/events', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { message } = req.body as { message?: unknown };
      if (typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'Incident update message is required.' });
        return;
      }
      const incident = await store.addIncidentEvent(req.user!.uid, String(req.params.id), message);
      if (!incident) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
      }
      res.json({ incident });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to add incident update.' });
    }
  });

  app.post('/api/incidents/:id/resolve', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const existingIncidents = await store.listIncidents(req.user!.uid);
      const before = existingIncidents.find((i) => i.id === String(req.params.id));
      const incident = await store.resolveIncident(req.user!.uid, String(req.params.id));
      if (!incident) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
      }

      if (before && before.status === 'active' && incident.status === 'resolved') {
        const reqBaseUrl =
          options.publicBaseUrl ||
          resolvePublicAppBaseUrl(`${req.protocol}://${req.get('host') || 'localhost:3000'}`);
        await dispatchSubscriberAlertsForMonitorTransition(
          {
            monitorId: incident.monitorId,
            incidentId: incident.id,
            eventType: 'recovery',
            monitorName: incident.monitorName,
            reason: 'Marked resolved by operator.',
            durationSeconds: incident.durationSeconds,
          },
          store,
          { ...dispatchOpts, publicBaseUrl: reqBaseUrl },
        ).catch(() => undefined);
      }

      res.json({ incident });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resolve incident.' });
    }
  });

  // --- Alert Channels & Notification Deliveries ---
  app.get('/api/alert-channels', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const channels = await store.listAlertChannels(req.user!.uid);
      res.json({ channels });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list alert channels.' });
    }
  });

  app.post('/api/alert-channels', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await ensureCurrentUser(req);
      const { name, type, target, notifyDown, notifyRecovery } = req.body as {
        name?: unknown;
        type?: unknown;
        target?: unknown;
        notifyDown?: unknown;
        notifyRecovery?: unknown;
      };

      const cleanName = typeof name === 'string' ? name.trim().slice(0, 100) : '';
      const cleanType = type === 'webhook' ? 'webhook' : type === 'email' ? 'email' : null;
      const cleanTarget = typeof target === 'string' ? target.trim().slice(0, 300) : '';

      if (!cleanName || !cleanType || !cleanTarget) {
        res.status(400).json({ error: 'Channel name, type, and target are required.' });
        return;
      }

      if (cleanType === 'email') {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTarget)) {
          res.status(400).json({ error: 'Please provide a valid email address.' });
          return;
        }
      } else {
        try {
          await validateMonitorUrl(cleanTarget, dispatchOpts);
        } catch (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : 'Webhook URL failed security validation.',
          });
          return;
        }
      }

      const channel = await store.createAlertChannel(req.user!.uid, {
        name: cleanName,
        type: cleanType,
        target: cleanTarget,
        notifyDown: notifyDown !== false,
        notifyRecovery: notifyRecovery !== false,
      });
      res.status(201).json({ channel });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create alert channel.' });
    }
  });

  app.patch('/api/alert-channels/:id', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body as { enabled?: unknown; notifyDown?: unknown; notifyRecovery?: unknown; name?: unknown };
      const updated = await store.updateAlertChannel(req.user!.uid, String(req.params.id), {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        notifyDown: typeof body.notifyDown === 'boolean' ? body.notifyDown : undefined,
        notifyRecovery: typeof body.notifyRecovery === 'boolean' ? body.notifyRecovery : undefined,
        name: typeof body.name === 'string' ? body.name : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: 'Alert channel not found.' });
        return;
      }
      res.json({ channel: updated });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update alert channel.' });
    }
  });

  app.delete('/api/alert-channels/:id', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const deleted = await store.deleteAlertChannel(req.user!.uid, String(req.params.id));
      if (!deleted) {
        res.status(404).json({ error: 'Alert channel not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete alert channel.' });
    }
  });

  app.post('/api/alert-channels/:id/test', requireAuth, requireDatabase, checkLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const channels = await store.listAlertChannels(req.user!.uid);
      const channel = channels.find((c) => c.id === String(req.params.id));
      if (!channel) {
        res.status(404).json({ error: 'Alert channel not found.' });
        return;
      }

      const rawOrigin = (req.body as { originUrl?: unknown } | undefined)?.originUrl;
      let origin = 'https://statuspulse.app';
      if (typeof rawOrigin === 'string' && rawOrigin.trim()) {
        try {
          const parsedOrigin = new URL(rawOrigin.trim().slice(0, 200));
          if (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') {
            origin = parsedOrigin.origin;
          }
        } catch {
          // Keep safe default origin
        }
      }

      const delivery = await dispatchChannelNotification(
        {
          ownerId: req.user!.uid,
          incidentId: null,
          eventType: 'test',
          monitorName: 'StatusPulse Test Check',
          monitorUrl: origin,
          reason: 'Manual test notification triggered from Settings.',
          channel: { id: channel.id, type: channel.type, target: channel.target },
        },
        store,
        dispatchOpts,
      );
      res.json({ delivery });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to test alert channel.' });
    }
  });

  app.get('/api/notifications/deliveries', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const deliveries = await store.listNotificationDeliveries(req.user!.uid);
      res.json({ deliveries });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list deliveries.' });
    }
  });

  // --- Status Pages (Authenticated Management) ---
  app.get('/api/status-pages', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const pages = await store.listStatusPages(req.user!.uid);
      res.json({ pages });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list status pages.' });
    }
  });

  app.post('/api/status-pages', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await ensureCurrentUser(req);
      const body = req.body as {
        slug?: unknown;
        title?: unknown;
        description?: unknown;
        monitorIds?: unknown;
        isPublished?: unknown;
      };

      if (typeof body.slug !== 'string' || typeof body.title !== 'string' || !body.title.trim()) {
        res.status(400).json({ error: 'Status page title and slug are required.' });
        return;
      }

      const page = await store.saveStatusPage(req.user!.uid, {
        slug: body.slug,
        title: body.title,
        description: typeof body.description === 'string' ? body.description : '',
        monitorIds: Array.isArray(body.monitorIds) ? body.monitorIds.map(String) : [],
        isPublished: body.isPublished !== false,
      });
      res.status(201).json({ page });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save status page.';
      if (!message.includes('slug')) Sentry.captureException(err);
      res.status(message.includes('slug') ? 400 : 500).json({ error: message });
    }
  });

  app.patch('/api/status-pages/:id', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body as {
        slug?: unknown;
        title?: unknown;
        description?: unknown;
        monitorIds?: unknown;
        isPublished?: unknown;
      };

      if (typeof body.slug !== 'string' || typeof body.title !== 'string' || !body.title.trim()) {
        res.status(400).json({ error: 'Status page title and slug are required.' });
        return;
      }

      const page = await store.saveStatusPage(req.user!.uid, {
        id: String(req.params.id),
        slug: body.slug,
        title: body.title,
        description: typeof body.description === 'string' ? body.description : '',
        monitorIds: Array.isArray(body.monitorIds) ? body.monitorIds.map(String) : [],
        isPublished: Boolean(body.isPublished),
      });
      res.json({ page });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update status page.';
      const status = message.includes('not found') ? 404 : message.includes('slug') ? 400 : 500;
      if (status >= 500) Sentry.captureException(err);
      res.status(status).json({ error: message });
    }
  });

  app.delete('/api/status-pages/:id', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const deleted = await store.deleteStatusPage(req.user!.uid, String(req.params.id));
      if (!deleted) {
        res.status(404).json({ error: 'Status page not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete status page.' });
    }
  });

  // --- Public Status Pages (Unauthenticated, Sanitized) ---
  app.get('/api/public/status/:slug', requireDatabase, async (req: Request, res: Response) => {
    try {
      const snapshot = await store.getPublicStatusPage(String(req.params.slug));
      if (!snapshot) {
        res.status(404).json({ error: 'Status page not found or unpublished.' });
        return;
      }
      res.json({ snapshot });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load public status page.' });
    }
  });

  app.post('/api/public/status/:slug/subscribers', requireDatabase, publicSubscribeLimiter, async (req: Request, res: Response) => {
    try {
      const { email } = req.body as { email?: unknown };
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (!cleanEmail || cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please provide a valid email address.' });
        return;
      }

      const confirmToken = generateSubscriberToken();
      const unsubToken = generateSubscriberToken();
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      const subResult = await store.subscribeToStatusPage(String(req.params.slug), cleanEmail, {
        confirmTokenHash: confirmToken.tokenHash,
        confirmExpiresAt: expiresAt,
        unsubscribeTokenHash: unsubToken.tokenHash,
      });

      if (subResult.outcome === 'already_active') {
        res.status(200).json({
          subscribed: true,
          pendingConfirmation: false,
          alreadySubscribed: true,
          emailSent: false,
          deliveryStatus: 'already_active',
          message: 'This email address is already confirmed and subscribed to updates for this status page.',
        });
        return;
      }

      const baseUrl =
        options.publicBaseUrl ||
        resolvePublicAppBaseUrl(`${req.protocol}://${req.get('host') || 'localhost:3000'}`);

      const delivery = await sendSubscriberConfirmationEmail(
        {
          statusPageId: subResult.statusPageId,
          statusPageSlug: subResult.statusPageSlug,
          statusPageTitle: subResult.statusPageTitle,
          subscriberId: subResult.subscriberId,
          email: cleanEmail,
          rawConfirmToken: confirmToken.rawToken,
          rawUnsubscribeToken: unsubToken.rawToken,
          baseUrl,
        },
        store,
        options.emailOptions,
      );

      if (delivery.status === 'failed') {
        res.status(502).json({
          error: 'Unable to send confirmation email right now. Please try again shortly.',
          pendingConfirmation: true,
          emailSent: false,
          deliveryStatus: 'failed',
        });
        return;
      }

      if (delivery.status === 'skipped') {
        res.status(201).json({
          subscribed: false,
          pendingConfirmation: true,
          alreadySubscribed: false,
          emailSent: false,
          deliveryStatus: 'skipped',
          message:
            'Subscription saved as pending confirmation, but email delivery is not configured on the server so confirmation could not be emailed.',
        });
        return;
      }

      res.status(201).json({
        subscribed: false,
        pendingConfirmation: true,
        alreadySubscribed: false,
        emailSent: true,
        deliveryStatus: 'sent',
        message: 'Confirmation email sent. Please check your inbox within 24 hours to activate incident notifications.',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Subscription failed.';
      if (!message.includes('not found')) Sentry.captureException(err);
      res.status(message.includes('not found') ? 404 : 500).json({ error: message });
    }
  });

  const handleConfirmSubscriber = async (req: Request, res: Response) => {
    try {
      const rawToken =
        typeof req.query.token === 'string'
          ? req.query.token
          : typeof (req.body as { token?: unknown } | undefined)?.token === 'string'
            ? String((req.body as { token?: string }).token)
            : '';
      const cleanToken = rawToken.trim();
      if (!cleanToken || cleanToken.length > 128 || !/^[a-z0-9_-]+$/i.test(cleanToken)) {
        res.status(400).json({ confirmed: false, error: 'Invalid confirmation token.' });
        return;
      }

      const result = await store.confirmStatusPageSubscriber(hashSubscriberToken(cleanToken));
      if (!result.ok) {
        if (result.reason === 'expired_token') {
          res.status(410).json({
            confirmed: false,
            error: 'This confirmation link has expired. Please re-subscribe on the status page for a fresh link.',
            statusPageSlug: result.statusPageSlug,
            statusPageTitle: result.statusPageTitle,
          });
          return;
        }
        if (result.reason === 'page_unavailable') {
          res.status(404).json({ confirmed: false, error: 'Status page not found or unpublished.' });
          return;
        }
        res.status(400).json({ confirmed: false, error: 'Invalid or already used confirmation token.' });
        return;
      }

      res.json({
        confirmed: true,
        alreadyConfirmed: Boolean(result.alreadyDone),
        statusPageSlug: result.statusPageSlug,
        statusPageTitle: result.statusPageTitle,
        message: result.alreadyDone
          ? 'Your subscription is already confirmed.'
          : 'Email confirmed! You will now receive outage and recovery updates for this status page.',
      });
    } catch (err) {
      res.status(500).json({ confirmed: false, error: err instanceof Error ? err.message : 'Confirmation failed.' });
    }
  };

  app.get('/api/public/subscribers/confirm', requireDatabase, publicTokenLimiter, handleConfirmSubscriber);
  app.post('/api/public/subscribers/confirm', requireDatabase, publicTokenLimiter, handleConfirmSubscriber);

  const handleUnsubscribeSubscriber = async (req: Request, res: Response) => {
    try {
      const rawToken =
        typeof req.query.token === 'string'
          ? req.query.token
          : typeof (req.body as { token?: unknown } | undefined)?.token === 'string'
            ? String((req.body as { token?: string }).token)
            : '';
      const cleanToken = rawToken.trim();
      if (!cleanToken || cleanToken.length > 128 || !/^[a-z0-9_-]+$/i.test(cleanToken)) {
        res.status(400).json({ unsubscribed: false, error: 'Invalid unsubscribe token.' });
        return;
      }

      const result = await store.unsubscribeStatusPageSubscriber(hashSubscriberToken(cleanToken));
      if (!result.ok) {
        res.status(404).json({ unsubscribed: false, error: 'Invalid or unknown unsubscribe link.' });
        return;
      }

      res.json({
        unsubscribed: true,
        alreadyUnsubscribed: Boolean(result.alreadyDone),
        statusPageSlug: result.statusPageSlug,
        statusPageTitle: result.statusPageTitle,
        message: result.alreadyDone
          ? 'You are already unsubscribed from status updates for this page.'
          : 'You have been unsubscribed and will no longer receive incident emails for this status page.',
      });
    } catch (err) {
      res.status(500).json({ unsubscribed: false, error: err instanceof Error ? err.message : 'Unsubscribe failed.' });
    }
  };

  app.get('/api/public/subscribers/unsubscribe', requireDatabase, publicTokenLimiter, handleUnsubscribeSubscriber);
  app.post('/api/public/subscribers/unsubscribe', requireDatabase, publicTokenLimiter, handleUnsubscribeSubscriber);

  // --- Audit Logs & Retention ---
  app.get('/api/audit-logs', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const auditLogs = await store.listAuditLogs(req.user!.uid);
      res.json({ auditLogs });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load audit logs.' });
    }
  });

  app.post('/api/retention/cleanup', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const liveConfig = getAppConfig();
      const removed = await store.cleanupOldChecks(req.user!.uid, liveConfig.retentionDays);
      res.json({ removed, retentionDays: liveConfig.retentionDays });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Retention cleanup failed.' });
    }
  });

  // --- Protected 5-Minute Cron Scheduler Endpoint ---
  app.post('/api/scheduler/run', requireDatabase, async (req: Request, res: Response) => {
    const liveConfig = getAppConfig();
    const expectedSecret = options.schedulerSecretOverride || liveConfig.schedulerSecret;
    const isConfigured = Boolean(options.schedulerSecretOverride) || liveConfig.isSchedulerSecretConfigured;

    if (!isConfigured) {
      res.status(503).json({
        error: 'Scheduler secret is not configured. Set SCHEDULER_SECRET in server environment variables.',
      });
      return;
    }

    const providedSecret = String(req.headers['x-scheduler-secret'] || '');
    if (!safeCompareSecret(providedSecret, expectedSecret)) {
      res.status(401).json({ error: 'Unauthorized scheduler request.' });
      return;
    }

    try {
      const forceAll = Boolean((req.body as { forceAll?: boolean } | undefined)?.forceAll);
      const summary = await scheduler.runDueChecks('cron', {
        forceAll,
        allowLoopbackInTest: Boolean(options.allowLoopbackInTest),
        store,
        dispatchOptions: dispatchOpts,
      });
      res.json({ ok: true, summary });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Scheduler run failed.' });
    }
  });

  app.get('/api/scheduler/runs', requireAuth, requireDatabase, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const runs = await store.listSchedulerRuns(25);
      res.json({ runs });
    } catch (err) {
      Sentry.captureException(err);
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list scheduler runs.' });
    }
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Capture uncaught route and middleware failures before the safe API error response.
  Sentry.setupExpressErrorHandler(app);

  // Keep malformed/oversized JSON failures predictable and never expose stack traces.
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (!req.originalUrl.startsWith('/api/')) {
      next(err);
      return;
    }

    const parserError = err as { type?: string };
    if (parserError?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    if (parserError?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body exceeds the 100 KB limit.' });
      return;
    }

    console.error('Unhandled API request error.');
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
