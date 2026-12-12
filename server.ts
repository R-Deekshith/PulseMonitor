import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApiApp } from './server/app.ts';
import { getAppConfig } from './server/config.ts';
import { runSqlMigrations } from './server/db/migrate.ts';
import { closeDbPool, getDbPool } from './server/db/pool.ts';
import { monitorScheduler } from './server/scheduler.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const config = getAppConfig();

  // Verify PostgreSQL connectivity & apply pending SQL migrations if DATABASE_URL is configured
  const pool = getDbPool();
  if (pool) {
    try {
      const result = await runSqlMigrations(pool);
      if (result.applied.length > 0) {
        console.log('Applied PostgreSQL migrations:', result.applied.join(', '));
      }
    } catch (err) {
      console.error(
        'PostgreSQL startup migration check failed:',
        err instanceof Error ? err.message : err,
      );
    }
  } else {
    console.warn('DATABASE_URL is not set. Configure Supabase PostgreSQL DATABASE_URL in Secrets/.env.');
  }

  const app = createApiApp();

  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (filePath.endsWith('.html') || filePath.endsWith('.txt') || filePath.endsWith('.xml')) {
            res.setHeader('Cache-Control', 'no-store');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Built-in 5-minute interval loop so scheduled checks run directly from PostgreSQL even with zero browsers open
  const FIVE_MINUTES_MS = config.defaultIntervalSeconds * 1000;
  const intervalHandle = setInterval(() => {
    void monitorScheduler.runDueChecks('internal').catch((err) => {
      console.error('Internal scheduler cycle failed:', err);
    });
  }, FIVE_MINUTES_MS);
  intervalHandle.unref();

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`PulseMonitor server listening on http://0.0.0.0:${config.port}`);
  });

  const shutdown = async () => {
    clearInterval(intervalHandle);
    server.close();
    await closeDbPool();
  };
  process.once('SIGTERM', () => {
    void shutdown();
  });
  process.once('SIGINT', () => {
    void shutdown();
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
