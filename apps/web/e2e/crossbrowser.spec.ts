import { expect, test } from '@playwright/test';
import { googleCallback } from '../../api/test/google-oauth-fixture.mjs';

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

test('continues with Google on desktop browsers and lands on the dashboard', async ({
  page,
  browserName,
}) => {
  test.setTimeout(180_000);
  const email = 'xb-' + browserName + '-' + Date.now() + '@example.test';
  await page.route('https://accounts.google.com/**', async (route) => {
    const callback = googleCallback(route.request().url(), { name: 'Cross ' + browserName, email });
    // WebKit cannot fulfill an intercepted navigation with a 302. The mock provider
    // makes an equivalent top-level navigation so the real callback still receives its cookies.
    await route.fulfill({
      contentType: 'text/html',
      body:
        '<!doctype html><script>location.replace(' +
        JSON.stringify(callback.toString()) +
        ')</script>',
    });
  });
  await page.goto('/sign-in');
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Your trips' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New trip' })).toBeVisible();
});
