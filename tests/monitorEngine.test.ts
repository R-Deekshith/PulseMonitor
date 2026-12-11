import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  evaluateHealthTransition,
  executeHttpCheck,
  runBoundedBatch,
  sanitizeCustomHeaders,
} from '../server/monitorEngine.ts';
import { sendResendEmail, sendWebhookNotification } from '../server/notifications.ts';
import { isPrivateOrReservedIp, validateMonitorUrl } from '../server/ssrf.ts';

test('SSRF protection blocks private, loopback, link-local, metadata, IPv6 reserved, and unsafe schemes', async () => {
  // IPv4 private/reserved
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.4.10'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('100.64.0.1'), true);
  assert.equal(isPrivateOrReservedIp('0.0.0.0'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  // IPv6 loopback, unspecified, mapped, link-local, ULA, multicast, docs, 6to4, NAT64, zone IDs
  assert.equal(isPrivateOrReservedIp('::'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('0:0:0:0:0:0:0:1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:7f00:1'), true);
  assert.equal(isPrivateOrReservedIp('0:0:0:0:0:ffff:169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1%eth0'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);
  assert.equal(isPrivateOrReservedIp('fd12:3456:789a::1'), true);
  assert.equal(isPrivateOrReservedIp('ff02::1'), true);
  assert.equal(isPrivateOrReservedIp('100::1'), true);
  assert.equal(isPrivateOrReservedIp('2001:db8::1'), true);
  assert.equal(isPrivateOrReservedIp('2002:7f00:0001::1'), true);
  assert.equal(isPrivateOrReservedIp('64:ff9b::10.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);

  const blockedUrls = [
    'http://localhost:3000',
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/internal',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fe80::1]/',
    'ftp://example.com/file',
    'http://user:pass@example.com/',
    'https://example.com:22/',
  ];

  for (const url of blockedUrls) {
    await assert.rejects(() => validateMonitorUrl(url));
  }

  // Mixed DNS response where one record is public and another is private must be rejected
  await assert.rejects(() =>
    validateMonitorUrl('https://dual.example.test/hook', {
      lookupFn: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    }),
  );
});

test('sanitizeCustomHeaders strips sensitive authorization and hop-by-hop headers', () => {
  const cleaned = sanitizeCustomHeaders({
    Authorization: 'Bearer secret-token',
    Cookie: 'session=abc',
    Host: 'evil.com',
    'X-Custom-Check': 'statuspulse',
    Accept: 'application/json',
  });
  assert.equal(cleaned['Authorization'], undefined);
  assert.equal(cleaned['Cookie'], undefined);
  assert.equal(cleaned['Host'], undefined);
  assert.equal(cleaned['X-Custom-Check'], 'statuspulse');
  assert.equal(cleaned['Accept'], 'application/json');
});

test('executeHttpCheck performs real HTTP checks, detects HTTP errors, timeouts, and redirect loops', async () => {
  let mode: 'ok' | 'fail' | 'slow' | 'redirect_loop' = 'ok';

  const server = http.createServer((_req, res) => {
    if (mode === 'ok') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } else if (mode === 'fail') {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('Service Unavailable');
    } else if (mode === 'slow') {
      setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200);
          res.end('late');
        }
      }, 2500);
    } else if (mode === 'redirect_loop') {
      res.writeHead(302, { Location: `http://127.0.0.1:${(server.address() as { port: number }).port}/loop` });
      res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const targetUrl = `http://127.0.0.1:${port}/health`;

  try {
    mode = 'ok';
    const okRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200] },
      { allowLoopbackInTest: true },
    );
    assert.equal(okRes.success, true);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.errorCategory, 'ok');
    assert.ok(okRes.responseTimeMs >= 0);

    mode = 'fail';
    const failRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200] },
      { allowLoopbackInTest: true },
    );
    assert.equal(failRes.success, false);
    assert.equal(failRes.statusCode, 503);
    assert.equal(failRes.errorCategory, 'http_error');

    mode = 'slow';
    const timeoutRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200], timeoutMs: 1000 },
      { allowLoopbackInTest: true },
    );
    assert.equal(timeoutRes.success, false);
    assert.equal(timeoutRes.errorCategory, 'timeout');

    mode = 'redirect_loop';
    const loopRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200] },
      { allowLoopbackInTest: true },
    );
    assert.equal(loopRes.success, false);
    assert.equal(loopRes.errorCategory, 'redirect_limit');
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test('sendWebhookNotification refuses unsigned delivery when webhook signing is not configured', async () => {
  const previousSecret = process.env['WEBHOOK_SIGNING_SECRET'];
  delete process.env['WEBHOOK_SIGNING_SECRET'];

  try {
    const result = await sendWebhookNotification({
      url: 'https://hooks.example.test/status',
      eventType: 'test',
      payload: { monitorName: 'Config guard test' },
    });

    assert.equal(result.status, 'skipped');
    assert.equal(result.attempts, 0);
    assert.equal(result.errorMessage, 'WEBHOOK_SIGNING_SECRET is not configured on the server.');
  } finally {
    if (previousSecret === undefined) delete process.env['WEBHOOK_SIGNING_SECRET'];
    else process.env['WEBHOOK_SIGNING_SECRET'] = previousSecret;
  }
});

