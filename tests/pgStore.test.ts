import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { firestoreIdToUuid } from '../scripts/migrate-firestore-to-postgres.ts';
import { runSqlMigrations } from '../server/db/migrate.ts';
import { PgStatusPulseStore } from '../server/db/pgRepository.ts';
import { createPoolFromUrl } from '../server/db/pool.ts';

test('001_initial_schema.sql defines all required tables, constraints, and indexes', async () => {
  const schemaPath = path.resolve(process.cwd(), 'db/migrations/001_initial_schema.sql');
  const sql = await fs.readFile(schemaPath, 'utf8');

  const requiredTokens = [
    'CREATE TABLE IF NOT EXISTS schema_migrations',
    'CREATE TABLE IF NOT EXISTS users',
    'CREATE TABLE IF NOT EXISTS monitors',
    'CREATE TABLE IF NOT EXISTS monitor_checks',
    'CREATE TABLE IF NOT EXISTS incidents',
    'idx_incidents_one_active_per_monitor',
    'CREATE TABLE IF NOT EXISTS incident_events',
    'CREATE TABLE IF NOT EXISTS alert_channels',
    'CREATE TABLE IF NOT EXISTS notification_deliveries',
    'CREATE TABLE IF NOT EXISTS status_pages',
    'CREATE TABLE IF NOT EXISTS status_page_monitors',
    'CREATE TABLE IF NOT EXISTS subscribers',
    'CREATE TABLE IF NOT EXISTS audit_logs',
    'CREATE TABLE IF NOT EXISTS scheduler_runs',
  ];

  for (const token of requiredTokens) {
    assert.ok(sql.includes(token), `Expected schema SQL to contain "${token}"`);
  }
});

test('PgStatusPulseStore uses parameterized queries and enforces owner_uid on tenant queries', async () => {
  const recordedQueries: Array<{ text: string; params: unknown[] | undefined }> = [];

  const mockPool = {
    query: async (text: string, params?: unknown[]) => {
      recordedQueries.push({ text, params });
      if (text.includes('SELECT COUNT(*)')) {
        return { rows: [{ cnt: '0' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async (text: string, params?: unknown[]) => {
        recordedQueries.push({ text, params });
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    }),
  };

  const store = new PgStatusPulseStore(mockPool as never);
  const validMonitorUuid = '11111111-1111-4111-8111-111111111111';

  await store.listMonitors('uid_tenant_a');
  await store.getMonitor('uid_tenant_a', validMonitorUuid);
  await store.deleteMonitor('uid_tenant_a', validMonitorUuid);
  await store.cleanupOldChecks('uid_tenant_a', 7);
  await store.getPublicStatusPage('acme-status');

  // Non-UUID input must be rejected cleanly before hitting SQL
  const nonUuidResult = await store.getMonitor('uid_tenant_a', 'not-a-uuid');
  assert.equal(nonUuidResult, null);

  assert.ok(recordedQueries.length >= 5);
  for (const q of recordedQueries) {
    assert.ok(!q.text.includes('uid_tenant_a'), 'UID must be bound via $N parameters, never interpolated in SQL');
  }
  const monitorGetQuery = recordedQueries.find((q) => q.text.includes('FROM monitors WHERE id = $1 AND owner_uid = $2'));
  assert.ok(monitorGetQuery, 'getMonitor must filter by id AND owner_uid');
  assert.deepEqual(monitorGetQuery.params, [validMonitorUuid, 'uid_tenant_a']);
});

test('firestoreIdToUuid deterministically converts legacy Firestore IDs into valid UUIDs', () => {
  const uuid1 = firestoreIdToUuid('mon_abc123def456');
  const uuid2 = firestoreIdToUuid('mon_abc123def456');
  const uuid3 = firestoreIdToUuid('mon_different999');

  assert.equal(uuid1, uuid2);
  assert.notEqual(uuid1, uuid3);
  assert.match(uuid1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('Live PostgreSQL integration test (executes when DATABASE_URL is configured)', async (t) => {
  const dbUrl = (process.env['DATABASE_URL'] || '').trim();
  if (!dbUrl) {
    t.skip('Skipped live PostgreSQL integration check because DATABASE_URL is not configured in this environment.');
    return;
  }

  const sslMode = process.env['PGSSL'] === 'disable' ? 'disable' : 'require';
  const pool = createPoolFromUrl(dbUrl, sslMode);
  try {
    await runSqlMigrations(pool);
    const store = new PgStatusPulseStore(pool);
    const health = await store.checkHealth();
    assert.equal(health.connected, true);
  } finally {
    await pool.end();
  }
});
