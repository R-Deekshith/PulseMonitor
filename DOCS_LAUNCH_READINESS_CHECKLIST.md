# StatusPulse — Master Launch Readiness Checklist

Scope is frozen to the existing StatusPulse product and its documented workflows. This checklist is the single launch tracker; optional integrations are not launch requirements. Do not add new mandatory work unless it is required by an existing feature or a newly reproduced launch-blocking defect.

Status: `[x]` verified, `[~]` implemented but external/live verification remains, `[!]` blocked by external access or explicit release authorization, `[ ]` not required for the initial launch.

## P0 — Critical security and data integrity

- [x] Verify Firebase ID tokens server-side and derive tenant ownership only from the verified UID.
- [x] Enforce per-user ownership in PostgreSQL repository queries and parameterize SQL.
- [x] Restrict outbound monitor and webhook requests against private, loopback, link-local, metadata, unsafe redirect, and DNS-rebinding targets.
- [x] Require HMAC signing for outbound webhook delivery; fail closed when the signing secret is absent.
- [x] Restrict Supabase Data API access to application tables and sequences through migration `003_restrict_data_api_access.sql`; retain RLS as defense in depth.
- [x] Fail production readiness health checks when PostgreSQL is missing or disconnected.
- [x] Refuse server startup when configured PostgreSQL connectivity/migration verification fails.
- [x] Ensure shutdown drains HTTP requests and closes Vite (development), PostgreSQL pool, and Sentry flush (if configured).

## P1 — Required product functionality

- [x] Google sign-in UI and Firebase authentication integration.
- [x] Email/password sign-up and sign-in UI, email verification enforcement, and password reset flow.
- [x] Monitor create, read, update, pause/resume, delete, manual check, due-check, and check-history API workflows.
- [x] Incident detection, event notes, resolution, and recovery workflow.
- [x] Alert-channel create, update/enable-disable, delete, and test workflows.
- [x] Resend email dispatch, bounded retry behavior, and delivery history implementation.
- [x] Signed webhook dispatch, retry behavior, redirect validation, and delivery history implementation.
- [x] Status-page configuration, publishing, public status retrieval, and subscriber confirmation/unsubscribe workflows.
- [x] Audit log and retention-cleanup workflows.
- [x] Internal five-minute scheduler; external Cloudflare Worker is optional.
- [x] Frontend lazy-loaded views, authentication loading/error handling, and responsive layout checks.
- [x] Production root/static assets, health endpoint behavior, and unauthenticated API rejection verified locally.
- [!] Verify the Firebase project has both Google and Email/Password providers enabled and the production domain authorized. The source code cannot inspect Firebase Console provider settings.
- [!] Complete an authenticated production smoke test after the current local changes are deployed; no test user or production data was created by this audit.
- [!] Verify a real Resend delivery with an authorized recipient. Provider configuration is present in production, but no email was sent without an authorized test recipient.

## P1 — Release and infrastructure verification

- [x] Existing Render backend URL responds and production health reports PostgreSQL connected (previous read-only production check).
- [x] Production database migrations are recorded; migration 003 is applied.
- [x] Internal scheduler production history showed 41 completed runs and zero failures (previous production database check).
- [!] Inspect Render service configuration, current deployment, environment-variable presence, and recent logs after the account workspace is confirmed.
- [!] Deploy the reviewed local changes only after explicit user authorization to push/deploy. The live Render frontend currently serves the previously deployed build, not these local changes.

## P2 — Launch-quality / configuration

- [x] Lint and TypeScript checks pass.
- [x] Automated suite passes: 21 passed, 0 failed, 1 skipped because local `DATABASE_URL` is not configured.
- [x] Production build succeeds; no chunk-size warning after Firebase loading was split from the initial bundle.
- [x] Dependency audit reports zero vulnerabilities.
- [x] Browser smoke test verifies landing page, sign-in and sign-up views, required fields, password minimum length, password-reset affordance, and 390px mobile width without horizontal overflow.
- [x] Production-mode local smoke verifies root/static asset response, 503 readiness when local DB is absent, and 401 for unauthenticated protected API access.
- [x] Secret scan of the working tree and 28 Git commits found no private credential; the only finding is the Firebase browser API key in client config and its built bundle. This is a public client identifier, not a service-account secret.
- [!] Confirm Google Cloud API-key restrictions (Firebase APIs and authorized website referrers) in the Firebase/Google Cloud console. The key's restriction state is not available in the repository.
- [~] Perform real authenticated browser workflows and actual email delivery after production config and deployment are confirmed.
- [ ] Obtain jurisdiction-appropriate legal review before treating the educational-project terms/privacy notice as commercial legal advice.

## P3 — Optional, excluded from launch requirements

- [ ] Sentry error reporting configuration; optional plugin only.
- [ ] Cloudflare Worker cron trigger; backend internal scheduler already runs.
- [ ] Webhook signing secret and webhook channels, unless webhook alerts are part of the launch offer.
- [ ] Additional database indexes not justified by current workload.

## Verification notes

- Local runtime: Node.js 24.22.2; project requires Node.js 24.12.0 or newer.
- Latest test run: 22 tests total, 21 passed, 0 failed, 1 skipped (live PostgreSQL integration requires local `DATABASE_URL`).
- Latest `npm audit --audit-level=high`: zero vulnerabilities.
- Local production smoke: application shell and built JavaScript returned HTTP 200; production health returned HTTP 503 as expected without local `DATABASE_URL`; protected monitors API returned HTTP 401.
- Chrome headless UI smoke: landing page rendered; sign-in and sign-up views rendered; email/password fields, reset link, terms checkbox, required validation and 390px viewport passed.
- Production backend's previously checked health was healthy with database connected and Resend configured. The deployed code predates current unpushed local changes.
- No commit, push, deploy, production data mutation, or production email send was performed.
