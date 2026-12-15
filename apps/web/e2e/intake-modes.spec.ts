import { expect, test, type Page } from '@playwright/test';

/**
 * F01 discovery modes as a guest, on the synthetic sample corridors (Thu 11 – Mon 15 Feb 2027):
 * reverse budgeting, a fixed available-time window and a seeded surprise that obeys the same rules.
 */
const BUDGET_PROMPT = 'Two friends from Delhi, we have ₹5,000 each. Where can we go?';
const WINDOW_PROMPT = 'From Delhi, I have Saturday 9am to Sunday 8pm. Where can I go?';
const NARROW_PROMPT = 'From Delhi, I have Saturday 9am to Saturday 6pm';

const discoverUrl = (prompt: string, extra = '') =>
  `/discover?prompt=${encodeURIComponent(prompt)}${extra}`;

/** Top-level destination cards (not the reason bullets nested inside them). */
const cards = (page: Page) =>
  page.getByRole('list', { name: 'Destinations' }).locator(':scope > li');
const card = (page: Page, name: string) =>
  cards(page).filter({ has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) });

test('reverse budgeting ranks confirmed fits and never calls unknown fares a fit', async ({
  page,
}) => {
  await page.goto(`/plan/new?prompt=${encodeURIComponent(BUDGET_PROMPT)}`);
  await expect(page.getByRole('heading', { name: 'Here’s what we understood' })).toBeVisible();
  await expect(page.getByText('rank by what fits', { exact: true })).toBeVisible();
  await expect(page.getByText('₹5,000 each', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Compare destinations for the group' }).click();

  await expect(page.getByRole('heading', { name: 'Rules every option must pass' })).toBeVisible();
  await expect(page.getByText(/Budget first: ₹5,000 each/)).toBeVisible();
  await expect(page.getByText(/unknown costs cannot pass/)).toBeVisible();

  // Only the confirmed fit is ranked first; the order is fits → can't confirm → over.
  await expect(cards(page).first().getByRole('heading', { level: 3 })).toHaveText(/^Rishikesh/);
  const rishikesh = card(page, 'Rishikesh');
  await expect(rishikesh.getByText('Fits your budget', { exact: true })).toBeVisible();
  await expect(
    rishikesh.getByText('Fits ₹5,000 each: ₹4,420 per person door to door', { exact: false }),
  ).toBeVisible();

  const agra = card(page, 'Agra');
  await expect(agra.getByText('Can’t confirm it fits', { exact: true })).toBeVisible();
  await expect(agra.getByText('Fits your budget', { exact: true })).toHaveCount(0);
  await expect(agra.getByText(/not in the data: train fare New Delhi → Agra Cantt/)).toBeVisible();
  // Unknown costs are shown as unknown, never as ₹0.
  await expect(agra.getByText('Unknown', { exact: true }).first()).toBeVisible();
  await expect(agra.getByText('₹0', { exact: true })).toHaveCount(0);

  const mussoorie = card(page, 'Mussoorie');
  await expect(mussoorie.getByText('Over budget', { exact: true })).toBeVisible();
  await expect(mussoorie.getByText(/Over ₹5,000 each by ₹2,100/)).toBeVisible();
  await expect(mussoorie.getByText(/Fits with a budget of ₹7,100 each/)).toBeVisible();
});

test('a fixed available-time window keeps only journeys that fit and shows usable time', async ({
  page,
}) => {
  await page.goto(`/plan/new?prompt=${encodeURIComponent(WINDOW_PROMPT)}`);
  await expect(page.getByText('Sat 09:00 → Sun 20:00 · 35 h', { exact: true })).toBeVisible();
  await expect(page.getByText('Which Saturday do you mean?')).toBeVisible();
  await page.getByRole('link', { name: 'Find where I can go' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Where can you go?' })).toBeVisible();
  await expect(page.getByText(/Free Sat, 13 Feb, 09:00 → Sun, 14 Feb, 20:00/)).toBeVisible();
  await expect(page.getByText(/From “Saturday 9am to Sunday 8pm”/)).toBeVisible();
  await expect(page.getByText(/sample corridors cover Thu 11 – Mon 15 Feb 2027/)).toBeVisible();

  const rishikesh = card(page, 'Rishikesh');
  await expect(
    rishikesh.getByText(
      '16 h 15 min at Rishikesh of your 35 h window; up to 12 h 45 min travelling',
      {
        exact: false,
      },
    ),
  ).toBeVisible();
  await expect(rishikesh.getByText('Usable there', { exact: true })).toBeVisible();
  await expect(rishikesh.getByRole('link', { name: 'Plan Rishikesh' })).toHaveAttribute(
    'href',
    /start=2027-02-13&days=2/,
  );
  await expect(
    card(page, 'Agra').getByText(/28 h 10 min at Agra of your 35 h window/),
  ).toBeVisible();

  // Outside the window: the reason and a checked, actionable fix.
  const mussoorie = card(page, 'Mussoorie');
  await expect(
    mussoorie.getByText('You (Delhi) cannot get back before their deadline'),
  ).toBeVisible();
  await expect(
    mussoorie.getByText(/To make it work: Works if you can be back by Sun, 22:45/),
  ).toBeVisible();
  await expect(mussoorie.getByRole('link', { name: /^Plan / })).toHaveCount(0);
  await expect(
    card(page, 'Kasol').getByText(/Every way there leaves before You \(Delhi\) is free/),
  ).toBeVisible();
});

test('“two days from Friday evening” is read with its assumptions shown', async ({ page }) => {
  await page.goto(
    `/plan/new?prompt=${encodeURIComponent('From Delhi, two days from Friday evening')}`,
  );
  await expect(page.getByText('Fri 18:00 → Sun 18:00 · 48 h', { exact: true })).toBeVisible();
  const assumptions = page.getByRole('list', { name: 'Assumptions' });
  await expect(assumptions.getByText('Assumed: “Friday evening” read as 18:00')).toBeVisible();
  await expect(assumptions.getByText('Assumed: “two days” read as 48 hours')).toBeVisible();
});

test('surprise me is seeded, reproducible and re-rolls only among feasible destinations', async ({
  page,
}) => {
  await page.goto(discoverUrl(WINDOW_PROMPT));
  const start = page.getByRole('button', { name: 'Surprise me' });
  await expect(start).toBeVisible();
  // Keyboard operable.
  await start.focus();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/[?&]surprise=\d+/);
  const seed = new URL(page.url()).searchParams.get('surprise')!;
  const pick = page.getByTestId('surprise-pick');
  await expect(pick).toHaveText(/^(Agra|Rishikesh)$/);
  const first = (await pick.textContent())!;
  await expect(
    page.getByText(`Seed ${seed} picked ${first} from 2 destinations that pass every rule.`),
  ).toBeVisible();
  await expect(card(page, first).getByText('Surprise pick', { exact: true })).toBeVisible();

  // The seed in the URL reproduces the same pick after a refresh.
  await page.reload();
  await expect(page.getByTestId('surprise-pick')).toHaveText(first);
  await expect(page).toHaveURL(new RegExp(`surprise=${seed}(&|$)`));

  // Re-roll moves to the next seed that picks the other feasible destination.
  await page.getByRole('button', { name: 'Re-roll' }).click();
  await expect(page).not.toHaveURL(new RegExp(`surprise=${seed}(&|$)`));
  await expect(page.getByTestId('surprise-pick')).toHaveText(
    first === 'Agra' ? 'Rishikesh' : 'Agra',
  );

  await page.getByRole('button', { name: 'Clear surprise' }).click();
  await expect(page).not.toHaveURL(/surprise=/);
  await expect(page.getByRole('button', { name: 'Surprise me' })).toBeVisible();
});

test('a budget surprise never picks a destination it cannot confirm fits', async ({ page }) => {
  await page.goto(`/plan/new?prompt=${encodeURIComponent(BUDGET_PROMPT)}`);
  await page.getByRole('link', { name: /^Surprise me/ }).click();
  await expect(page).toHaveURL(/[?&]surprise=\d+/);
  await expect(page.getByTestId('surprise-pick')).toHaveText('Rishikesh');
  await expect(page.getByText(/the only destination that passes every rule/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Re-roll' })).toBeDisabled();
  // Other seeds give the same answer: Agra (unknown costs) and the over-budget places are never eligible.
  for (const s of [1, 2, 3, 77, 4242]) {
    await page.goto(discoverUrl(BUDGET_PROMPT, `&surprise=${s}`));
    await expect(page.getByTestId('surprise-pick')).toHaveText('Rishikesh');
  }
});

test('when nothing fits, surprise explains why and what to change', async ({ page }) => {
  await page.goto(discoverUrl(NARROW_PROMPT, '&surprise=9'));
  await expect(page.getByText('Nothing passes every rule', { exact: true })).toBeVisible();
  await expect(page.getByTestId('surprise-pick')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Re-roll' })).toHaveCount(0);
  const surprise = page.getByRole('region', { name: 'Surprise me' });
  await expect(
    surprise.getByText(
      'Works if you can be back by Sun, 15:00 (the earliest listed return that fits)',
    ),
  ).toBeVisible();
  await expect(surprise.getByText(/Works if you are free from Thu, 19:30/)).toBeVisible();
  await expect(surprise.getByText('Seed 9', { exact: false })).toBeVisible();
});
