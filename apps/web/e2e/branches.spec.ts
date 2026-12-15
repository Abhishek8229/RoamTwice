import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/** F07: branch an alternative, change it, compare side by side, merge it back; both histories stay. */
test('an alternative plan can be compared and merged without losing history', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Brancher');
  const req = context.request;
  const t = await (
    await req.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByLabel('New alternative name').fill('Slow Sunday');
  await page.getByRole('button', { name: 'Branch', exact: true }).click();
  // Branching opens the new alternative.
  await expect(page.getByText(/Slow Sunday · revision 1/).locator('visible=true')).toBeVisible();

  // Change the alternative: a longer visit to Hawa Mahal.
  const info = await (await req.get(`/api/v1/trips/${t.tripId}`)).json();
  const alt = info.branches.find((b: { name: string }) => b.name === 'Slow Sunday');
  const altHead = await (await req.get(`/api/v1/trips/${t.tripId}/branches/${alt.id}`)).json();
  const before = altHead.document.events.find((e: { id: string }) => e.id === 'hawa-mahal');
  const edit = await req.post(`/api/v1/trips/${t.tripId}/branches/${alt.id}/revisions`, {
    data: {
      baseRevision: altHead.revision.number,
      message: 'Longer at Hawa Mahal',
      commands: [
        {
          type: 'event.update',
          eventId: 'hawa-mahal',
          patch: { durationMin: before.durationMin + 30 },
        },
      ],
    },
  });
  expect(edit.ok()).toBe(true);

  await page.reload();
  await page.getByRole('tab', { name: 'History' }).click();
  await page.getByRole('link', { name: 'Compare and merge' }).click();
  await expect(page).toHaveURL(/\/compare\?a=.*&b=/);
  await expect(page.getByRole('heading', { name: 'What differs' })).toBeVisible();
  await expect(page.getByText(/Hawa Mahal/).first()).toBeVisible();
  await expect(
    page.getByRole('heading', { name: /Bring changes from .Slow Sunday./ }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  // After the merge nothing is left to bring over.
  await expect(page.getByText(/No conflicts\. 0 change\(s\) will be applied/)).toBeVisible();

  const main = info.branches.find((b: { kind: string }) => b.kind === 'main');
  const merged = await (await req.get(`/api/v1/trips/${t.tripId}/branches/${main.id}`)).json();
  expect(
    merged.document.events.find((e: { id: string }) => e.id === 'hawa-mahal').durationMin,
  ).toBe(before.durationMin + 30);
  // The alternative still exists with its own head.
  const after = await (await req.get(`/api/v1/trips/${t.tripId}`)).json();
  expect(after.branches.some((b: { name: string }) => b.name === 'Slow Sunday')).toBe(true);
});
