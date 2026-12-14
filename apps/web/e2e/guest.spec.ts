import { expect, test } from '@playwright/test';

/**
 * Journey: "Guest in under two minutes" (Section 16). No sign-in, no dead end, no payment.
 * Start the sample, advance to a stop, withdraw a friend, add a 90-minute delay, preview a fix,
 * lock the café, compare and undo.
 */
test('guest plays the Jaipur sample, disrupts it, repairs it and undoes', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const started = Date.now();

  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Live your trip/i })).toBeVisible();
  await page.getByRole('button', { name: 'Try a simulation' }).click();
  await expect(page).toHaveURL(/\/play\/jaipur/);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await expect(page.getByText('Sample', { exact: true }).locator('visible=true')).toBeVisible();

  // Advance to a stop via the itinerary (keyboard-accessible alternative to the map).
  await page.getByRole('tab', { name: 'Itinerary' }).click();
  await page
    .getByRole('button', { name: /Hawa Mahal/ })
    .first()
    .click();
  await expect(page.getByLabel('Simulation status')).toContainText('Hawa Mahal');

  // Withdraw a friend and add a 90-minute late start.
  await page.getByRole('tab', { name: 'What if' }).click();
  await page.getByLabel('A friend cancels').selectOption('guest-5');
  const slider = page.getByRole('slider', { name: /starts late by/ });
  await slider.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await expect(page.getByText(/Without changes: \d+ hard conflict/)).toBeVisible();
  await expect(
    page.getByText(/missed by 30 min \(station target missed by 75 min\)/).first(),
  ).toBeVisible();

  // Smallest fix: skip the café → ₹7,800 each, 17:30.
  const best = page.locator('article', { hasText: 'Smallest fix' });
  await expect(best).toContainText('Skip the rooftop café');
  await expect(best).toContainText('₹7,800');
  await best.getByRole('button', { name: 'Preview on map' }).click();
  await expect(page.getByText('Previewing repair')).toBeVisible();

  // Lock the café: recommendation changes to three time/money changes with exactly 45 min buffer.
  await page.getByRole('tab', { name: 'Itinerary' }).click();
  await page.getByRole('button', { name: 'Protect Rooftop café from repairs' }).click();
  await page.getByRole('tab', { name: 'What if' }).click();
  await expect(best).toContainText('Switch to the ₹9,600 stay');
  await expect(best).toContainText('Shorten Johari Bazaar by 60 min');
  await expect(best).toContainText('Shorten lunch by 15 min');
  await expect(best).toContainText('₹7,700');
  await expect(best).toContainText('45 min');

  // Apply in the sandbox, then undo back to the exact disrupted state.
  await best.getByRole('button', { name: 'Apply in sandbox' }).click();
  await expect(page.getByLabel('Playback').getByText('Feasible')).toBeVisible();
  await page.getByLabel('Playback').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByLabel('Playback').getByText(/conflicts?$/)).toBeVisible();
  // Reset restores the original plan.
  await page.getByRole('button', { name: 'Reset to the original plan' }).click();
  await expect(page.getByLabel('Playback').getByText('Feasible')).toBeVisible();

  expect(errors).toEqual([]);
  expect(Date.now() - started).toBeLessThan(120_000);
});

test('the impossible case does not claim success', async ({ page }) => {
  await page.goto('/play/jaipur');
  await page.getByRole('tab', { name: 'Itinerary' }).click();
  await page.getByRole('button', { name: 'Protect Rooftop café from repairs' }).click();
  await page.getByRole('tab', { name: 'What if' }).click();
  await page.getByLabel('A friend cancels').selectOption('guest-5');
  const slider = page.getByRole('slider', { name: /starts late by/ });
  await slider.focus();
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowRight');
  await expect(page.getByText('No permitted repair meets every hard requirement.')).toBeVisible();
  await expect(page.getByText(/earliest arrival 18:15/)).toBeVisible();
  await expect(
    page.getByText(
      'Starting 30 minutes earlier would restore the required buffer with the time cuts.',
    ),
  ).toBeVisible();
  await expect(page.locator('article', { hasText: 'Smallest fix' })).toHaveCount(0);
});
