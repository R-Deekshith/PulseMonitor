import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { firestoreIdToUuid } from '../scripts/migrate-firestore-to-postgres.ts';
import { runSqlMigrations } from '../server/db/migrate.ts';
import { PgPulseMonitorStore } from '../server/db/pgRepository.ts';
import { createPoolFromUrl } from '../server/db/pool.ts';

test('001–004 SQL migrations define the required schema, access controls, and foreign-key indexes', async () => {
  const schema001Path = path.resolve(process.cwd(), 'db/migrations/001_initial_schema.sql');
  const sql001 = await fs.readFile(schema001Path, 'utf8');

  const required001Tokens = [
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

  for (const token of required001Tokens) {
    assert.ok(sql001.includes(token), `Expected 001 schema SQL to contain "${token}"`);
  }

  const schema002Path = path.resolve(process.cwd(), 'db/migrations/002_subscriber_verification_and_deliveries.sql');
  const sql002 = await fs.readFile(schema002Path, 'utf8');
  const required002Tokens = [
    'confirm_token_hash',
    'confirm_token_expires_at',
    'confirmed_at',
    'unsubscribe_token_hash',
    'unsubscribed_at',
    'CREATE TABLE IF NOT EXISTS subscriber_notification_deliveries',
    'idx_sub_deliveries_dedup_sent',
  ];

  for (const token of required002Tokens) {
    assert.ok(sql002.includes(token), `Expected 002 migration SQL to contain "${token}"`);
  }

  const schema003Path = path.resolve(process.cwd(), 'db/migrations/003_restrict_data_api_access.sql');
  const sql003 = await fs.readFile(schema003Path, 'utf8');
  const required003Tokens = [
    'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public',
    'REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public',
    'ENABLE ROW LEVEL SECURITY',
  ];

  for (const token of required003Tokens) {
    assert.ok(sql003.includes(token), `Expected 003 migration SQL to contain \"${token}\"`);
  }
  const schema004Path = path.resolve(process.cwd(), 'db/migrations/004_index_foreign_keys.sql');
  const sql004 = await fs.readFile(schema004Path, 'utf8');
  const required004Tokens = [
    'idx_notification_deliveries_channel_id',
    'idx_notification_deliveries_incident_id',
    'idx_status_page_monitors_monitor_id',
    'idx_subscriber_notification_deliveries_incident_id',
  ];
  for (const token of required004Tokens) {
    assert.ok(sql004.includes(token), `Expected 004 migration SQL to contain \"${token}\"`);
  }
});

test('PgPulseMonitorStore uses parameterized queries and enforces owner_uid and subscriber token hashing', async () => {
  const recordedQueries: Array<{ text: string; params: unknown[] | undefined }> = [];

  const mockPool = {
    query: async (text: string, params?: unknown[]) => {
      recordedQueries.push({ text, params });
      if (text.includes('SELECT COUNT(*)')) {
        return { rows: [{ cnt: '0' }], rowCount: 1 };
      }
      if (text.includes('INSERT INTO subscriber_notification_deliveries')) {
        return {
          rows: [
            {
              id: '1',
              status_page_id: params?.[0],
              subscriber_id: params?.[1],
              incident_id: params?.[2],
              event_type: params?.[3],
              status: params?.[4],
              attempts: params?.[5],
              error_message: params?.[6],
              sent_at: new Date().toISOString(),
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async (text: string, params?: unknown[]) => {
        recordedQueries.push({ text, params });
        if (text.includes('FROM status_pages WHERE slug = $1')) {
          return {
            rows: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                slug: 'acme-status',
                title: 'Acme Status',
              },
            ],
            rowCount: 1,
          };
        }
        if (text.includes('INSERT INTO subscribers')) {
          return { rows: [{ id: '33333333-3333-4333-8333-333333333333' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => undefined,
    }),
  };

  const store = new PgPulseMonitorStore(mockPool as never);
  const validMonitorUuid = '11111111-1111-4111-8111-111111111111';

  await store.listMonitors('uid_tenant_a');
  await store.getMonitor('uid_tenant_a', validMonitorUuid);
  await store.deleteMonitor('uid_tenant_a', validMonitorUuid);
  await store.cleanupOldChecks('uid_tenant_a', 7);
  await store.getPublicStatusPage('acme-status');
  await store.subscribeToStatusPage('acme-status', 'person@example.com', {
    confirmTokenHash: 'hash_confirm_123',
    confirmExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    unsubscribeTokenHash: 'hash_unsub_123',
  });
  await store.confirmStatusPageSubscriber('hash_confirm_123');
  await store.unsubscribeStatusPageSubscriber('hash_unsub_123');
  await store.listPublishedSubscriberTargetsForMonitor(validMonitorUuid, validMonitorUuid, 'down');
  await store.recordSubscriberNotificationDelivery({
    statusPageId: '22222222-2222-4222-8222-222222222222',
    subscriberId: '33333333-3333-4333-8333-333333333333',
    incidentId: validMonitorUuid,
    eventType: 'down',
    status: 'sent',
    attempts: 1,
    unsubscribeTokenHash: 'hash_unsub_delivery',
  });

  // Non-UUID input must be rejected cleanly before hitting SQL
  const nonUuidResult = await store.getMonitor('uid_tenant_a', 'not-a-uuid');
  assert.equal(nonUuidResult, null);

  assert.ok(recordedQueries.length >= 10);
  for (const q of recordedQueries) {
    assert.ok(!q.text.includes('uid_tenant_a'), 'UID must be bound via $N parameters, never interpolated in SQL');
    assert.ok(!q.text.includes('person@example.com'), 'Email must be bound via $N parameters');
    assert.ok(!q.text.includes('hash_confirm_123'), 'Token hash must be bound via $N parameters');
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
    const store = new PgPulseMonitorStore(pool);
    const health = await store.checkHealth();
    assert.equal(health.connected, true);

    const requiredTables = [
      'schema_migrations', 'users', 'monitors', 'monitor_checks', 'incidents',
      'incident_events', 'alert_channels', 'notification_deliveries', 'status_pages',
      'status_page_monitors', 'subscribers', 'audit_logs', 'scheduler_runs',
      'subscriber_notification_deliveries',
    ];
    const tableResult = await pool.query<{ table_name: string; rls_enabled: boolean }>(
      `SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
      [requiredTables],
    );
    assert.equal(tableResult.rows.length, requiredTables.length, 'All required database tables must exist');
    for (const row of tableResult.rows) {
      assert.equal(row.rls_enabled, true, `RLS must be enabled on ${row.table_name}`);
    }

    const browserGrants = await pool.query(
      `SELECT table_name, grantee
       FROM information_schema.role_table_grants
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
         AND grantee IN ('anon', 'authenticated', 'PUBLIC')`,
      [requiredTables],
    );
    assert.equal(browserGrants.rows.length, 0, 'Browser-facing Supabase roles must not have direct table grants');
  } finally {
    await pool.end();
  }
});
