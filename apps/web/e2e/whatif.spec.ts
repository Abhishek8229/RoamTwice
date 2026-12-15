import { expect, test } from '@playwright/test';

/**
 * F03: the remaining disruption types in the guest sandbox: waking late on a chosen day, a stop
 * that takes longer, and adding an experience. Each shows as an active assumption, and an
 * addition that breaks the plan gets a repair instead of a false success.
 */
test('late start on any day, a longer stop and an added experience can be tried and repaired', async ({
  page,
}) => {
  await page.goto('/play/jaipur');
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('tab', { name: 'What if' }).click();

  // Waking late on the first day.
  const day = page.getByLabel('Day that starts late');
  const first = (await day.locator('option').first().textContent())!;
  await day.selectOption({ index: 0 });
  const late = page.getByRole('slider', { name: `${first} starts late by` });
  await late.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(
    page.getByRole('button', { name: `Remove: ${first} starts 30 min late` }),
  ).toBeVisible();

  // A stop that takes longer.
  await page.getByLabel('A stop takes longer').selectOption({ label: 'Hawa Mahal' });
  const longer = page.getByRole('slider', { name: 'Hawa Mahal runs longer by' });
  await longer.focus();
  await page.keyboard.press('ArrowRight');
  await expect(
    page.getByRole('button', { name: 'Remove: Hawa Mahal runs 15 min late' }),
  ).toBeVisible();

  // Adding a long experience breaks the train home; the repair search offers a fix.
  const add = page.getByRole('form', { name: 'Add an experience' });
  await add.getByLabel('What').fill('Long cooking class');
  await add.getByLabel('After').selectOption({ label: 'Hawa Mahal' });
  const dur = add.getByRole('slider', { name: 'For' });
  await dur.focus();
  await page.keyboard.press('End');
  await add.getByRole('button', { name: 'Try it' }).click();
  await expect(
    page.getByRole('button', {
      name: 'Remove: Add Long cooking class after Hawa Mahal (240 min)',
    }),
  ).toBeVisible();
  await expect(page.getByText(/Without changes: \d+ hard conflict/)).toBeVisible();
  await expect(page.locator('article', { hasText: 'Smallest fix' })).toBeVisible();

  // Removing the addition clears that assumption only.
  await add.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('button', { name: /Remove: Add Long cooking class/ })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: `Remove: ${first} starts 30 min late` }),
  ).toBeVisible();
});
