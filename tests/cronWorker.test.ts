import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { type Env } from '../cloudflare-worker/cron-trigger.ts';

const controller = {
  scheduledTime: Date.UTC(2026, 0, 1, 0, 5, 0),
  cron: '*/5 * * * *',
};
const context = { waitUntil: (_promise: Promise<unknown>) => undefined };

test('Cloudflare scheduler validates required environment settings', async () => {
  await assert.rejects(
    () => worker.scheduled(controller, { BACKEND_URL: '', SCHEDULER_SECRET: '' }, context),
    /Missing BACKEND_URL or SCHEDULER_SECRET/,
  );
});

test('Cloudflare scheduler normalizes backend URL and sends the scheduler secret', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  let requestInit: RequestInit | undefined;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requestedUrl = String(input);
    requestInit = init;
    return new Response('ok', { status: 200 });
  }) as typeof fetch;

  try {
    const env: Env = {
      BACKEND_URL: 'https://statuspulse.example.test///',
      SCHEDULER_SECRET: 'test-scheduler-secret',
    };
    await worker.scheduled(controller, env, context);

    assert.equal(requestedUrl, 'https://statuspulse.example.test/api/scheduler/run');
    assert.equal(requestInit?.method, 'POST');
    const headers = new Headers(requestInit?.headers);
    assert.equal(headers.get('X-Scheduler-Secret'), env.SCHEDULER_SECRET);
    assert.equal(headers.get('Content-Type'), 'application/json');
    const body = JSON.parse(String(requestInit?.body)) as { scheduledTime: string; cron: string };
    assert.equal(body.scheduledTime, new Date(controller.scheduledTime).toISOString());
    assert.equal(body.cron, controller.cron);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Cloudflare scheduler propagates non-success backend responses', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('backend unavailable', { status: 503 })) as typeof fetch;

  try {
    await assert.rejects(
      () => worker.scheduled(controller, {
        BACKEND_URL: 'https://statuspulse.example.test',
        SCHEDULER_SECRET: 'test-scheduler-secret',
      }, context),
      /Scheduler call failed with HTTP 503: backend unavailable/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
