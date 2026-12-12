import { chromium, expect } from '@playwright/test';

const baseURL = (process.env.PULSEMONITOR_E2E_BASE_URL || process.env.STATUSPULSE_E2E_BASE_URL) || 'https://statuspulse-backend-zdap.onrender.com';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const context = browser.contexts()[0];
const page = context.pages()[0] || await context.newPage();
const results = [];
const run = async (name, fn) => {
  try { await fn(); results.push({ name, status: 'passed' }); }
  catch (error) { results.push({ name, status: 'failed', error: String(error?.message || error).split('\n')[0] }); }
};

await page.goto(baseURL);
try {
  await expect(page.getByRole('button', { name: 'Sign Out' })).toBeVisible({ timeout: 15000 });
  await run('Authenticated workspace and overview data load', async () => {
    await expect(page.getByRole('heading', { name: 'Monitoring Overview' })).toBeVisible();
    await expect(page.getByText('Recent Check Activity')).toBeVisible();
  });
  await run('All authenticated navigation tabs load', async () => {
    for (const [tab, heading] of [['Monitors','Monitors'],['Incidents','Incidents'],['Status Pages','Public Status Pages'],['Settings','Settings'],['Overview','Monitoring Overview']]) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    }
  });

  await run('Monitor create, pause, resume, edit, details and delete', async () => {
    await page.getByRole('button', { name: 'Monitors', exact: true }).click();
    const name = `PW Monitor ${Date.now()}`;
    await page.getByRole('button', { name: 'Add Monitor' }).click();
    await page.locator('input[placeholder="e.g. Production Marketing Site"]').fill(name);
    await page.locator('input[placeholder="https://example.com/health"]').fill('https://example.com/');
    await page.getByRole('button', { name: 'Create Monitor' }).click();
    let row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toBeVisible({ timeout: 20000 });
    await row.getByTitle('Pause monitoring').click();
    await expect(row.getByTitle('Resume monitoring')).toBeVisible();
    await row.getByTitle('Resume monitoring').click();
    await expect(row.getByTitle('Pause monitoring')).toBeVisible();
    await row.getByTitle('Edit monitor').click();
    await page.locator('input[placeholder="e.g. Production Marketing Site"]').fill(`${name} Updated`);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    row = page.getByRole('row').filter({ hasText: `${name} Updated` });
    await expect(row).toBeVisible({ timeout: 20000 });
    await row.getByRole('button', { name: `${name} Updated` }).click();
    await expect(page.getByRole('heading', { name: `${name} Updated` })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run Check' })).toBeVisible();
    await page.getByRole('button', { name: 'All Monitors' }).click();
    row = page.getByRole('row').filter({ hasText: `${name} Updated` });
    await row.getByTitle('Delete monitor').click();
    await page.getByRole('button', { name: 'Delete Monitor' }).last().click();
    await expect(row).toHaveCount(0);
  });

  await run('Public status page create, publish, public view and delete', async () => {
    await page.getByRole('button', { name: 'Status Pages', exact: true }).click();
    const title = `PW Status ${Date.now()}`;
    await page.getByRole('button', { name: 'Create Status Page' }).click();
    await page.locator('input[placeholder="e.g. Acme Cloud Service Status"]').fill(title);
    await page.locator('input[placeholder="acme-status"]').fill(`pw-${Date.now()}`);
    await page.getByRole('button', { name: 'Save Status Page' }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 20000 });
    const card = page.locator('div.border').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).last();
    await expect(card.getByText('Published')).toBeVisible();
    await card.getByRole('button', { name: 'View Live' }).click();
    await expect(page.getByText('Monitored Services')).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('button', { name: 'Back to PulseMonitor' })).toBeVisible();
    await page.getByRole('button', { name: 'Back to PulseMonitor' }).click();
    await page.getByRole('button', { name: 'Status Pages', exact: true }).click();
    const savedCard = page.locator('div.border').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).last();
    await savedCard.getByTitle('Delete status page').click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
  });
} finally {
  console.log(JSON.stringify({ results, summary: { passed: results.filter(x => x.status === 'passed').length, failed: results.filter(x => x.status === 'failed').length } }, null, 2));
  await browser.close();
}
if (results.some(x => x.status === 'failed')) process.exitCode = 1;
