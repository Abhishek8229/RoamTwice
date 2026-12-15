import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/** F01: the group example and a solo trip each reach a validated, editable itinerary. */
test('the group comparison becomes a saved multi-origin trip', async ({ page, context }) => {
  await signUpVerified(context, 'Organiser');
  await page.goto('/discover');
  const first = page.getByRole('link', { name: /^Plan / }).first();
  await first.click();
  await expect(page.getByRole('heading', { name: /^Ways to do / })).toBeVisible({
    timeout: 20_000,
  });
  const options = page.getByRole('radiogroup', { name: 'Plan alternatives' }).getByRole('radio');
  await expect(options).toHaveCount(4);
  await expect(options.first()).toContainText('Checked: works');
  await options.filter({ hasText: 'Relaxed' }).click();
  await expect(page.getByRole('heading', { name: 'Relaxed, day by day' })).toBeVisible();
  await expect(page.getByText('Slow afternoon break').first()).toBeVisible();
  await page.getByRole('button', { name: 'Use this plan' }).click();
  await expect(page).toHaveURL(/\/trips\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { name: /: relaxed \d-day plan/ })).toBeVisible();
  await expect(page.getByText(/revision 1/).locator('visible=true')).toBeVisible();
  // All five friends are in the plan, each with their own journey on the timeline.
  for (const friend of ['Aditi', 'Rohan', 'Sana', 'Vikram', 'Neha'])
    await expect(page.getByRole('option', { name: `Follow ${friend}` })).toHaveCount(1);
});

test('a solo request with a date generates plans a guest can preview', async ({ page }) => {
  await page.goto(
    `/plan/new?prompt=${encodeURIComponent('Solo weekend trip to Jaipur, I love heritage and food')}`,
  );
  await expect(page.getByText('Generate Jaipur plans from real places')).toBeVisible({
    timeout: 20_000,
  });
  await page.getByLabel('First day (we never guess dates)').fill('2027-01-09');
  await page.getByRole('link', { name: 'Generate plans' }).click();
  await expect(page.getByRole('heading', { name: 'Ways to do Jaipur' })).toBeVisible({
    timeout: 20_000,
  });
  const preview = page.getByRole('list', { name: 'Itinerary preview' });
  await expect(
    preview.getByText(/Hawa Mahal|Amber|City Palace|Jantar Mantar/).first(),
  ).toBeVisible();
  await expect(page.getByText(/OpenStreetMap contributors/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in to use this plan' })).toBeVisible();
});
