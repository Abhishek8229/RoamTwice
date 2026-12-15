import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/** F09: a seeded stress run completes on the worker, counts reconcile, a rerun reproduces it, a failure replays, and a long run can be cancelled. */
test('stress testing is reproducible, explainable and cancellable', async ({ page, context }) => {
  test.setTimeout(150_000);
  await signUpVerified(context, 'Stresser');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'Stress' }).click();
  await page.getByLabel('Runs').fill('300');
  await page.getByLabel('Seed').fill('42');
  await page.getByLabel('Assumptions').selectOption('late-start-90');
  await page.getByRole('button', { name: /Run stress test on revision 1/ }).click();

  const results = page.getByRole('region', { name: 'Stress test results' });
  await expect(results.getByText('completed', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(results.getByText(/300\/300 runs · seed 42/)).toBeVisible();
  const allConstraints = await results
    .getByRole('row', { name: /Met all constraints/ })
    .locator('td')
    .last()
    .innerText();

  // Same seed and assumptions → identical counts.
  await page.getByRole('button', { name: /Run stress test on revision 1/ }).click();
  const list = async () =>
    (await (await context.request.get(`/api/v1/trips/${t.tripId}/stress`)).json()).items as {
      status: string;
      summary: { counts: unknown } | null;
    }[];
  await expect
    .poll(async () => (await list()).map((r) => r.status).join(','), { timeout: 60_000 })
    .toBe('completed,completed');
  const [a, b] = await list();
  expect(a!.summary!.counts).toEqual(b!.summary!.counts);
  await expect(
    results
      .getByRole('row', { name: /Met all constraints/ })
      .locator('td')
      .last(),
  ).toHaveText(allConstraints);

  // A failing run can be replayed in What if without touching the plan.
  await results.getByRole('button', { name: 'Replay an example failure' }).click();
  await expect(page.getByText(/Replaying failing run #\d+/)).toBeVisible();

  // A large run can be cancelled and frees the worker.
  await page.getByRole('tab', { name: 'Stress' }).click();
  await page.getByLabel('Runs').fill('5000');
  await page.getByLabel('Assumptions').selectOption('default');
  await page.getByLabel('Try the smallest repair in each failing run').check(); // slower runs
  await page.getByRole('button', { name: /Run stress test on revision 1/ }).click();
  await page.getByRole('button', { name: 'Cancel' }).click({ timeout: 30_000 });
  await expect
    .poll(
      async () =>
        (await (await context.request.get(`/api/v1/trips/${t.tripId}/stress`)).json()).items[0]
          .status,
      { timeout: 30_000 },
    )
    .toBe('cancelled');
});
