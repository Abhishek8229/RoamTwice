import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/**
 * F10 settlement and account data: record a shared payment, see who owes whom, record the
 * settlement made outside the app, download the account export, then delete the trip as owner.
 */
test('payments settle up, the export downloads, and the owner can delete a trip', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Settler');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  const head = await (
    await context.request.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)
  ).json();
  const me = head.me.travelerId as string;
  const other = head.document.travelers.find((x: { id: string }) => x.id !== me);

  await page.goto(`/trips/${t.tripId}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'Money' }).click();
  await page.getByLabel('Amount (₹)').fill('1200');
  // Split only between me and one friend: they owe me ₹600.
  const split = page.getByRole('group', { name: 'Split equally between' });
  for (const box of await split.getByRole('checkbox').all()) await box.uncheck({ force: true });
  await split
    .getByText(head.document.travelers.find((x: { id: string }) => x.id === me).name)
    .click();
  await split.getByText(other.name).click();
  await page.getByLabel('Note').fill('Dinner');
  await page.getByRole('button', { name: 'Add payment' }).click();

  const owes = page.getByRole('listitem').filter({ hasText: `${other.name} →` });
  await expect(owes).toContainText('₹600');
  await owes.getByRole('button', { name: 'Mark settled' }).click();
  await expect(page.getByText('Everyone is settled up.')).toBeVisible();
  const ex = await (await context.request.get(`/api/v1/trips/${t.tripId}/expenses`)).json();
  expect(ex.items.map((e: { kind: string }) => e.kind).sort()).toEqual(['payment', 'settlement']);

  // Account export downloads as a file that includes this trip.
  await page.goto('/settings');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download my data (JSON)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('roamtwice-export.json');
  const data = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(JSON.stringify(data)).toContain(t.tripId);

  // Deleting needs the exact title typed.
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Delete Jaipur weekend' }).click();
  const confirm = page.getByLabel(/to delete it for everyone/);
  await confirm.fill('Jaipur');
  await expect(page.getByRole('button', { name: 'Delete forever' })).toBeDisabled();
  await confirm.fill('Jaipur weekend');
  await page.getByRole('button', { name: 'Delete forever' }).click();
  await expect(page.getByText('Deleted “Jaipur weekend”.', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Jaipur weekend' })).toHaveCount(0);
  expect((await context.request.get(`/api/v1/trips/${t.tripId}`)).status()).toBe(404);
});
