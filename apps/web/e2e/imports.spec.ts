import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

const CONFIRMATION = `IRCTC e-ticket
PNR: 4521789630   Train 12916 Ashram Express   Coach B1
Journey date: 14 Feb 2027   Dep 15:50   Journey time 5h 10m
3 Passengers   Total fare Rs. 2,355.00`;

/**
 * F01 imported booking: paste a confirmation, review proposed fields, confirm money/date/people,
 * add it as a fixed booking; the reference stays private; a second import of the same reference is
 * flagged as a duplicate; the original file can be deleted.
 */
test('an imported booking becomes a confirmed, editable fixed departure', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Importer');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'Add stop' }).click();
  await page.getByRole('radio', { name: 'Import a booking' }).click();
  await page.getByLabel('…or paste the confirmation text').fill(CONFIRMATION);
  await page.getByRole('button', { name: 'Read pasted text' }).click();

  // Proposed values are pre-filled but not trusted.
  const form = page.getByRole('form', { name: 'Review imported booking' });
  await expect(form.getByLabel('Departs')).toHaveValue('15:50');
  await expect(form.getByLabel('Duration (min)')).toHaveValue('310');
  await expect(form.getByLabel('Mode')).toHaveValue('train');
  await expect(form.getByLabel('Day')).toHaveValue('sunday');
  await expect(form.getByLabel('Total for everyone (₹)')).toHaveValue('2355.00');
  const add = form.getByRole('button', { name: 'Add booking to plan' });
  await expect(add).toBeDisabled();
  await form.getByLabel('From', { exact: true }).selectOption({ label: 'Jaipur Junction' });
  await form.getByLabel('To', { exact: true }).selectOption({ label: 'New Delhi station' });
  await form.getByLabel('I checked the date and departure time against the booking').check();
  await form.getByLabel('These are the people on the booking').check();
  await expect(add).toBeDisabled();
  await form.getByLabel('The amount matches what was paid').check();
  await expect(add).toBeEnabled();
  await add.click();
  await expect(page.getByText(/revision 2/).locator('visible=true')).toBeVisible();

  const head = await (
    await context.request.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)
  ).json();
  const ev = head.document.events.find((e: { title: string }) =>
    e.title.startsWith('Booked train'),
  );
  expect(ev).toMatchObject({ fixedStart: '15:50', durationMin: 310, mode: 'train' });
  expect(ev.attendees).toHaveLength(3);
  const charge = head.document.charges.find((c: { eventId?: string }) => c.eventId === ev.id);
  expect(charge).toMatchObject({ status: 'booked', amount: { amountMinor: 235500 } });
  // The booking reference never enters the shared plan.
  expect(JSON.stringify(head)).not.toContain('4521789630');

  // Importing the same confirmation again is flagged and needs an explicit override.
  await page.getByRole('button', { name: 'Read pasted text' }).waitFor();
  await page.getByLabel('…or paste the confirmation text').fill(CONFIRMATION);
  await page.getByRole('button', { name: 'Read pasted text' }).click();
  await expect(page.getByText('Possible duplicate')).toBeVisible();
  await form.getByRole('button', { name: 'Discard and delete file' }).click();
  await expect(page.getByText('Original file deleted.')).toBeVisible();
  const uploads = await (await context.request.get(`/api/v1/trips/${t.tripId}/uploads`)).json();
  expect(uploads.items).toHaveLength(1);
});
