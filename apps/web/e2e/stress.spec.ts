import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/** F09: a small stress preview runs in a browser worker for guests, with a replayable failure. */
test('a guest stress preview runs in the browser and replays a failure', async ({ page }) => {
  await page.goto('/play/jaipur');
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'Stress' }).click();
  const preview = page.getByRole('region', { name: 'Quick stress preview' });
  await preview.getByLabel('Preview runs').fill('100');
  await preview.getByLabel('Preview assumptions').selectOption('late-start-90');
  await preview.getByRole('button', { name: 'Preview in this browser' }).click();
  const results = preview.getByLabel('Preview results');
  await expect(results.getByText(/100 runs · seed 42/)).toBeVisible({ timeout: 30_000 });
  // Without repairs, a 90-minute late start on the last day misses the train in every run.
  await expect(results.getByRole('row', { name: /Met all constraints/ })).toContainText('0/100');
  await expect(results.getByText('unknown here (budgets are private)')).toBeVisible();
  await results.getByRole('button', { name: 'Replay an example failure' }).click();
  await page.getByRole('tab', { name: 'What if' }).click();
  await expect(page.getByRole('button', { name: /Remove: .* starts 90 min late/ })).toBeVisible();
});

/** F09: two branches are stress-tested under the same seeded conditions and compared side by side. */
test('compares two versions under equivalent random conditions, with sensitivity', async ({
  page,
  context,
}) => {
  test.setTimeout(150_000);
  await signUpVerified(context, 'Comparer');
  const req = context.request;
  const t = await (
    await req.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByLabel('New alternative name').fill('Packed Sunday');
  await page.getByRole('button', { name: 'Branch', exact: true }).click();
  await expect(page.getByText(/Packed Sunday · revision 1/).locator('visible=true')).toBeVisible();
  const info = await (await req.get(`/api/v1/trips/${t.tripId}`)).json();
  const main = info.branches.find((b: { kind: string }) => b.kind === 'main');

  await page.getByRole('tab', { name: 'Stress' }).click();
  await page.getByLabel('Runs', { exact: true }).fill('200');
  await page.getByLabel('Seed', { exact: true }).fill('7');
  await page.getByRole('button', { name: /Run stress test on revision 1/ }).click();
  const results = page.getByRole('region', { name: 'Stress test results' });
  await expect(results.getByText('completed', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(results.getByText('Sensitivity to assumptions')).toBeVisible();

  const table = results.getByLabel('Compare branches under the same conditions');
  await expect(table.getByText('Seed 7, 200 runs')).toBeVisible();
  await table.getByRole('button', { name: `Run the same test on ${main.name}` }).click();
  const mainRow = table.getByRole('row', { name: new RegExp(`^${main.name}`) });
  await expect(mainRow.getByText(/\/200$/).first()).toBeVisible({ timeout: 60_000 });
  // Identical documents under identical draws give identical counts.
  const rowCounts = async (name: string) =>
    (
      await table
        .getByRole('row', { name: new RegExp(`^${name}`) })
        .locator('td')
        .allInnerTexts()
    ).slice(1);
  expect(await rowCounts(main.name)).toEqual(await rowCounts('Packed Sunday'));
  const runs = (await (await req.get(`/api/v1/trips/${t.tripId}/stress`)).json()).items as {
    branchId: string;
    config: { seed: number; runs: number };
  }[];
  expect(new Set(runs.map((r) => r.branchId)).size).toBe(2);
  expect(runs.every((r) => r.config.seed === 7 && r.config.runs === 200)).toBe(true);
});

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
  await page.getByLabel('Runs', { exact: true }).fill('300');
  await page.getByLabel('Seed', { exact: true }).fill('42');
  await page.getByRole('combobox', { name: /^Assumptions/ }).selectOption('late-start-90');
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
  await page.getByLabel('Runs', { exact: true }).fill('5000');
  await page.getByRole('combobox', { name: /^Assumptions/ }).selectOption('default');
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
