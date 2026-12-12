import { expect, test } from '@playwright/test';

test.describe('PulseMonitor public website', () => {
  test('homepage loads and renders its main product information', async ({ page }) => {
    const response = await page.goto('/');
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(/PulseMonitor/);
    await expect(page.getByRole('heading', { name: /Detect service outages before your users report them/i })).toBeVisible();
    await expect(page.getByText('Scheduled check interval')).toBeVisible();
    await expect(page.getByText('Automated probes per monitor')).toBeVisible();
  });

  test('navigation anchors work', async ({ page }) => {
    await page.goto('/');
    for (const section of ['features', 'how-it-works', 'architecture', 'free-plan']) {
      const link = page.locator(`a[href="#${section}"]`).first();
      await expect(link).toBeVisible();
      await link.click();
      await expect(page).toHaveURL(new RegExp(`#${section}$`));
    }
  });

  test('sign-up screen validates monitoring permission acknowledgement', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Start Monitoring Free' }).click();
    await expect(page.getByRole('heading', { name: 'Create your PulseMonitor account' })).toBeVisible();
    const permission = page.getByRole('checkbox');
    await expect(permission).toBeChecked();
    await permission.uncheck();
    await page.getByRole('button', { name: 'Sign Up with Google' }).click();
    await expect(page.getByRole('alert')).toContainText('Please confirm the monitoring terms');
    await expect(page.getByRole('button', { name: 'Sign Up with Google' })).toBeEnabled();
  });

  test('sign-in and sign-up tabs switch and back returns to landing page', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign In' }).first().click();
    await expect(page.getByRole('heading', { name: 'Sign in to PulseMonitor' })).toBeVisible();
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page.getByRole('heading', { name: 'Create your PulseMonitor account' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Sign in to PulseMonitor' })).toBeVisible();
    await page.getByRole('button', { name: 'Back to PulseMonitor' }).click();
    await expect(page.getByRole('heading', { name: /Detect service outages/i })).toBeVisible();
  });

  test('Google sign-in launches the provider flow and handles a closed popup', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign In' }).first().click();
    await expect(page.getByRole('heading', { name: 'Sign in to PulseMonitor' })).toBeVisible();
    const configuredHost = new URL((process.env['PULSEMONITOR_E2E_BASE_URL'] || process.env['STATUSPULSE_E2E_BASE_URL']) || 'https://statuspulse-backend-zdap.onrender.com').hostname;
    if (configuredHost === '127.0.0.1' || configuredHost === 'localhost') {
      // Firebase blocks local OAuth origins until explicitly added to authorized domains.
      await page.getByRole('button', { name: 'Continue with Google' }).click();
      await expect(page.getByRole('alert')).toContainText('auth/unauthorized-domain', { timeout: 15_000 });
      return;
    }
    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    const popup = await popupPromise;
    await expect.poll(() => popup.url(), { timeout: 15_000 }).toMatch(/google|firebase/i);
    await popup.close();
    await expect(page.getByRole('alert')).toContainText('Sign-in window was closed', { timeout: 15_000 });
  });

  test('homepage sends baseline browser security headers', async ({ request }) => {
    const response = await request.get('/', { headers: { 'x-forwarded-proto': 'https' } });
    expect(response.headers()['x-content-type-options']).toBe('nosniff');
    expect(response.headers()['x-frame-options']).toBe('DENY');
    expect(response.headers()['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(response.headers()['permissions-policy']).toContain('camera=()');
    expect(response.headers()['strict-transport-security']).toContain('max-age=31536000');
    expect(response.headers()['content-security-policy']).toContain("default-src 'self'");
    expect(response.headers()['x-powered-by']).toBeUndefined();
    expect(response.headers()['cache-control']).toContain('no-store');
  });

  test('robots.txt is valid and excludes API endpoints', async ({ request }) => {
    const response = await request.get('/robots.txt');
    expect(response.status()).toBe(200);
    const body = await response.text();
    expect(body).toContain('User-agent: *');
    expect(body).toContain('Allow: /');
    expect(body).toContain('Disallow: /api/');
    expect(body).not.toContain('<!doctype html>');
  });

  test('health endpoint responds without exposing secret values', async ({ request }) => {
    const response = await request.get('/api/health');
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body).toHaveProperty('capabilities');
    expect(body).toHaveProperty('limits');
    expect(response.headers()['cache-control']).toContain('no-store');
    expect(response.headers()['x-powered-by']).toBeUndefined();
    for (const key of ['databaseConfigured', 'databaseConnected', 'resendConfigured', 'schedulerSecretConfigured', 'webhookSigningConfigured']) {
      expect(typeof body.capabilities[key]).toBe('boolean');
    }
    expect(JSON.stringify(body)).not.toMatch(/postgres(ql)?:\/\/[^\s"']+|sk_live_[A-Za-z0-9]+/i);
  });

  test('mobile homepage has no horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Start Monitoring Free' })).toBeVisible();
    const dimensions = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: window.innerWidth }));
    expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
  });
});
