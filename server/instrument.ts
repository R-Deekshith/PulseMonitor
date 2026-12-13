import * as Sentry from '@sentry/node';

// Loaded before the application entry point via Node's --import flag.
// A missing DSN disables reporting locally without affecting startup.
const dsn = (process.env['SENTRY_DSN'] || '').trim();

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env['SENTRY_ENVIRONMENT'] || process.env['NODE_ENV'] || 'development',
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      stackFrameVariables: false,
    },
    tracesSampleRate: process.env['NODE_ENV'] === 'production' ? 0.05 : 0,
    integrations: [Sentry.expressIntegration()],
  });
}

export { Sentry };
