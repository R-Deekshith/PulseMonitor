import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { getAppConfig } from '../config.ts';

export interface QueryExecutor {
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

let sharedPool: Pool | null = null;

export function createPoolFromUrl(connectionString: string, sslMode: 'require' | 'disable' = 'require'): Pool {
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: sslMode === 'require' ? { rejectUnauthorized: false } : false,
  });
}

export function getDbPool(): Pool | null {
  const config = getAppConfig();
  if (!config.databaseUrl) {
    return null;
  }
  if (!sharedPool) {
    sharedPool = createPoolFromUrl(config.databaseUrl, config.pgSslMode);
    sharedPool.on('error', (err) => {
      console.error('Unexpected PostgreSQL idle client error:', err.message);
    });
  }
  return sharedPool;
}

export async function closeDbPool(): Promise<void> {
  if (sharedPool) {
    await sharedPool.end();
    sharedPool = null;
  }
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
