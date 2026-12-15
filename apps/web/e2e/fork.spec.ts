import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/**
 * F11: a stranger copies a public plan onto their own dates with a private origin and budget.
 * The copy is a new private trip: only they are on it, the days moved, and it asks for re-checks.
 */
test('forking a public plan moves it to new dates with private inputs and asks for re-checks', async ({
  browser,
}) => {
  const owner = await browser.newContext();
  await signUpVerified(owner, 'Sharer');
  const t = await (
    await owner.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  const head = await (
    await owner.request.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)
  ).json();
  const pub = await (
    await owner.request.post(`/api/v1/trips/${t.tripId}/publications`, {
      data: { revisionId: head.revision.id, region: 'Rajasthan', interests: ['culture'] },
    })
  ).json();
  const days = head.document.days.length as number;

  const stranger = await browser.newContext();
  const page = await stranger.newPage();
  await signUpVerified(stranger, 'Forker');
  await page.goto(`/p/${pub.slug}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('button', { name: 'Use as my starting point' }).click();
  const form = page.getByRole('form', { name: 'Copy this plan' });
  const start = new Date(Date.now() + 45 * 864e5).toISOString().slice(0, 10);
  const end = new Date(Date.parse(`${start}T00:00:00Z`) + (days - 1) * 864e5)
    .toISOString()
    .slice(0, 10);
  await form.getByLabel('Your first day').fill(start);
  await form.getByLabel('Where you start from (private)').fill('Pune');
  await form.getByLabel('Most you can spend (private, optional)').fill('12000');
  await form.getByRole('button', { name: 'Copy to my trips' }).click();
  await expect(page).toHaveURL(/\/trips\/[0-9a-f-]{36}$/);
  await expect(
    page.getByText(new RegExp(`Copied as your private plan for ${start}`)),
  ).toBeVisible();

  await page.getByRole('tab', { name: 'Group' }).click();
  const recheck = page.getByRole('region', { name: 'Re-check this copy' });
  await expect(recheck.getByText(`Dates: ${start} to ${end}.`, { exact: false })).toBeVisible();
  await expect(recheck.getByText(/are estimates copied from someone else/)).toBeVisible();
  await expect(page.getByLabel('Where you start (private)')).toHaveValue('Pune');
  await expect(page.getByLabel('Most you can spend (₹, everything included)')).toHaveValue('12000');
  // Only the forker is on the new trip.
  await expect(page.getByRole('heading', { name: 'Travelers (1)' })).toBeVisible();
  await owner.close();
  await stranger.close();
});
