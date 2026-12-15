import { expect, test, type Page } from '@playwright/test';
import { createSampleTrip, signUpVerified } from './helpers';

/** Phone journeys (Pixel 7 project): the guest simulator and Travel Mode at phone size. */

async function expectNoSideways(page: Page) {
  const { scroll, width } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: window.innerWidth,
  }));
  expect(scroll).toBeLessThanOrEqual(width + 1);
}

test('guest simulator on a phone: panels sheet, play/pause and a what-if', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/play/jaipur');
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  const hud = page.getByLabel('Simulation status');
  await expect(hud).toBeVisible();
  // The desktop side panel is hidden; the panels open as a sheet.
  await expect(page.getByRole('tab', { name: 'What if' })).toBeHidden();
  await expectNoSideways(page);

  const dock = page.getByLabel('Playback');
  const slider = page.getByRole('slider', { name: /^Trip time/ });
  const now = async () => Number(await slider.getAttribute('aria-valuenow'));
  const t0 = await now();
  await dock.getByRole('button', { name: 'Play', exact: true }).tap();
  await expect.poll(now).toBeGreaterThan(t0);
  await dock.getByRole('button', { name: 'Pause', exact: true }).tap();
  const paused = await now();
  await page.waitForTimeout(500);
  expect(await now()).toBe(paused);

  const panels = dock.getByRole('button', { name: 'Panels' });
  await expect(panels).toHaveAttribute('aria-expanded', 'false');
  await panels.tap();
  const sheet = page.getByRole('complementary', { name: 'Trip controls' });
  await expect(sheet).toBeVisible();
  await expect(panels).toHaveAttribute('aria-expanded', 'true');
  await sheet.getByRole('tab', { name: 'What if' }).tap();
  await sheet.getByLabel('A friend cancels').selectOption('guest-5');
  const late = sheet.getByRole('slider', { name: /starts late by/ });
  await late.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await expect(late).toHaveAttribute('aria-valuenow', '90');
  await expect(sheet.getByText(/Without changes: \d+ hard conflict/)).toBeVisible();
  const best = sheet.locator('article', { hasText: 'Smallest fix' });
  await expect(best).toContainText('Skip the rooftop café');
  await best.getByRole('button', { name: 'Apply in sandbox' }).tap();
  await expect(dock.getByText('Feasible')).toBeVisible();

  await sheet.getByRole('button', { name: 'Back to the map' }).tap();
  await expect(sheet).toBeHidden();
  await expect(panels).toHaveAttribute('aria-expanded', 'false');
  await expectNoSideways(page);
  expect(errors).toEqual([]);
});

test('travel mode at phone size: next stop, check in and expense are reachable', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Phone');
  const t = await createSampleTrip(context.request);
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('heading', { name: /Train New Delhi/ })).toBeVisible();
  await expectNoSideways(page);

  const checkIn = page.getByRole('button', { name: 'Check in' });
  await expect(checkIn).toBeInViewport();
  const box = (await checkIn.boundingBox())!;
  // Comfortable touch target.
  expect(box.height).toBeGreaterThanOrEqual(44);
  await checkIn.tap();

  await page.getByLabel('Amount').fill('120');
  await page.getByLabel('What for').fill('Auto to the fort');
  await page.getByRole('button', { name: 'Add', exact: true }).tap();
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });

  await expect
    .poll(async () => {
      const a = await (await context.request.get(`/api/v1/trips/${t.tripId}/actuals`)).json();
      return a.items.filter((x: { type: string }) => x.type === 'checkin').length;
    })
    .toBe(1);
  await expect
    .poll(async () => {
      const ex = await (await context.request.get(`/api/v1/trips/${t.tripId}/expenses`)).json();
      return ex.items.map((x: { amountMinor: number }) => x.amountMinor);
    })
    .toEqual([12000]);
  await expectNoSideways(page);
});
