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

test('production health check reports unavailable when PostgreSQL is missing or disconnected', async () => {
  const previousNodeEnv = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = 'production';

  try {
    for (const dbStatus of [
      { configured: false, connected: false, error: 'DATABASE_URL is not configured.' },
      { configured: true, connected: false, error: 'Database connection check failed.' },
    ]) {
      const store = new MemoryStatusPulseStore();
      store.checkHealth = async () => dbStatus;
      const server = createApiApp({ store }).listen(0, '127.0.0.1');

      try {
        const port = await listenAsync(server);
        const response = await fetch(`http://127.0.0.1:${port}/api/health`);
        const body = (await response.json()) as { ok: boolean; database: { configured: boolean; connected: boolean } };

        assert.equal(response.status, 503);
        assert.equal(body.ok, false);
        assert.equal(body.database.configured, dbStatus.configured);
        assert.equal(body.database.connected, false);
      } finally {
        await closeServer(server);
      }
    }
  } finally {
    if (previousNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = previousNodeEnv;
  }
});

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
  const previousWebhookSecret = process.env['WEBHOOK_SIGNING_SECRET'];
  process.env['WEBHOOK_SIGNING_SECRET'] = 'api-test-hmac-secret';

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
    if (previousWebhookSecret === undefined) delete process.env['WEBHOOK_SIGNING_SECRET'];
    else process.env['WEBHOOK_SIGNING_SECRET'] = previousWebhookSecret;
  }
});

