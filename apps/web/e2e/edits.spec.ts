import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/** F01: describe a change in words, inspect the diff and checks, apply it as one revision. */
test('a described change is previewed, explained and applied on confirmation', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Describer');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'Add stop' }).click();
  await page.getByRole('radio', { name: 'Describe a change' }).click();
  await page
    .getByLabel('Describe the change')
    .fill('skip the rooftop cafe, add 45 min to Hawa Mahal and fly to the moon');
  await page.getByRole('button', { name: 'Preview changes' }).click();

  const proposal = page.getByRole('region', { name: 'Proposed changes' });
  await expect(proposal.getByText(/Remove “Rooftop café”/)).toBeVisible();
  await expect(proposal.getByText(/Make “Hawa Mahal” \d+ min \(was \d+\)/)).toBeVisible();
  await expect(proposal.getByText(/Not changed: “fly to the moon”/)).toBeVisible();
  await expect(proposal.getByText('Trip ends')).toBeVisible();
  // Nothing is saved until the traveler confirms.
  await expect(page.getByText(/revision 1/).locator('visible=true')).toBeVisible();
  await proposal.getByRole('button', { name: 'Apply 2 changes' }).click();
  await expect(page.getByText(/revision 2/).locator('visible=true')).toBeVisible();

  const head = await (
    await context.request.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)
  ).json();
  expect(head.document.events.some((e: { id: string }) => e.id === 'rooftop-cafe')).toBe(false);
  expect(head.revision.message).toMatch(/^Edit: skip the rooftop cafe/);
});
