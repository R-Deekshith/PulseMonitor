import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  evaluateHealthTransition,
  executeHttpCheck,
  runBoundedBatch,
  sanitizeCustomHeaders,
} from '../server/monitorEngine.ts';
import { isPrivateOrReservedIp, validateMonitorUrl } from '../server/ssrf.ts';

test('SSRF protection blocks private, loopback, link-local, metadata, and unsafe schemes', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.4.10'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.1'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  const blockedUrls = [
    'http://localhost:3000',
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/internal',
    'http://[::1]/',
    'ftp://example.com/file',
    'http://user:pass@example.com/',
    'https://example.com:22/',
  ];

  for (const url of blockedUrls) {
    await assert.rejects(() => validateMonitorUrl(url));
  }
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

  const server = http.createServer((req, res) => {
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
    // 1. Healthy check
    mode = 'ok';
    const okRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200] },
      { allowLoopbackInTest: true },
    );
    assert.equal(okRes.success, true);
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.errorCategory, 'ok');
    assert.ok(okRes.responseTimeMs >= 0);

    // 2. HTTP 503 error
    mode = 'fail';
    const failRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200] },
      { allowLoopbackInTest: true },
    );
    assert.equal(failRes.success, false);
    assert.equal(failRes.statusCode, 503);
    assert.equal(failRes.errorCategory, 'http_error');

    // 3. Timeout handling
    mode = 'slow';
    const timeoutRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200], timeoutMs: 1000 },
      { allowLoopbackInTest: true },
    );
    assert.equal(timeoutRes.success, false);
    assert.equal(timeoutRes.errorCategory, 'timeout');

    // 4. Redirect loop limit
    mode = 'redirect_loop';
    const loopRes = await executeHttpCheck(
      { url: targetUrl, method: 'GET', expectedStatusCodes: [200] },
      { allowLoopbackInTest: true },
    );
    assert.equal(loopRes.success, false);
    assert.equal(loopRes.errorCategory, 'redirect_limit');
  } finally {
    server.close();
  }
});

test('evaluateHealthTransition prevents single-check false positives and duplicate incidents', () => {
  // Single failure -> degraded, no incident opened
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

  // Second consecutive failure -> down, open incident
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

  // Third consecutive failure with active incident -> must NOT open duplicate incident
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

  // Recovery check -> operational, resolve incident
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