test('sendWebhookNotification pins DNS IPs, blocks DNS rebinding & unsafe redirects, enforces timeouts/size limits, and signs payloads', async () => {
  let receivedHost = '';
  let receivedSig = '';
  let receivedBody = '';
  let serverMode: 'ok' | 'redirect_metadata' | 'redirect_loop' | 'redirect_valid' | 'slow' | 'oversized' = 'ok';
  let localPort = 0;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      receivedHost = String(req.headers.host || '');
      receivedSig = String(req.headers['x-statuspulse-signature'] || '');
      receivedBody = raw;

      if (serverMode === 'ok') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      } else if (serverMode === 'redirect_metadata') {
        res.writeHead(307, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
      } else if (serverMode === 'redirect_loop') {
        res.writeHead(307, { Location: `http://127.0.0.1:${localPort}/loop` });
        res.end();
      } else if (serverMode === 'redirect_valid') {
        if (req.url === '/start') {
          res.writeHead(307, { Location: `http://127.0.0.1:${localPort}/final` });
          res.end();
        } else {
          res.writeHead(200);
          res.end('redirected-ok');
        }
      } else if (serverMode === 'slow') {
        setTimeout(() => {
          if (!res.destroyed) {
            res.writeHead(200);
            res.end('too-late');
          }
        }, 1200);
      } else if (serverMode === 'oversized') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('X'.repeat(5000));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  localPort = (server.address() as { port: number }).port;

  const prevWebhookSecret = process.env['WEBHOOK_SIGNING_SECRET'];
  process.env['WEBHOOK_SIGNING_SECRET'] = 'unit-test-hmac-secret';

  try {
    // 1. Direct private/metadata/IPv6 destinations blocked immediately
    for (const badUrl of [
      'http://127.0.0.1/hook',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/hook',
      'http://[::1]/hook',
      'http://[fe80::1]/hook',
    ]) {
      const blocked = await sendWebhookNotification({
        url: badUrl,
        eventType: 'down',
        payload: { monitorName: 'Test' },
      });
      assert.equal(blocked.status, 'failed');
      assert.equal(blocked.attempts, 1);
    }

    // 2. DNS rebinding simulation: hostname resolves to private IP (even if attacker tries to swap between check & connect)
    const rebindAttempt = await sendWebhookNotification(
      {
        url: `http://rebind.attacker.test:${localPort}/hook`,
        eventType: 'down',
        payload: { monitorName: 'Test' },
      },
      {
        lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
      },
    );
    assert.equal(rebindAttempt.status, 'failed');
    assert.match(rebindAttempt.errorMessage || '', /private|reserved|port/i);

    // 3. Pinned IP preserves Host header and sends valid HMAC-SHA256 signature
    serverMode = 'ok';
    const pinnedRes = await sendWebhookNotification(
      {
        url: `http://hooks.custom-domain.test:${localPort}/hook`,
        eventType: 'down',
        payload: { monitorName: 'Pinned API' },
      },
      {
        allowLoopbackInTest: true,
        lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
      },
    );
    assert.equal(pinnedRes.status, 'sent');
    assert.equal(receivedHost, `hooks.custom-domain.test:${localPort}`);
    const expectedSig =
      'sha256=' + crypto.createHmac('sha256', 'unit-test-hmac-secret').update(receivedBody).digest('hex');
    assert.equal(receivedSig, expectedSig);

    // 4. Redirect to metadata IP (169.254.169.254) is blocked before connecting
    serverMode = 'redirect_metadata';
    const redirectMetadata = await sendWebhookNotification(
      {
        url: `http://127.0.0.1:${localPort}/start`,
        eventType: 'down',
        payload: { monitorName: 'Metadata Redirect Trap' },
      },
      { allowLoopbackInTest: true, retryDelayMs: 0 },
    );
    assert.equal(redirectMetadata.status, 'failed');
    assert.equal(redirectMetadata.attempts, 1);
    assert.match(redirectMetadata.errorMessage || '', /blocked|private|reserved/i);

    // 5. Redirect loop limit enforced
    serverMode = 'redirect_loop';
    const redirectLoop = await sendWebhookNotification(
      {
        url: `http://127.0.0.1:${localPort}/start`,
        eventType: 'down',
        payload: { monitorName: 'Loop' },
      },
      { allowLoopbackInTest: true, maxRedirects: 2, retryDelayMs: 0 },
    );
    assert.equal(redirectLoop.status, 'failed');
    assert.equal(redirectLoop.attempts, 1);
    assert.match(redirectLoop.errorMessage || '', /Exceeded maximum/i);

    // 6. Valid 307 redirect preserves POST & signature across pinned hop
    serverMode = 'redirect_valid';
    const redirectValid = await sendWebhookNotification(
      {
        url: `http://127.0.0.1:${localPort}/start`,
        eventType: 'recovery',
        payload: { monitorName: 'Recovered' },
      },
      { allowLoopbackInTest: true, maxRedirects: 2 },
    );
    assert.equal(redirectValid.status, 'sent');
    assert.equal(redirectValid.attempts, 1);

    // 7. Timeout enforcement
    serverMode = 'slow';
    const timedOut = await sendWebhookNotification(
      {
        url: `http://127.0.0.1:${localPort}/slow`,
        eventType: 'down',
        payload: { monitorName: 'Slow' },
      },
      { allowLoopbackInTest: true, timeoutMs: 300, retryDelayMs: 0 },
    );
    assert.equal(timedOut.status, 'failed');
    assert.equal(timedOut.attempts, 3);
    assert.match(timedOut.errorMessage || '', /timed out/i);

    // 8. Response size limit
    serverMode = 'oversized';
    const oversized = await sendWebhookNotification(
      {
        url: `http://127.0.0.1:${localPort}/big`,
        eventType: 'down',
        payload: { monitorName: 'Big' },
      },
      { allowLoopbackInTest: true, maxResponseBytes: 1024, retryDelayMs: 0 },
    );
    assert.equal(oversized.status, 'failed');
    assert.match(oversized.errorMessage || '', /size limit/i);
  } finally {
    if (prevWebhookSecret === undefined) {
      delete process.env['WEBHOOK_SIGNING_SECRET'];
    } else {
      process.env['WEBHOOK_SIGNING_SECRET'] = prevWebhookSecret;
    }
    server.close();
    server.closeAllConnections?.();
  }
});