test('Public subscriber lifecycle, confirmation expiry, outage/recovery emails, deduplication, and unsubscribe', async () => {
  let healthy = true;
  const sentEmails: Array<{ to: string; subject: string; html: string; text: string }> = [];

  const targetServer = http.createServer((_req, res) => {
    res.writeHead(healthy ? 200 : 503);
    res.end(healthy ? 'ok' : 'down');
  });
  await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
  const targetPort = await listenAsync(targetServer);
  const targetUrl = `http://127.0.0.1:${targetPort}/secret-health-path`;

  const prevKey = process.env['RESEND_API_KEY'];
  const prevFrom = process.env['EMAIL_FROM'];
  process.env['RESEND_API_KEY'] = 're_test_subscriber_key';
  process.env['EMAIL_FROM'] = 'StatusPulse <alerts@statuspulse.test>';

  const store = new MemoryStatusPulseStore();
  const mockEmailFetch: typeof fetch = async (_input, init) => {
    const parsed = JSON.parse(String(init?.body || '{}')) as {
      to: string[];
      subject: string;
      html: string;
      text: string;
    };
    sentEmails.push({
      to: parsed.to[0],
      subject: parsed.subject,
      html: parsed.html,
      text: parsed.text,
    });
    return new Response(JSON.stringify({ id: `em_${sentEmails.length}` }), { status: 200 });
  };

  const app = createApiApp({
    store,
    authMiddleware: (req, _res, next) => {
      const uid = String(req.headers['x-test-uid'] || 'owner_one');
      req.user = { uid, email: `${uid}@statuspulse.test`, name: uid, email_verified: true } as never;
      next();
    },
    allowLoopbackInTest: true,
    schedulerSecretOverride: 'sub-cron-secret',
    publicBaseUrl: 'https://status.example.test',
    emailOptions: { fetchImpl: mockEmailFetch },
  });

  const server = app.listen(0, '127.0.0.1');
  const apiPort = await listenAsync(server);
  const baseUrl = `http://127.0.0.1:${apiPort}`;

  try {
    // Provision monitor + published status page
    const monRes = await fetch(`${baseUrl}/api/monitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'owner_one' },
      body: JSON.stringify({
        name: 'Checkout Service',
        url: targetUrl,
        type: 'api',
        method: 'GET',
        expectedStatusCodes: [200],
        failureThreshold: 1,
        recoveryThreshold: 1,
      }),
    });
    assert.equal(monRes.status, 201);
    const { monitor } = (await monRes.json()) as { monitor: { id: string } };

    const spRes = await fetch(`${baseUrl}/api/status-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'owner_one' },
      body: JSON.stringify({
        slug: 'my-cloud',
        title: 'My Cloud',
        description: 'Public health',
        monitorIds: [monitor.id],
        isPublished: true,
      }),
    });
    assert.equal(spRes.status, 201);
    const { page } = (await spRes.json()) as { page: { id: string } };

    // Public snapshot never leaks ownerId, subscriber emails, or monitor URL
    const snapRes = await fetch(`${baseUrl}/api/public/status/my-cloud`);
    assert.equal(snapRes.status, 200);
    const snapBody = await snapRes.text();
    assert.equal(snapBody.includes('ownerId'), false);
    assert.equal(snapBody.includes('owner_one'), false);
    assert.equal(snapBody.includes('secret-health-path'), false);

    // Sign up Alice & Bob (both start pending confirmation)
    const aliceSub = await fetch(`${baseUrl}/api/public/status/my-cloud/subscribers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'Alice@Example.com' }),
    });
    assert.equal(aliceSub.status, 201);
    const aliceSubJson = (await aliceSub.json()) as {
      pendingConfirmation: boolean;
      emailSent: boolean;
      deliveryStatus: string;
    };
    assert.equal(aliceSubJson.pendingConfirmation, true);
    assert.equal(aliceSubJson.emailSent, true);
    assert.equal(aliceSubJson.deliveryStatus, 'sent');

    const bobSub = await fetch(`${baseUrl}/api/public/status/my-cloud/subscribers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bob@example.com' }),
    });
    assert.equal(bobSub.status, 201);
    assert.equal(sentEmails.length, 2);

    // Verify stored token hashes (never raw tokens)
    const aliceEmailBody = sentEmails[0].text;
    const confirmMatch = aliceEmailBody.match(/confirm=([a-f0-9]+)/i);
    assert.ok(confirmMatch && confirmMatch[1], 'Confirmation token missing from email');
    const aliceRawConfirm = confirmMatch[1];
    const aliceStored = Array.from(store.subscribers.values()).find((s) => s.email === 'alice@example.com');
    assert.ok(aliceStored);
    assert.equal(aliceStored.status, 'pending');
    assert.notEqual(aliceStored.confirmTokenHash, aliceRawConfirm);
    assert.equal(
      aliceStored.confirmTokenHash,
      crypto.createHash('sha256').update(aliceRawConfirm).digest('hex'),
    );

    // Outage BEFORE confirmation must send ZERO incident notifications to pending subscribers
    healthy = false;
    await fetch(`${baseUrl}/api/monitors/${monitor.id}/check`, {
      method: 'POST',
      headers: { 'x-test-uid': 'owner_one' },
    });
    healthy = true;
    await fetch(`${baseUrl}/api/monitors/${monitor.id}/check`, {
      method: 'POST',
      headers: { 'x-test-uid': 'owner_one' },
    });
    assert.equal(sentEmails.length, 2, 'Pending subscribers must not receive outage or recovery emails');

    // Invalid confirmation token rejected
    const badConfirm = await fetch(`${baseUrl}/api/public/subscribers/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'invalid token with spaces!' }),
    });
    assert.equal(badConfirm.status, 400);

    // Expired confirmation token for Bob returns 410
    const bobStored = Array.from(store.subscribers.values()).find((s) => s.email === 'bob@example.com');
    assert.ok(bobStored);
    const bobRawConfirm = sentEmails[1].text.match(/confirm=([a-f0-9]+)/i)?.[1] || '';
    bobStored.confirmTokenExpiresAt = new Date(Date.now() - 60_000).toISOString();
    const expiredConfirm = await fetch(`${baseUrl}/api/public/subscribers/confirm?token=${bobRawConfirm}`);
    assert.equal(expiredConfirm.status, 410);

    // Confirm Alice with valid token -> becomes active
    const aliceConfirm = await fetch(`${baseUrl}/api/public/subscribers/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: aliceRawConfirm }),
    });
    assert.equal(aliceConfirm.status, 200);
    const aliceConfirmJson = (await aliceConfirm.json()) as { confirmed: boolean; statusPageSlug: string };
    assert.equal(aliceConfirmJson.confirmed, true);
    assert.equal(aliceConfirmJson.statusPageSlug, 'my-cloud');
    const aliceAfterConfirm = store.subscribers.get(aliceStored.id);
    assert.equal(aliceAfterConfirm?.status, 'active');
    assert.equal(aliceAfterConfirm?.confirmTokenHash, null);

    // Duplicate signup while active returns 200 without duplicating or sending email
    const dupRes = await fetch(`${baseUrl}/api/public/status/my-cloud/subscribers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    assert.equal(dupRes.status, 200);
    const dupJson = (await dupRes.json()) as { alreadySubscribed: boolean; emailSent: boolean };
    assert.equal(dupJson.alreadySubscribed, true);
    assert.equal(dupJson.emailSent, false);
    assert.equal(sentEmails.length, 2);

    // Trigger real outage -> Alice receives 1 outage email (without monitor URL), Bob (unconfirmed) receives 0
    healthy = false;
    await fetch(`${baseUrl}/api/monitors/${monitor.id}/check`, {
      method: 'POST',
      headers: { 'x-test-uid': 'owner_one' },
    });
    assert.equal(sentEmails.length, 3);
    const outageEmail = sentEmails[2];
    assert.equal(outageEmail.to, 'alice@example.com');
    assert.match(outageEmail.subject, /Service Disruption/i);
    assert.equal(outageEmail.html.includes('secret-health-path'), false);
    assert.equal(outageEmail.text.includes('secret-health-path'), false);

    // Owner alert-channel deliveries stayed empty (separate preference pipeline)
    const ownerDeliv = await fetch(`${baseUrl}/api/notifications/deliveries`, {
      headers: { 'x-test-uid': 'owner_one' },
    });
    const ownerDelivJson = (await ownerDeliv.json()) as { deliveries: unknown[] };
    assert.equal(ownerDelivJson.deliveries.length, 0);

    // Trigger recovery -> Alice receives 1 recovery email
    healthy = true;
    await fetch(`${baseUrl}/api/monitors/${monitor.id}/check`, {
      method: 'POST',
      headers: { 'x-test-uid': 'owner_one' },
    });
    assert.equal(sentEmails.length, 4);
    assert.equal(sentEmails[3].to, 'alice@example.com');
    assert.match(sentEmails[3].subject, /Service Recovered/i);

    // Deduplication: re-recording same sent incident event returns existing delivery without duplicating
    const latestIncident = Array.from(store.incidents.values()).at(-1)!;
    const targetsDuringDupCheck = await store.listPublishedSubscriberTargetsForMonitor(
      monitor.id,
      latestIncident.id,
      'down',
    );
    assert.equal(targetsDuringDupCheck.length, 0);

    // Unpublished page blocks signup, public GET, AND incident emails
    await fetch(`${baseUrl}/api/status-pages/${page.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'owner_one' },
      body: JSON.stringify({
        slug: 'my-cloud',
        title: 'My Cloud',
        description: 'Hidden',
        monitorIds: [monitor.id],
        isPublished: false,
      }),
    });
    const hiddenPub = await fetch(`${baseUrl}/api/public/status/my-cloud`);
    assert.equal(hiddenPub.status, 404);
    const hiddenSub = await fetch(`${baseUrl}/api/public/status/my-cloud/subscribers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'newuser@example.com' }),
    });
    assert.equal(hiddenSub.status, 404);

    healthy = false;
    await fetch(`${baseUrl}/api/monitors/${monitor.id}/check`, {
      method: 'POST',
      headers: { 'x-test-uid': 'owner_one' },
    });
    assert.equal(sentEmails.length, 4, 'Unpublished status pages must not send subscriber alerts');

    // Re-publish and unsubscribe Alice using the unsubscribe token from her outage email
    await fetch(`${baseUrl}/api/status-pages/${page.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'owner_one' },
      body: JSON.stringify({
        slug: 'my-cloud',
        title: 'My Cloud',
        description: 'Restored',
        monitorIds: [monitor.id],
        isPublished: true,
      }),
    });

    const unsubToken = outageEmail.text.match(/unsubscribe=([a-f0-9]+)/i)?.[1] || '';
    assert.ok(unsubToken);
    const unsubRes = await fetch(`${baseUrl}/api/public/subscribers/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: unsubToken }),
    });
    assert.equal(unsubRes.status, 200);
    const unsubJson = (await unsubRes.json()) as { unsubscribed: boolean };
    assert.equal(unsubJson.unsubscribed, true);
    assert.equal(store.subscribers.get(aliceStored.id)?.status, 'unsubscribed');

    // Recovery after unsubscribe sends 0 emails
    healthy = true;
    await fetch(`${baseUrl}/api/monitors/${monitor.id}/check`, {
      method: 'POST',
      headers: { 'x-test-uid': 'owner_one' },
    });
    assert.equal(sentEmails.length, 4);
  } finally {
    if (prevKey === undefined) delete process.env['RESEND_API_KEY'];
    else process.env['RESEND_API_KEY'] = prevKey;
    if (prevFrom === undefined) delete process.env['EMAIL_FROM'];
    else process.env['EMAIL_FROM'] = prevFrom;
    await Promise.all([closeServer(server), closeServer(targetServer)]);
  }
});

test('Subscriber email failure honesty, rate limiting, CORS hardening, JSON 404, and cross-user isolation', async () => {
  const prevKey = process.env['RESEND_API_KEY'];
  const prevFrom = process.env['EMAIL_FROM'];
  process.env['RESEND_API_KEY'] = 're_test_key';
  process.env['EMAIL_FROM'] = 'StatusPulse <alerts@statuspulse.test>';

  const store = new MemoryStatusPulseStore();
  let simulateResendDown = false;
  const app = createApiApp({
    store,
    authMiddleware: (req, _res, next) => {
      const uid = String(req.headers['x-test-uid'] || 'user_one');
      req.user = { uid, email: `${uid}@statuspulse.test`, name: uid, email_verified: true } as never;
      next();
    },
    allowLoopbackInTest: true,
    emailOptions: {
      fetchImpl: async () => {
        if (simulateResendDown) {
          return new Response('Bad Gateway from Resend', { status: 502 });
        }
        return new Response(JSON.stringify({ id: 'ok' }), { status: 200 });
      },
    },
  });
  const server = app.listen(0, '127.0.0.1');
  const port = await listenAsync(server);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Unknown /api/* returns JSON 404 instead of HTML
    const notFound = await fetch(`${baseUrl}/api/non-existent-endpoint`);
    assert.equal(notFound.status, 404);
    assert.match(notFound.headers.get('content-type') || '', /application\/json/);

    // CORS rejects spoofed X-Forwarded-Host header
    const spoofCors = await fetch(`${baseUrl}/api/health`, {
      headers: {
        Origin: 'https://attacker.evil',
        'X-Forwarded-Host': 'attacker.evil',
      },
    });
    assert.equal(spoofCors.status, 200);
    assert.equal(spoofCors.headers.get('access-control-allow-origin'), null);

    // Cross-user isolation on alert channels & status pages
    const chRes = await fetch(`${baseUrl}/api/alert-channels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'user_one' },
      body: JSON.stringify({ name: 'Team', type: 'email', target: 'ops@example.com' }),
    });
    const { channel } = (await chRes.json()) as { channel: { id: string } };
    const crossTestChannel = await fetch(`${baseUrl}/api/alert-channels/${channel.id}/test`, {
      method: 'POST',
      headers: { 'x-test-uid': 'user_two' },
    });
    assert.equal(crossTestChannel.status, 404);

    const spRes = await fetch(`${baseUrl}/api/status-pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-uid': 'user_one' },
      body: JSON.stringify({ slug: 'isolated-page', title: 'Isolated', description: '', monitorIds: [], isPublished: true }),
    });
    const { page } = (await spRes.json()) as { page: { id: string } };
    const crossDeletePage = await fetch(`${baseUrl}/api/status-pages/${page.id}`, {
      method: 'DELETE',
      headers: { 'x-test-uid': 'user_two' },
    });
    assert.equal(crossDeletePage.status, 404);

    // Resend 502 error returns 502 to signup caller and logs status='failed' (never 'sent')
    simulateResendDown = true;
    const failedSub = await fetch(`${baseUrl}/api/public/status/isolated-page/subscribers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'failcheck@example.com' }),
    });
    assert.equal(failedSub.status, 502);
    const failedBody = (await failedSub.json()) as { emailSent: boolean; deliveryStatus: string };
    assert.equal(failedBody.emailSent, false);
    assert.equal(failedBody.deliveryStatus, 'failed');
    const logged = await store.listSubscriberNotificationDeliveries(page.id);
    assert.equal(logged[0]?.status, 'failed');

    // Public subscribe endpoint enforces rate limiting (15/min -> 16th returns 429 + Retry-After)
    simulateResendDown = false;
    let rateLimitedResponse: Response | null = null;
    for (let i = 0; i < 20; i++) {
      const resp = await fetch(`${baseUrl}/api/public/status/isolated-page/subscribers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `burst${i}@example.com` }),
      });
      if (resp.status === 429) {
        rateLimitedResponse = resp;
        break;
      }
    }
    assert.ok(rateLimitedResponse, 'Expected public subscribe rate limiter to return 429');
    assert.ok(rateLimitedResponse.headers.get('retry-after'));
  } finally {
    if (prevKey === undefined) delete process.env['RESEND_API_KEY'];
    else process.env['RESEND_API_KEY'] = prevKey;
    if (prevFrom === undefined) delete process.env['EMAIL_FROM'];
    else process.env['EMAIL_FROM'] = prevFrom;
    await closeServer(server);
  }
});



test('API request hardening: security headers, JSON parser errors, object bodies, and bounded monitor settings', async () => {
  const store = new MemoryStatusPulseStore();
  const app = createApiApp({
    store,
    authMiddleware: (req, _res, next) => {
      req.user = {
        uid: 'hardening_user',
        email: 'hardening@example.test',
        name: 'Hardening User',
        email_verified: true,
      } as never;
      next();
    },
    allowLoopbackInTest: true,
  });
  const server = app.listen(0, '127.0.0.1');
  const port = await listenAsync(server);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(health.headers.get('x-dns-prefetch-control'), 'off');
    assert.equal(health.headers.get('x-powered-by'), null);

    const malformed = await fetch(`${baseUrl}/api/scheduler/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"forceAll":',
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.headers.get('content-type') || '', /application\/json/);
    assert.deepEqual(await malformed.json(), { error: 'Malformed JSON request body.' });

    const oversized = await fetch(`${baseUrl}/api/scheduler/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: 'x'.repeat(110 * 1024) }),
    });
    assert.equal(oversized.status, 413);
    assert.deepEqual(await oversized.json(), { error: 'Request body exceeds the 100 KB limit.' });

    const arrayBody = await fetch(`${baseUrl}/api/monitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([]),
    });
    assert.equal(arrayBody.status, 400);
    assert.deepEqual(await arrayBody.json(), { error: 'Request body must be a JSON object.' });

    const invalidNumber = await fetch(`${baseUrl}/api/monitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Invalid interval',
        url: 'http://127.0.0.1/health',
        intervalSeconds: 'not-a-number',
      }),
    });
    assert.equal(invalidNumber.status, 400);
    assert.match((await invalidNumber.json() as { error: string }).error, /intervalSeconds/);

    const bounded = await fetch(`${baseUrl}/api/monitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bounded interval',
        url: 'http://127.0.0.1/health',
        intervalSeconds: 999999,
        failureThreshold: 100,
        recoveryThreshold: 0,
      }),
    });
    assert.equal(bounded.status, 201);
    const boundedBody = await bounded.json() as {
      monitor: { intervalSeconds: number; failureThreshold: number; recoveryThreshold: number };
    };
    assert.equal(boundedBody.monitor.intervalSeconds, 86400);
    assert.equal(boundedBody.monitor.failureThreshold, 10);
    assert.equal(boundedBody.monitor.recoveryThreshold, 1);
  } finally {
    await closeServer(server);
  }
});
