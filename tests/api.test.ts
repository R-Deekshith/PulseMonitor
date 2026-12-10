import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from '../server/app.ts';
import { MemoryStatusPulseStore } from '../server/db/memoryStore.ts';

async function listenAsync(server: http.Server): Promise<number> {
  if (!server.listening) {
    await new Promise<void>((resolve) => server.once('listening', resolve));
  }
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected TCP address info');
  }
  return addr.port;
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

test('End-to-end API, multi-tenant isolation, persistent scheduler, incident lifecycle, webhooks, and public status pages', async () => {
  let targetHealthy = true;
  const receivedWebhooks: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];

  const targetServer = http.createServer((_req, res) => {
    if (targetHealthy) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    } else {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Bad Gateway');
    }
  });

  const webhookServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      receivedWebhooks.push({ headers: req.headers, body: raw });
      res.writeHead(200);
      res.end('ok');
    });
  });

  targetServer.listen(0, '127.0.0.1');
  webhookServer.listen(0, '127.0.0.1');

  const sharedStore = new MemoryStatusPulseStore();
  const schedulerSecret = 'test-cron-secret-value-12345';

  // Strict unauthenticated app (uses default requireFirebaseAuth)
  const strictApp = createApiApp({ store: sharedStore });
  const strictServer = strictApp.listen(0, '127.0.0.1');

  // Switchable user header in test auth middleware to verify strict multi-tenant isolation
  const testApp = createApiApp({
    store: sharedStore,
    authMiddleware: (req, _res, next) => {
      const testUid = String(req.headers['x-test-uid'] || 'user_alpha');
      req.user = {
        uid: testUid,
        email: `${testUid}@statuspulse.test`,
        name: `Test ${testUid}`,
        email_verified: true,
      } as never;
      next();
    },
    allowLoopbackInTest: true,
    schedulerSecretOverride: schedulerSecret,
  });
  const apiServer = testApp.listen(0, '127.0.0.1');

  // SSRF-strict app (does NOT allow loopback)
  const ssrfApp = createApiApp({
    store: sharedStore,
    authMiddleware: (req, _res, next) => {
      req.user = { uid: 'user_alpha', email: 'user_alpha@statuspulse.test', email_verified: true } as never;
      next();
    },
  });
  const ssrfServer = ssrfApp.listen(0, '127.0.0.1');

  try {
    const [targetPort, webhookPort, strictPort, apiPort, ssrfPort] = await Promise.all([
      listenAsync(targetServer),
      listenAsync(webhookServer),
      listenAsync(strictServer),
      listenAsync(apiServer),
      listenAsync(ssrfServer),
    ]);

    const targetUrl = `http://127.0.0.1:${targetPort}/health`;
    const webhookUrl = `http://127.0.0.1:${webhookPort}/hook`;
    const baseUrl = `http://127.0.0.1:${apiPort}`;

    // 1. Health endpoint works without auth
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      database: { configured: boolean; connected: boolean };
      limits: { freePlanMaxMonitors: number };
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.database.connected, true);
    assert.ok(healthJson.limits.freePlanMaxMonitors >= 1);

    // 2. Unauthenticated requests are rejected with 401
    const unauthRes = await fetch(`http://127.0.0.1:${strictPort}/api/monitors`);
    assert.equal(unauthRes.status, 401);

    // 3. SSRF validation blocks metadata IP on both validate-url and monitor creation
    const ssrfResp = await fetch(`http://127.0.0.1:${ssrfPort}/api/monitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Metadata Trap',
        url: 'http://169.254.169.254/latest/meta-data/',
        type: 'api',
        method: 'GET',
        expectedStatusCodes: [200],
      }),
    });
    assert.equal(ssrfResp.status, 400);
    const ssrfJson = (await ssrfResp.json()) as { code: string };
    assert.equal(ssrfJson.code, 'SSRF_BLOCKED');

    // 4. User A profile auto-provisioning & monitor creation
    const meRes = await fetch(`${baseUrl}/api/me`, { headers: { 'x-test-uid': 'user_alpha' } });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { profile: { uid: string; monitorLimit: number } };
    assert.equal(meJson.profile.uid, 'user_alpha');

    const createMonRes = await fetch(`${baseUrl}/api/monitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'user_alpha' },
      body: JSON.stringify({
        name: 'Alpha API',
        url: targetUrl,
        type: 'api',
        method: 'GET',
        expectedStatusCodes: [200],
        failureThreshold: 2,
        recoveryThreshold: 1,
      }),
    });
    assert.equal(createMonRes.status, 201);
    const { monitor: alphaMonitor } = (await createMonRes.json()) as { monitor: { id: string; ownerId: string } };
    assert.equal(alphaMonitor.ownerId, 'user_alpha');

    // 5. Ownership isolation: User B cannot read, pause, check, or delete User A's monitor
    const forbiddenGet = await fetch(`${baseUrl}/api/monitors/${alphaMonitor.id}`, {
      headers: { 'x-test-uid': 'user_beta' },
    });
    assert.equal(forbiddenGet.status, 404);

    const forbiddenDelete = await fetch(`${baseUrl}/api/monitors/${alphaMonitor.id}`, {
      method: 'DELETE',
      headers: { 'x-test-uid': 'user_beta' },
    });
    assert.equal(forbiddenDelete.status, 404);

    // 6. Create webhook alert channel for User A
    const chRes = await fetch(`${baseUrl}/api/alert-channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'user_alpha' },
      body: JSON.stringify({
        name: 'Ops Webhook',
        type: 'webhook',
        target: webhookUrl,
        notifyDown: true,
        notifyRecovery: true,
      }),
    });
    assert.equal(chRes.status, 201);

    // 7. Create public status page for User A & verify User B cannot steal the slug
    const spRes = await fetch(`${baseUrl}/api/status-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'user_alpha' },
      body: JSON.stringify({
        slug: 'alpha-cloud',
        title: 'Alpha Cloud Status',
        description: 'Live service health',
        monitorIds: [alphaMonitor.id],
        isPublished: true,
      }),
    });
    assert.equal(spRes.status, 201);

    const hijackSlugRes = await fetch(`${baseUrl}/api/status-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'user_beta' },
      body: JSON.stringify({
        slug: 'alpha-cloud',
        title: 'Hijack',
        description: '',
        monitorIds: [],
        isPublished: true,
      }),
    });
    assert.equal(hijackSlugRes.status, 400);

    // 8. Simulate backend restart (new Express app instance sharing only the database store, NO browser open)
    const restartedApp = createApiApp({
      store: sharedStore,
      allowLoopbackInTest: true,
      schedulerSecretOverride: schedulerSecret,
    });
    const restartedServer = restartedApp.listen(0, '127.0.0.1');
    const restartedPort = await listenAsync(restartedServer);
    const restartedUrl = `http://127.0.0.1:${restartedPort}`;

    try {
      // Scheduler rejects invalid secret
      const badCronRes = await fetch(`${restartedUrl}/api/scheduler/run`, {
        method: 'POST',
        headers: { 'X-Scheduler-Secret': 'wrong-secret' },
      });
      assert.equal(badCronRes.status, 401);

      // Scheduler loads due monitors directly from database & persists check
      const cronRes1 = await fetch(`${restartedUrl}/api/scheduler/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Scheduler-Secret': schedulerSecret },
      });
      assert.equal(cronRes1.status, 200);
      const cronJson1 = (await cronRes1.json()) as {
        summary: { dueCount: number; checkedCount: number; successCount: number; skippedOverlap: boolean };
      };
      assert.equal(cronJson1.summary.skippedOverlap, false);
      assert.equal(cronJson1.summary.dueCount, 1);
      assert.equal(cronJson1.summary.checkedCount, 1);
      assert.equal(cronJson1.summary.successCount, 1);

      // Immediate duplicate scheduler run is skipped
      const cronRes2 = await fetch(`${restartedUrl}/api/scheduler/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Scheduler-Secret': schedulerSecret },
      });
      assert.equal(cronRes2.status, 200);
      const cronJson2 = (await cronRes2.json()) as { summary: { skippedOverlap: boolean } };
      assert.equal(cronJson2.summary.skippedOverlap, true);

      // Verify check persisted in DB and monitor transitioned to operational
      const checksRes = await fetch(`${baseUrl}/api/monitors/${alphaMonitor.id}/checks`, {
        headers: { 'x-test-uid': 'user_alpha' },
      });
      assert.equal(checksRes.status, 200);
      const checksJson = (await checksRes.json()) as { checks: Array<{ success: boolean }>; total: number };
      assert.equal(checksJson.total, 1);
      assert.equal(checksJson.checks[0].success, true);

      // 9. Outage -> 2 consecutive failures -> incident opens + webhook dispatched automatically
      targetHealthy = false;
      const fail1 = await fetch(`${restartedUrl}/api/scheduler/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Scheduler-Secret': schedulerSecret },
        body: JSON.stringify({ forceAll: true }),
      });
      assert.equal(fail1.status, 200);

      type IncidentListResponse = {
        incidents: Array<{ id: string; status: string; durationSeconds: number | null; events: unknown[] }>;
      };

      let incListRes = await fetch(`${baseUrl}/api/incidents`, { headers: { 'x-test-uid': 'user_alpha' } });
      let incListJson = (await incListRes.json()) as IncidentListResponse;
      assert.equal(incListJson.incidents.length, 0); // 1 failure -> degraded only

      const fail2 = await fetch(`${restartedUrl}/api/scheduler/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Scheduler-Secret': schedulerSecret },
        body: JSON.stringify({ forceAll: true }),
      });
      assert.equal(fail2.status, 200);

      incListRes = await fetch(`${baseUrl}/api/incidents`, { headers: { 'x-test-uid': 'user_alpha' } });
      incListJson = (await incListRes.json()) as IncidentListResponse;
      assert.equal(incListJson.incidents.length, 1);
      assert.equal(incListJson.incidents[0].status, 'active');
      assert.equal(receivedWebhooks.length, 1);
      assert.equal(JSON.parse(receivedWebhooks[0].body).event, 'down');

      // Add operator timeline update
      const noteRes = await fetch(`${baseUrl}/api/incidents/${incListJson.incidents[0].id}/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-uid': 'user_alpha' },
        body: JSON.stringify({ message: 'Investigating upstream gateway 502.' }),
      });
      assert.equal(noteRes.status, 200);

      // 10. Recovery -> incident resolves automatically + recovery webhook dispatched
      targetHealthy = true;
      await fetch(`${restartedUrl}/api/scheduler/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Scheduler-Secret': schedulerSecret },
        body: JSON.stringify({ forceAll: true }),
      });

      incListRes = await fetch(`${baseUrl}/api/incidents`, { headers: { 'x-test-uid': 'user_alpha' } });
      incListJson = (await incListRes.json()) as IncidentListResponse;
      assert.equal(incListJson.incidents[0].status, 'resolved');
      assert.ok(incListJson.incidents[0].durationSeconds !== null);
      assert.equal(incListJson.incidents[0].events.length, 3); // opened + update + resolved
      assert.equal(receivedWebhooks.length, 2);
      assert.equal(JSON.parse(receivedWebhooks[1].body).event, 'recovery');

      // 11. Public status page exposes sanitized snapshot (no URLs/secrets) and supports email subscribe
      const pubRes = await fetch(`${baseUrl}/api/public/status/alpha-cloud`);
      assert.equal(pubRes.status, 200);
      const pubJson = (await pubRes.json()) as {
        snapshot: { overallStatus: string; monitors: Array<Record<string, unknown>>; recentIncidents: unknown[] };
      };
      assert.equal(pubJson.snapshot.overallStatus, 'operational');
      assert.equal(pubJson.snapshot.monitors.length, 1);
      assert.equal(pubJson.snapshot.monitors[0].url, undefined);
      assert.equal(pubJson.snapshot.recentIncidents.length, 1);

      const subRes = await fetch(`${baseUrl}/api/public/status/alpha-cloud/subscribers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'subscriber@example.com' }),
      });
      assert.equal(subRes.status, 201);

      // 12. Notification deliveries & audit logs recorded
      const delRes = await fetch(`${baseUrl}/api/notifications/deliveries`, {
        headers: { 'x-test-uid': 'user_alpha' },
      });
      const delJson = (await delRes.json()) as { deliveries: Array<{ status: string }> };
      assert.equal(delJson.deliveries.length, 2);
      assert.equal(delJson.deliveries[0].status, 'sent');

      const auditRes = await fetch(`${baseUrl}/api/audit-logs`, {
        headers: { 'x-test-uid': 'user_alpha' },
      });
      const auditJson = (await auditRes.json()) as { auditLogs: unknown[] };
      assert.ok(auditJson.auditLogs.length >= 3);

      // 13. Retention cleanup removes expired checks while keeping recent ones & counters
      sharedStore.checks.push({
        id: String(crypto.randomUUID()),
        ownerId: 'user_alpha',
        monitorId: alphaMonitor.id,
        checkedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
        success: true,
        statusCode: 200,
        responseTimeMs: 42,
        errorCategory: 'ok',
        errorMessage: null,
      });
      const cleanRes = await fetch(`${baseUrl}/api/retention/cleanup`, {
        method: 'POST',
        headers: { 'x-test-uid': 'user_alpha' },
      });
      assert.equal(cleanRes.status, 200);
      const cleanJson = (await cleanRes.json()) as { removed: number };
      assert.equal(cleanJson.removed, 1);
    } finally {
      await closeServer(restartedServer);
    }
  } finally {
    await Promise.all([
      closeServer(targetServer),
      closeServer(webhookServer),
      closeServer(strictServer),
      closeServer(apiServer),
      closeServer(ssrfServer),
    ]);
  }
});