test('sendWebhookNotification rejects redirect to embedded credentials, IPv6 link-local, metadata host, and hop-2 rebinding', async () => {
  const previousSecret = process.env['WEBHOOK_SIGNING_SECRET'];
  process.env['WEBHOOK_SIGNING_SECRET'] = 'unit-test-hmac-secret';
  const redirectTargets = [
    'http://user:pass@evil.example.com/secret',
    'http://[fe80::1]/latest',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://rebind-hop2.attacker.test/internal',
  ];
  let currentTarget = redirectTargets[0];

  const redirectServer = http.createServer((_req, res) => {
    res.writeHead(302, { Location: currentTarget });
    res.end();
  });
  await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));
  const port = (redirectServer.address() as { port: number }).port;

  try {
    for (const target of redirectTargets) {
      currentTarget = target;
      const res = await sendWebhookNotification(
        {
          url: `http://hop1.example.test:${port}/redirect`,
          eventType: 'down',
          payload: { monitorName: 'RedirectSecurityTest' },
        },
        {
          allowLoopbackInTest: true,
          retryDelayMs: 0,
          lookupFn: async (hostname) => {
            if (hostname === 'rebind-hop2.attacker.test') {
              return [{ address: '10.0.0.10', family: 4 }];
            }
            return [{ address: '127.0.0.1', family: 4 }];
          },
        },
      );
      assert.equal(res.status, 'failed', `Expected ${target} redirect to fail`);
      assert.equal(res.attempts, 1);
    }
  } finally {
    redirectServer.close();
    redirectServer.closeAllConnections?.();
    if (previousSecret === undefined) delete process.env['WEBHOOK_SIGNING_SECRET'];
    else process.env['WEBHOOK_SIGNING_SECRET'] = previousSecret;
  }
});

