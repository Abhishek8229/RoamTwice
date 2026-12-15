import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/** F10: download, go offline, record a check-in and an expense, reconnect twice, no duplicates. */
test('travel mode works through network loss without duplicating payments', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Traveler');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('heading', { name: /Train New Delhi/ })).toBeVisible();

  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeVisible();
  await page.getByRole('button', { name: 'Check in' }).click();
  await page.getByLabel('Amount').fill('300');
  await page.getByLabel('What for').fill('Chai and samosa');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('waiting to sync')).toHaveCount(2);

  // Reconnect: both commands apply once.
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  // Reconnect again (simulated flap) and reload: still exactly one payment on the server.
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  const ex = await (await context.request.get(`/api/v1/trips/${t.tripId}/expenses`)).json();
  expect(ex.items).toHaveLength(1);
  expect(ex.items[0].amountMinor).toBe(30000);
  const actuals = await (await context.request.get(`/api/v1/trips/${t.tripId}/actuals`)).json();
  expect(actuals.items.filter((a: { type: string }) => a.type === 'checkin')).toHaveLength(1);
});

test('signing out purges the offline copy', async ({ page, context }) => {
  await signUpVerified(context, 'Purger');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  const before = await page.evaluate(
    async () =>
      (await indexedDB.databases()).some((d) => d.name === 'roamtwice') &&
      new Promise<number>((res) => {
        const r = indexedDB.open('roamtwice');
        r.onsuccess = () => {
          const tx = r.result.transaction('packs');
          const c = tx.objectStore('packs').count();
          c.onsuccess = () => res(c.result);
        };
      }),
  );
  expect(before).toBe(1);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/');
  const after = await page.evaluate(
    () =>
      new Promise<number>((res) => {
        const r = indexedDB.open('roamtwice');
        r.onsuccess = () => {
          const tx = r.result.transaction('packs');
          const c = tx.objectStore('packs').count();
          c.onsuccess = () => res(c.result);
        };
      }),
  );
  expect(after).toBe(0);
});
