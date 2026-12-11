# StatusPulse — Setup, Supabase PostgreSQL Migration & Operations Guide

## 1. Runtime Requirement

- **Node.js**: `24.12.0` or newer. The current Firebase dependency tree requires Node.js `>=24.12.0`; use the same runtime for local development, CI, and Render deployments.

## 2. Architecture Overview

- **Frontend**: React 19 + TypeScript + Vite + Tailwind CSS (`src/`), communicating with Express REST endpoints via `src/lib/apiClient.ts` and `authFetch` (Firebase ID token Bearer headers).
- **Backend**: Node.js + Express (`server.ts`, `server/app.ts`, `server/monitorEngine.ts`, `server/scheduler.ts`, `server/alertDispatcher.ts`, `server/notifications.ts`, `server/ssrf.ts`).
- **Authentication**: Firebase Authentication (Google Sign-In and Email/Password with email verification and password reset). Express verifies every Firebase ID token server-side (`server/firebaseAdmin.ts`) and derives `owner_uid` exclusively from the verified `uid`.
- **Database**: **PostgreSQL hosted on Supabase**, accessed via the standard **`pg`** driver (`server/db/pool.ts`, `server/db/pgRepository.ts`) with parameterized SQL queries (`$1, $2, ...`) and versioned SQL migrations (`db/migrations/001_initial_schema.sql`).
- **5-Minute Scheduler**: PostgreSQL-backed `MonitorScheduler` (`server/scheduler.ts`) using PostgreSQL advisory locks (`pg_try_advisory_lock`) and `scheduler_runs` logs. The backend runs its own 5-minute interval loop (`server.ts`), so monitoring continues without a browser or a separate cron service. Cloudflare Workers Cron (`cloudflare-worker/cron-trigger.ts`) is an optional external trigger/backup.
- **Notifications**: Resend transactional email API (`RESEND_API_KEY`, `EMAIL_FROM`) and SSRF-validated HMAC-SHA256 webhooks (`WEBHOOK_SIGNING_SECRET`).

---

## 3. Environment Variables (`.env.example`)

Configure these in AI Studio Secrets, Render Environment Variables, or local `.env` — **never** commit real secrets to git or prefix server secrets with `VITE_`:

| Variable | Where to Obtain | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Supabase Dashboard -> Connect -> Transaction/Session Pooler URI | Runtime PostgreSQL connection string for Express & scheduler |
| `DIRECT_URL` | Supabase Dashboard -> Connect -> Direct Connection URI (port 5432) | Used by SQL migration & data migration scripts |
| `PGSSL` | `require` (default for Supabase) or `disable` (local Postgres) | Controls TLS verification for `pg.Pool` |
| `SCHEDULER_SECRET` | Generate via `openssl rand -hex 32` when using the optional Cloudflare Worker | Authenticates external `POST /api/scheduler/run` requests; not needed by the internal scheduler |
| `RESEND_API_KEY` | Resend Dashboard -> API Keys | Sends outage & recovery emails |
| `EMAIL_FROM` | Verified sender domain in Resend (e.g. `alerts@yourdomain.com`) | Sender address for transactional emails |
| `WEBHOOK_SIGNING_SECRET` | Generate via `openssl rand -hex 32` | Required before enabling webhook alert channels; signs outbound payloads with `X-StatusPulse-Signature` |
| `SENTRY_DSN` | Optional: Sentry -> backend project -> Client Keys (DSN) | Optional backend error reporting; StatusPulse works without it |
| `VITE_SENTRY_DSN` | Optional: Sentry -> frontend project -> Client Keys (DSN) | Optional browser error reporting; available at Vite build time |
| `SENTRY_ENVIRONMENT` | Optional deployment label, e.g. `production` | Labels optional Sentry events; defaults to `NODE_ENV` or `development` |
| `FRONTEND_URL` | Cloudflare Pages URL (if hosting frontend separately) | Allowed CORS origin for authenticated `/api/*` requests |
| `FREE_PLAN_MAX_MONITORS` | Default `10` | Configurable monitor limit per user |
| `FREE_PLAN_CHECK_INTERVAL_SECONDS` | Default `300` | Check interval (5 minutes) |
| `FREE_PLAN_RETENTION_DAYS` | Default `7` | Raw check retention window |
| `MONITOR_CONCURRENCY` | Default `5` | Max concurrent outbound HTTP checks |
| `MONITOR_TIMEOUT_MS` | Default `10000` | Request timeout per check in ms |

---

## 4. Supabase PostgreSQL Setup & Migrations