test('sendResendEmail reports skipped when unconfigured, retries transient 5xx, and does not retry 4xx', async () => {
  const prevKey = process.env['RESEND_API_KEY'];
  const prevFrom = process.env['EMAIL_FROM'];

  try {
    delete process.env['RESEND_API_KEY'];
    delete process.env['EMAIL_FROM'];
    const skipped = await sendResendEmail({
      to: 'sub@example.com',
      subject: 'Test',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    assert.equal(skipped.status, 'skipped');
    assert.equal(skipped.attempts, 0);

    process.env['RESEND_API_KEY'] = 're_test_key';
    process.env['EMAIL_FROM'] = 'StatusPulse <alerts@example.com>';

    let callCount = 0;
    const retrySuccess = await sendResendEmail(
      {
        to: 'sub@example.com',
        subject: 'Outage',
        html: '<p>Down</p>',
        text: 'Down',
      },
      {
        fetchImpl: async () => {
          callCount++;
          if (callCount === 1) {
            return new Response('Upstream error', { status: 502 });
          }
          return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
        },
      },
    );
    assert.equal(retrySuccess.status, 'sent');
    assert.equal(retrySuccess.attempts, 2);

    let clientErrCalls = 0;
    const clientErr = await sendResendEmail(
      {
        to: 'sub@example.com',
        subject: 'Outage',
        html: '<p>Down</p>',
        text: 'Down',
      },
      {
        fetchImpl: async () => {
          clientErrCalls++;
          return new Response('Invalid sender', { status: 400 });
        },
      },
    );
    assert.equal(clientErr.status, 'failed');
    assert.equal(clientErr.attempts, 1);
    assert.equal(clientErrCalls, 1);
  } finally {
    if (prevKey === undefined) delete process.env['RESEND_API_KEY'];
    else process.env['RESEND_API_KEY'] = prevKey;
    if (prevFrom === undefined) delete process.env['EMAIL_FROM'];
    else process.env['EMAIL_FROM'] = prevFrom;
  }
});

test('evaluateHealthTransition prevents single-check false positives and duplicate incidents', () => {
  const t1 = evaluateHealthTransition(
    {
      status: 'operational',
      consecutiveFailures: 0,
      consecutiveSuccesses: 5,
      failureThreshold: 2,
      recoveryThreshold: 1,
      hasActiveIncident: false,
    },
    false,
  );
  assert.equal(t1.nextStatus, 'degraded');
  assert.equal(t1.consecutiveFailures, 1);
  assert.equal(t1.incidentAction, 'none');

  const t2 = evaluateHealthTransition(
    {
      status: t1.nextStatus,
      consecutiveFailures: t1.consecutiveFailures,
      consecutiveSuccesses: 0,
      failureThreshold: 2,
      recoveryThreshold: 1,
      hasActiveIncident: false,
    },
    false,
  );
  assert.equal(t2.nextStatus, 'down');
  assert.equal(t2.consecutiveFailures, 2);
  assert.equal(t2.incidentAction, 'open');

  const t3 = evaluateHealthTransition(
    {
      status: 'down',
      consecutiveFailures: 2,
      consecutiveSuccesses: 0,
      failureThreshold: 2,
      recoveryThreshold: 1,
      hasActiveIncident: true,
    },
    false,
  );
  assert.equal(t3.nextStatus, 'down');
  assert.equal(t3.incidentAction, 'none');

  const t4 = evaluateHealthTransition(
    {
      status: 'down',
      consecutiveFailures: 3,
      consecutiveSuccesses: 0,
      failureThreshold: 2,
      recoveryThreshold: 1,
      hasActiveIncident: true,
    },
    true,
  );
  assert.equal(t4.nextStatus, 'operational');
  assert.equal(t4.incidentAction, 'resolve');
});

test('runBoundedBatch enforces concurrency limits and isolates worker errors', async () => {
  let active = 0;
  let maxObserved = 0;
  const items = [1, 2, 3, 4, 5, 6, 7];

  const results = await runBoundedBatch(items, 2, async (n) => {
    active++;
    maxObserved = Math.max(maxObserved, active);
    await new Promise((r) => setTimeout(r, 20));
    active--;
    if (n === 4) throw new Error('Simulated single monitor error');
    return n * 2;
  });

  assert.ok(maxObserved <= 2);
  assert.equal(results.length, 7);
  assert.equal(results[3].status, 'rejected');
  assert.equal((results[0] as PromiseFulfilledResult<number>).value, 2);
});
