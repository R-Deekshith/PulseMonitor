import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { dispatchAlertsForTransition, dispatchChannelNotification } from './alertDispatcher.ts';
import { getAppConfig } from './config.ts';
import { PgStatusPulseStore } from './db/pgRepository.ts';
import type { HttpMethod, MonitorType, StatusPulseStore } from './db/types.ts';
import { requireFirebaseAuth, type AuthenticatedRequest } from './firebaseAdmin.ts';
import { executeHttpCheck, runBoundedBatch, sanitizeCustomHeaders } from './monitorEngine.ts';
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
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count++;
    if (bucket.count > maxRequests) {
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

  const intervalSeconds = Math.max(defaultIntervalSeconds, Number(body.intervalSeconds || defaultIntervalSeconds));
  const failureThreshold = Math.min(Math.max(Math.round(Number(body.failureThreshold || 2)), 1), 10);
  const recoveryThreshold = Math.min(Math.max(Math.round(Number(body.recoveryThreshold || 1)), 1), 10);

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
}

export function createApiApp(options: CreateApiAppOptions = {}) {
  const app = express();
  const config = getAppConfig();
  const store = options.store || new PgStatusPulseStore();
  const scheduler = new MonitorScheduler(store);
  const requireAuth = options.authMiddleware || requireFirebaseAuth;
  const urlValidationOpts = { allowLoopbackInTest: Boolean(options.allowLoopbackInTest) };

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));

  // Secure CORS policy for /api/* routes (never wildcard on authenticated endpoints)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
    const isSameHost =
      origin &&
      hostHeader &&
      (origin === `https://${hostHeader}` || origin === `http://${hostHeader}`);

    if (origin && (config.allowedOrigins.includes(origin) || isSameHost)) {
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
    res.json({
      ok: true,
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
      await validateMonitorUrl(url, urlValidationOpts);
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
        await validateMonitorUrl(input.url, urlValidationOpts);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Target URL failed security validation.';
        const code = err instanceof SsrfValidationError ? err.code : 'INVALID_URL';
        res.status(400).json({ error: message, code });
        return;
      }

      const monitor = await store.createMonitor(req.user!.uid, input);
      res.status(201).json({ monitor });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create monitor.' });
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
        await validateMonitorUrl(input.url, urlValidationOpts);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Target URL failed security validation.';
        const code = err instanceof SsrfValidationError ? err.code : 'INVALID_URL';
        res.status(400).json({ error: message, code });
        return;
      }

      const monitor = await store.updateMonitor(req.user!.uid, existing.id, input);
      res.json({ monitor });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update monitor.' });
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
        urlValidationOpts,
      );

      const recorded = await store.recordMonitorCheckTransaction(monitor.id, req.user!.uid, result);
      if (!recorded) {
        res.status(404).json({ error: 'Monitor not found.' });
        return;
      }

      if (recorded.openedIncident) {
        await dispatchAlertsForTransition(
          {
            ownerId: req.user!.uid,
            incidentId: recorded.incidentId,
            eventType: 'down',
            monitorName: monitor.name,
            monitorUrl: monitor.url,
            reason: result.errorMessage || result.errorCategory,
            durationSeconds: null,
          },
          store,
          urlValidationOpts,
        ).catch(() => undefined);
      } else if (recorded.resolvedIncident) {
        await dispatchAlertsForTransition(
          {
            ownerId: req.user!.uid,
            incidentId: recorded.incidentId,
            eventType: 'recovery',
            monitorName: monitor.name,
            monitorUrl: monitor.url,
            reason: `Recovered with HTTP ${result.statusCode ?? 'OK'} in ${result.responseTimeMs} ms.`,
            durationSeconds: recorded.durationSeconds,
          },
          store,
          urlValidationOpts,
        ).catch(() => undefined);
      }

      res.json(recorded);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to run check.' });
    }
  });

  // Run checks immediately for all active monitors belonging to the signed-in user
  app.post('/api/monitors/run-due', requireAuth, requireDatabase, checkLimiter, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const liveConfig = getAppConfig();
      const monitors = (await store.listMonitors(req.user!.uid)).filter((m) => m.status !== 'paused');

      const settled = await runBoundedBatch(monitors, liveConfig.monitorConcurrency, async (mon) => {
        const result = await executeHttpCheck(
          {
            url: mon.url,
            method: mon.method,
            expectedStatusCodes: mon.expectedStatusCodes,
            customHeaders: mon.customHeaders,
          },
          urlValidationOpts,
        );
        const recorded = await store.recordMonitorCheckTransaction(mon.id, req.user!.uid, result);
        if (recorded?.openedIncident) {
          await dispatchAlertsForTransition(
            {
              ownerId: req.user!.uid,
              incidentId: recorded.incidentId,
              eventType: 'down',
              monitorName: mon.name,
              monitorUrl: mon.url,
              reason: result.errorMessage || result.errorCategory,
              durationSeconds: null,
            },
            store,
            urlValidationOpts,
          ).catch(() => undefined);
        } else if (recorded?.resolvedIncident) {
          await dispatchAlertsForTransition(
            {
              ownerId: req.user!.uid,
              incidentId: recorded.incidentId,
              eventType: 'recovery',
              monitorName: mon.name,
              monitorUrl: mon.url,
              reason: `Recovered with HTTP ${result.statusCode ?? 'OK'} in ${result.responseTimeMs} ms.`,
              durationSeconds: recorded.durationSeconds,
            },
            store,
            urlValidationOpts,
          ).catch(() => undefined);
        }
        return recorded;
      });

      const refreshed = await store.listMonitors(req.user!.uid);
      res.json({
        checkedCount: settled.filter((r) => r.status === 'fulfilled').length,
        monitors: refreshed,
      });
    } catch (err) {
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
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list monitor checks.' });
    }
  });

  // --- Incidents & Timeline Events ---
  app.get('/api/incidents', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const incidents = await store.listIncidents(req.user!.uid);
      res.json({ incidents });
    } catch (err) {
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
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to add incident update.' });
    }
  });

  app.post('/api/incidents/:id/resolve', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const incident = await store.resolveIncident(req.user!.uid, String(req.params.id));
      if (!incident) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
      }
      res.json({ incident });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to resolve incident.' });
    }
  });

  // --- Alert Channels & Notification Deliveries ---
  app.get('/api/alert-channels', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const channels = await store.listAlertChannels(req.user!.uid);
      res.json({ channels });
    } catch (err) {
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
          await validateMonitorUrl(cleanTarget, urlValidationOpts);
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

      const origin = (req.body as { originUrl?: string } | undefined)?.originUrl || 'https://statuspulse.app';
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
        urlValidationOpts,
      );
      res.json({ delivery });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to test alert channel.' });
    }
  });

  app.get('/api/notifications/deliveries', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const deliveries = await store.listNotificationDeliveries(req.user!.uid);
      res.json({ deliveries });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list deliveries.' });
    }
  });

  // --- Status Pages (Authenticated Management) ---
  app.get('/api/status-pages', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const pages = await store.listStatusPages(req.user!.uid);
      res.json({ pages });
    } catch (err) {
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
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load public status page.' });
    }
  });

  app.post('/api/public/status/:slug/subscribers', requireDatabase, publicSubscribeLimiter, async (req: Request, res: Response) => {
    try {
      const { email } = req.body as { email?: unknown };
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        res.status(400).json({ error: 'Please provide a valid email address.' });
        return;
      }
      const result = await store.subscribeToStatusPage(String(req.params.slug), email);
      res.status(201).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Subscription failed.';
      res.status(message.includes('not found') ? 404 : 500).json({ error: message });
    }
  });

  // --- Audit Logs & Retention ---
  app.get('/api/audit-logs', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const auditLogs = await store.listAuditLogs(req.user!.uid);
      res.json({ auditLogs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load audit logs.' });
    }
  });

  app.post('/api/retention/cleanup', requireAuth, requireDatabase, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const liveConfig = getAppConfig();
      const removed = await store.cleanupOldChecks(req.user!.uid, liveConfig.retentionDays);
      res.json({ removed, retentionDays: liveConfig.retentionDays });
    } catch (err) {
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
      });
      res.json({ ok: true, summary });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Scheduler run failed.' });
    }
  });

  app.get('/api/scheduler/runs', requireAuth, requireDatabase, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const runs = await store.listSchedulerRuns(25);
      res.json({ runs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list scheduler runs.' });
    }
  });

  return app;
}
