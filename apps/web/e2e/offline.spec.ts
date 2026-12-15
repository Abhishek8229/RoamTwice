import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/**
 * F10: with the production service worker, Travel Mode reopens from a full page reload while the
 * device is offline, shows the saved plan honestly as offline, and queues a check-in for later.
 */
test('travel mode reopens after an offline reload', async ({ page, context }) => {
  await signUpVerified(context, 'Reloader');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  // The page reports when everything it needs is in the offline caches.
  await expect(page.getByText(/ready offline/)).toBeVisible({ timeout: 30_000 });
  // Wait until the service worker controls the page, then load once more so this page is cached.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r));
  });
  await page.reload();
  await expect(page.getByText(/ready offline/)).toBeVisible({ timeout: 30_000 });

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeVisible();
  await expect(page.getByText('Your itinerary')).toBeVisible();
  await page.getByRole('button', { name: 'Check in' }).click();
  await expect(page.getByText('waiting to sync')).toHaveCount(1);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  const actuals = await (await context.request.get(`/api/v1/trips/${t.tripId}/actuals`)).json();
  expect(actuals.items.filter((a: { type: string }) => a.type === 'checkin')).toHaveLength(1);
});
