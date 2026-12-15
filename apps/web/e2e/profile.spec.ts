import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/**
 * F08 acceptance: a saved walking limit becomes a visible constraint on a new trip, and a learned
 * post-trip suggestion is saved only when accepted (declining leaves the profile unchanged).
 */
test('profile limits shape new trips and post-trip suggestions need consent', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Profiler');
  await page.goto('/settings');
  await page.getByLabel(/Comfortable walking/i).fill('10');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText(/Preferences saved/)).toBeVisible();

  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  // The Sunday bazaar walk (15 min) exceeds 10 min, so the engine reports the profile limit on the new trip.
  const head = await (
    await context.request.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)
  ).json();
  expect(head.document.travelers[0].maxWalkMinPerDay).toBe(10);
  expect(
    head.evaluation.issues.some((i: { ruleId: string }) => i.ruleId === 'R-PREF-WALKING'),
  ).toBe(true);

  // Record a travel day: two stops done, two skipped, two late.
  const at = '2027-02-14T05:10:00.000Z';
  const cmd = (type: string, eventId: string, minutes?: number) => ({
    type,
    clientId: `${type}-${eventId}`,
    payload: { eventId, observedAt: at, ...(minutes ? { minutes } : {}) },
  });
  await context.request.post(`/api/v1/trips/${t.tripId}/sync`, {
    data: {
      commands: [
        cmd('actual.checkin', 'sat-amber'),
        cmd('actual.checkin', 'sat-sunset'),
        cmd('actual.skip', 'johari-bazaar'),
        cmd('actual.skip', 'rooftop-cafe'),
        cmd('actual.delay', 'sat-lunch', 30),
        cmd('actual.delay', 'hawa-mahal', 45),
      ],
    },
  });

  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('heading', { name: 'Learn from this trip' })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole('button', { name: 'Suggest profile updates' }).click();
  const list = page.getByRole('list', { name: 'Suggested preference updates' });
  await expect(list.getByText(/Pace: not set → relaxed/)).toBeVisible();
  await expect(list.getByText(/Daily slack: not set → 45 min\/day/)).toBeVisible();
  await list
    .getByRole('listitem')
    .filter({ hasText: 'Pace' })
    .getByRole('button', { name: 'No thanks' })
    .click();
  await expect(page.getByText('Dismissed. Your profile is unchanged.')).toBeVisible();
  await list
    .getByRole('listitem')
    .filter({ hasText: 'Daily slack' })
    .getByRole('button', { name: 'Save to profile' })
    .click();
  await expect(page.getByText('Saved to your profile. New trips will use it.')).toBeVisible();

  // Persisted across reload: only the accepted value is saved and nothing is pending.
  await page.goto('/settings');
  await page.reload();
  await expect(page.getByLabel('Daily slack (min)')).toHaveValue('45');
  await expect(page.getByLabel('Pace')).toHaveValue('');
  const me = await (await context.request.get('/api/v1/me')).json();
  expect(me.profile.preferences).toMatchObject({ maxWalkMinPerDay: 10, restMinPerDay: 45 });
  expect(me.profile.preferences.pace).toBeUndefined();
  await expect(page.getByText('Suggested from your trips')).toHaveCount(0);
});
