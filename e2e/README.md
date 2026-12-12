# PulseMonitor browser tests

- `npm run test:e2e:public` runs the public-site checks in Playwright Chromium.
- `npm run test:e2e:auth` runs authenticated workspace checks against an already signed-in regular Google Chrome session using the Chrome DevTools Protocol on `127.0.0.1:9223`.

For authenticated tests, sign in to the dedicated PulseMonitor test account in the regular Chrome window opened for testing and keep that browser open. The tests create uniquely named test monitors and status pages and delete them after verification. They do not delete or modify pre-existing user resources.

Set `PULSEMONITOR_E2E_BASE_URL` to target a different test/staging deployment. Do not run CRUD tests against production unless you intend to create and delete temporary test resources in that account.
