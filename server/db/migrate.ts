import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { getAppConfig } from '../config.ts';
import { createPoolFromUrl, withTransaction } from './pool.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '../../db/migrations');

export async function runSqlMigrations(
  pool: Pool,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<{ applied: string[]; skipped: string[] }> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const entries = await fs.readdir(migrationsDir);
  const sqlFiles = entries.filter((f) => f.endsWith('.sql')).sort();

  const existingRes = await pool.query<{ filename: string }>('SELECT filename FROM schema_migrations');
  const appliedSet = new Set(existingRes.rows.map((r) => r.filename));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const filename of sqlFiles) {
    if (appliedSet.has(filename)) {
      skipped.push(filename);
      continue;
    }

    const fullPath = path.join(migrationsDir, filename);
    const sql = await fs.readFile(fullPath, 'utf8');

    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING', [
        filename,
      ]);
    });

    applied.push(filename);
  }

  return { applied, skipped };
}

// CLI execution: `npx tsx server/db/migrate.ts`
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectCli) {
  (async () => {
    await import('dotenv/config');
    const config = getAppConfig();
    const targetUrl = config.directUrl || config.databaseUrl;
    if (!targetUrl) {
      console.error('Migration aborted: set DIRECT_URL or DATABASE_URL in environment variables.');
      process.exit(1);
    }

    const pool = createPoolFromUrl(targetUrl, config.pgSslMode);
    try {
      const result = await runSqlMigrations(pool);
      console.log('SQL migrations complete:', JSON.stringify(result));
    } finally {
      await pool.end();
    }
  })().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
