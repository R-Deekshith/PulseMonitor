# PulseMonitor

**Website and API uptime monitoring with incident tracking, notifications, and public status pages.**

PulseMonitor checks configured websites and REST endpoints on a recurring schedule, records check history, detects sustained failures, manages incidents, and notifies subscribers through email and signed webhooks. Public status pages let teams communicate service health.

## Architecture

- **Frontend:** React, TypeScript, Vite, and Tailwind CSS.
- **API and monitoring engine:** Node.js and Express.
- **Authentication:** Firebase Authentication, with ID tokens verified by the backend.
- **Database:** Supabase-hosted PostgreSQL through the pg driver and versioned SQL migrations.
- **Scheduling:** PostgreSQL-backed scheduler, invoked every five minutes by a Cloudflare Worker Cron trigger.
- **Notifications:** Resend email delivery and signed outbound webhooks.

## Main capabilities

- Website and REST endpoint uptime checks.
- Consecutive-probe failure detection and recovery handling.
- Incident history and monitor check history.
- Email alerts and outbound webhooks.
- Public status pages and subscriber verification.
- User-scoped data access and backend-side URL validation.

## Local development

Requirements: Node.js 22 or a compatible supported version, npm, and a configured PostgreSQL database and Firebase project for authenticated end-to-end use.

Install dependencies, copy .env.example to .env, configure the required values, run npm run db:migrate, and start the server with npm run dev. Never commit real secrets.

The Vite development server and Express API are started by server.ts. Review .env.example and DOCS_DEPLOYMENT_AND_OPERATIONS.md for configuration details.

## Verification

Run npm run lint, npm run build, and npm test.

The Playwright public-site checks can be run with npm run test:e2e:public. Set PULSEMONITOR_E2E_BASE_URL when targeting a different test or staging deployment. The legacy STATUSPULSE_E2E_BASE_URL variable remains accepted during the rename transition.

## Deployment notes

The production Cloudflare Worker is named `pulsemonitor-cron-trigger` and runs the scheduler every five minutes against the Render API. Keep its `BACKEND_URL` and `SCHEDULER_SECRET` aligned with the active Render service.

The Render web service runs the Express backend. Keep its DATABASE_URL, SCHEDULER_SECRET, email configuration, and Cloudflare Worker scheduler settings aligned. The Cloudflare Worker must continue calling the backend's /api/scheduler/run endpoint with the matching scheduler secret.

Webhook consumers can migrate to X-PulseMonitor-Signature; the backend continues sending the legacy X-StatusPulse-Signature header during the transition for compatibility. Both headers carry the same HMAC-SHA256 signature.

## Data and compatibility

The rename does not require changing PostgreSQL tables, Firebase project identifiers, monitor records, user IDs, or existing internal store interfaces. Keep secrets in environment variables and preserve the existing database when deploying.
