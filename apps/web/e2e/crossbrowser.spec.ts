import { expect, test } from '@playwright/test';
import { verificationLink } from './helpers';

/**
 * Cross-browser smoke (Chromium, Firefox, WebKit): the landing page, the guest simulator with one
 * what-if, and sign-up through to the dashboard.
 */

test('landing shows the globe or its list fallback, and the list opens the sample', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Live your trip/i })).toBeVisible();
  // Either the 3D globe mounted, or the page says it is unavailable and points to the list.
  await expect(
    page
      .getByRole('application', { name: /Interactive globe/ })
      .or(page.getByText(/The 3D globe is unavailable on this device/)),
  ).toBeVisible();
  const list = page.getByRole('region', { name: 'Explore on the globe' });
  await list.getByRole('button', { name: /^Jaipur sample/ }).click();
  await list.getByRole('link', { name: /Play the weekend/ }).click();
  await expect(page).toHaveURL(/\/play\/jaipur/);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('guest what-if: a late start changes the plan', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/play/jaipur');
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  const dock = page.getByLabel('Playback');
  await expect(dock.getByText('Feasible')).toBeVisible();

  await page.getByRole('tab', { name: 'What if' }).click();
  await page.getByLabel('A friend cancels').selectOption('guest-5');
  const slider = page.getByRole('slider', { name: /starts late by/ });
  await slider.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuenow', '90');
  await expect(page.getByText(/Without changes: \d+ hard conflict/)).toBeVisible();
  await expect(dock.getByText(/\d+ conflicts?$/)).toBeVisible();
  await expect(page.locator('article', { hasText: 'Smallest fix' })).toContainText(
    'Skip the rooftop café',
  );
  expect(errors).toEqual([]);
});

test('sign up, verify by email and land on the dashboard', async ({ page, browserName }) => {
  test.setTimeout(180_000);
  const email = `xb-${browserName}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@example.test`;
  await page.goto('/sign-up');
  await page.getByLabel('Your name').fill(`Cross ${browserName}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct-horse-battery-staple');
  // Auth is rate limited per IP and every test shares 127.0.0.1: wait out a limit and resubmit.
  const sent = page.getByRole('heading', { name: 'Check your email' });
  const limited = page.getByRole('alert').filter({ hasText: /too many|rate/i });
  for (let i = 0; ; i++) {
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(sent.or(limited)).toBeVisible();
    if (await sent.isVisible()) break;
    expect(i, 'still rate limited after several minutes').toBeLessThan(6);
    await page.waitForTimeout(15_000);
  }
  await expect(sent).toBeVisible();

  const link = await verificationLink(page.request, email);
  // The verification link is an auth endpoint too; wait out a rate limit like `politely` does.
  for (let i = 0; ; i++) {
    const res = await page.goto(link);
    if (res?.status() !== 429) break;
    expect(i, 'verification still rate limited').toBeLessThan(6);
    const hint = Number(res.headers()['x-retry-after'] ?? res.headers()['retry-after'] ?? 10);
    await page.waitForTimeout((Math.min(Math.max(hint, 1), 30) + 0.5) * 1000);
  }
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Your trips' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New trip' })).toBeVisible();
});
