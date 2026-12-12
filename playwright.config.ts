import { defineConfig, devices } from '@playwright/test';

const baseURL = (process.env['PULSEMONITOR_E2E_BASE_URL'] || process.env['STATUSPULSE_E2E_BASE_URL']) || 'https://statuspulse-backend-zdap.onrender.com';
const storageState = (process.env['PULSEMONITOR_E2E_STORAGE_STATE'] || process.env['STATUSPULSE_E2E_STORAGE_STATE']);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    ...(storageState ? { storageState } : {}),
  },
  projects: [
    { name: 'chromium-public', testMatch: /public\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
  ],
});
