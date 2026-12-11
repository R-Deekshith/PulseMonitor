import assert from 'node:assert/strict';
import test from 'node:test';
import { getAppConfig } from '../server/config.ts';

test('numeric environment settings fall back safely and stay within supported bounds', () => {
  const names = [
    'PORT',
    'FREE_PLAN_MAX_MONITORS',
    'FREE_PLAN_CHECK_INTERVAL_SECONDS',
    'FREE_PLAN_RETENTION_DAYS',
    'MONITOR_CONCURRENCY',
    'MONITOR_TIMEOUT_MS',
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));

  try {
    process.env['PORT'] = '70000';
    process.env['FREE_PLAN_MAX_MONITORS'] = '0';
    process.env['FREE_PLAN_CHECK_INTERVAL_SECONDS'] = '999999';
    process.env['FREE_PLAN_RETENTION_DAYS'] = 'not-a-number';
    process.env['MONITOR_CONCURRENCY'] = '-4';
    process.env['MONITOR_TIMEOUT_MS'] = '500';

    const config = getAppConfig();
    assert.equal(config.port, 65535);
    assert.equal(config.freePlanMaxMonitors, 1);
    assert.equal(config.defaultIntervalSeconds, 86400);
    assert.equal(config.retentionDays, 7);
    assert.equal(config.monitorConcurrency, 1);
    assert.equal(config.monitorTimeoutMs, 1000);
  } finally {
    for (const name of names) {
      const value = previous.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