1. Create a free project in **Supabase** (https://supabase.com/dashboard).
2. Open **Project Settings -> Database** (or **Connect**):
   - Copy the **Pooler URI** into `DATABASE_URL` (replace `[YOUR-PASSWORD]`).
   - Copy the **Direct Connection URI** into `DIRECT_URL`.
3. Install dependencies locally:
   ```bash
   npm install
   ```
4. Apply SQL schema migrations safely:
   ```bash
   npm run db:migrate
   ```
   *(The Express server in `server.ts` also automatically checks and applies pending SQL migrations on startup when `DATABASE_URL` is set.)*

### Data API access boundary

StatusPulse uses Firebase Authentication plus its Express API and a server-side `pg` connection; it does not use Supabase's anon/authenticated/service-role Data API for application data. Migration `003_restrict_data_api_access.sql` therefore revokes those roles' access to application tables and sequences, revokes client execution of the `rls_auto_enable()` event-trigger function, and removes the corresponding default grants for future objects created by `postgres`. RLS remains enabled as defense in depth. Do not add direct browser access to these tables without designing and testing explicit ownership policies first.

5. Start full-stack server on port 3000:
   ```bash
   npm run dev
   ```
6. Run TypeScript check, production build, and automated tests:
   ```bash
   npm run typecheck
   npm run build
   npm test
   ```

---

## 5. Firestore-to-PostgreSQL Data Migration (Preserving Existing Data)

Existing Firebase Authentication users and Cloud Firestore resources (`firestore.rules`, `firebase-blueprint.json`, `firebase-applet-config.json`, and stored Firestore documents) are **not deleted**.

To safely copy any existing Firestore records into Supabase PostgreSQL:

1. Ensure `DIRECT_URL` (or `DATABASE_URL`) and Google Application Default Credentials (`GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json`) are set.
2. Run the idempotent migration script (optionally saving a local JSON snapshot backup first):
   ```bash
   npx tsx scripts/migrate-firestore-to-postgres.ts --export-json=./firestore-backup.json
   ```
   *(If importing from an already exported JSON file without live Firestore credentials: `npx tsx scripts/migrate-firestore-to-postgres.ts --from-json=./firestore-backup.json`)*
3. Inspect the printed verification summary for per-table row counts and `0` orphan monitors.
4. You can also verify ownership counts directly in Supabase SQL Editor:
   ```sql
   SELECT owner_uid, COUNT(*) FROM monitors GROUP BY owner_uid;
   SELECT owner_uid, COUNT(*) FROM incidents GROUP BY owner_uid;
   SELECT COUNT(*) FROM monitor_checks;
   ```

---

## 6. Cloud Deployment Instructions

### A. Backend on Render (Free Web Service)
1. Push repository to GitHub.
2. Create a **Web Service** on Render linked to your GitHub repo.
3. **Build Command**: `npm install && npm run build`
4. **Start Command**: `npm start` (`tsx server.ts`)
5. **Health Check Path**: `/api/health`
6. Add the required environment variables (`DATABASE_URL`, `DIRECT_URL`, `PGSSL=require`, `RESEND_API_KEY`, `EMAIL_FROM`, and `NODE_ENV=production`; set `FRONTEND_URL` when using a separate frontend origin). `SCHEDULER_SECRET` is needed only if you enable the optional Cloudflare Worker trigger. `WEBHOOK_SIGNING_SECRET` is optional unless webhook alert channels are enabled. Sentry variables (`SENTRY_DSN`, `VITE_SENTRY_DSN`, `SENTRY_ENVIRONMENT`) are optional observability integrations and are not required for StatusPulse to run.
7. In Firebase Console -> Authentication -> Sign-in method, enable Google and Email/Password providers; configure the production domain under Authorized domains. Email/password sign-ups require the Firebase verification email action to be enabled.
8. In Google Cloud Console, restrict the Firebase browser API key to the Firebase APIs this app uses and the production website HTTP referrers. The browser key is public by design; its restrictions protect quota and prevent unrelated origins from using it.
9. Verify `https://<your-render-app>.onrender.com/api/health` returns `"database":{"configured":true,"connected":true}`.

### B. Frontend on Cloudflare Pages (Optional Separate Static Host)
1. Create a project in **Cloudflare Pages** linked to your GitHub repo.
2. **Build Command**: `npm run build`
3. **Build Output Directory**: `dist`
4. Proxy `/api/*` requests to your Render backend URL, set `FRONTEND_URL` on Render, and add your Cloudflare Pages domain under **Firebase Console -> Authentication -> Settings -> Authorized Domains**. Sentry is optional and does not need to be configured.

### C. Optional External Scheduler Trigger on Cloudflare Workers
The Render backend already runs an internal 5-minute scheduler. This Worker is optional and can be used as an additional external trigger; it is not required for core monitoring.

1. Install Wrangler: `npm install -g wrangler` and `wrangler login`.
2. Inside `cloudflare-worker/`, keep `BACKEND_URL` in `wrangler.toml` under `[vars]` (it is a public endpoint, not a secret). Set only the secret:
   - `wrangler secret put SCHEDULER_SECRET` (must match `SCHEDULER_SECRET` on the Render backend)
3. Deploy: `wrangler deploy`
4. When deployed, Cloudflare triggers `POST /api/scheduler/run` every 5 minutes (`*/5 * * * *`). PostgreSQL advisory locks prevent overlapping runs with the backend scheduler.

### D. Resend Transactional Email
1. Create a Resend account at https://resend.com and verify your sending domain.
2. Set `RESEND_API_KEY` and `EMAIL_FROM` on Render.
3. Click **Test** next to an email alert channel in **Settings** to verify delivery.

---

## 7. Database Backup, Retention & Restore (PostgreSQL)

1. **7-Day Raw Check Retention**: Run via **Settings -> Run 7-Day Retention Cleanup** (`POST /api/retention/cleanup`). Removes raw rows in `monitor_checks` older than `FREE_PLAN_RETENTION_DAYS` while preserving aggregated monitor counters and incident history.
2. **Logical Backup (`pg_dump`)**:
   ```bash
   pg_dump "$DIRECT_URL" --format=custom --no-owner --file="statuspulse-$(date +%Y%m%d).dump"
   ```
3. **Restore (`pg_restore`)**:
   ```bash
   pg_restore --dbname="$DIRECT_URL" --clean --if-exists --no-owner "statuspulse-YYYYMMDD.dump"
   ```
