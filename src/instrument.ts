import * as Sentry from '@sentry/react';

const dsn = (import.meta.env.VITE_SENTRY_DSN || '').trim();

if (dsn) {
  Sentry.init({
    dsn,
    // Ignore transient Vite HMR socket shutdowns from local development.
    ignoreErrors: ['WebSocket closed without opened.'],
    environment: import.meta.env.MODE,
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
    tracesSampleRate: import.meta.env.PROD ? 0.05 : 0,
    // Only propagate trace headers to this app's same-origin relative API paths.
    tracePropagationTargets: [/^\//],
  });
}

export { Sentry };
