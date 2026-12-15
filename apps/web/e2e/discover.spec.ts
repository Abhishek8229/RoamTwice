import { expect, test } from '@playwright/test';

const PROMPT =
  'Five college friends want four days in February. Three start in Delhi, one in Lucknow and one in Jaipur. We have ₹8,000 each. We want mountains, adventure, good food and somewhere peaceful. Everyone must be back for Monday morning classes. One person wants to avoid overnight buses.';

/**
 * F01 + F05 as a guest: the group example is interpreted with spans and questions, the answers
 * change the comparison, and the ranking explains why one destination wins.
 */
test('group intake answers flow into an explained destination comparison', async ({ page }) => {
  await page.goto(`/plan/new?prompt=${encodeURIComponent(PROMPT)}`);
  await expect(page.getByRole('heading', { name: 'Here’s what we understood' })).toBeVisible();
  await expect(page.getByText('Delhi × 3', { exact: true })).toBeVisible();
  await expect(page.getByText('₹8,000 each', { exact: true })).toBeVisible();

  await page.getByLabel('Latest arrival home').fill('09:00');
  await page.getByRole('button', { name: 'Preference', exact: true }).click();
  await page.getByRole('button', { name: 'Everything (door to door)' }).click();
  await page.getByRole('link', { name: 'Compare destinations for the group' }).click();

  await expect(page).toHaveURL(/returnBy=09%3A00/);
  await expect(page.getByText(/From your answers: everyone home by 09:00/)).toBeVisible();
  await expect(page.getByText(/avoiding overnight travel is a preference/)).toBeVisible();
  const first = page
    .getByRole('listitem')
    .filter({ has: page.locator('h3') })
    .first();
  await expect(first.locator('h3')).toBeVisible();
  await expect(first.getByText('Together', { exact: true })).toBeVisible();
  // The linked map shows the corridors (or says plainly that it cannot) and each result can focus it.
  await expect(
    page.getByText(/Straight lines from each origin city, not routes|The map is unavailable here/),
  ).toBeVisible({ timeout: 20_000 });
  await first.getByRole('button', { name: 'Show on map' }).click();

  // Switching the objective re-ranks with the same facts.
  await page.getByLabel('Rank by').selectOption({ index: 1 });
  await expect(first.locator('h3')).toBeVisible();

  // An earlier deadline for one traveler is an explicit what-if, not a silent change.
  await page.getByLabel(/must be home by/).check();
  await expect(page.locator('.text-saffron', { hasText: 'Sun' }).first()).toBeVisible();
});

test('an unsupported origin explains the coverage gap and offers a way forward', async ({
  page,
}) => {
  await page.goto(
    `/discover?prompt=${encodeURIComponent('Two friends from Kochi want a weekend in the hills')}`,
  );
  await expect(page.getByText(/does not cover Kochi yet/)).toBeVisible();
  await page.getByRole('link', { name: 'Try the sample group' }).click();
  await expect(page.getByText('Travelers and limits')).toBeVisible();
});
