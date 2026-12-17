import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

test('organizer copies the sample, repairs a disruption on the server and restores history', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Organizer');
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Your trips' })).toBeVisible();
  await page.getByRole('button', { name: 'New trip' }).click();
  await page.getByRole('button', { name: 'Copy the Jaipur sample' }).click();
  await expect(page).toHaveURL(/\/trips\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await expect(page.getByText(/revision 1/).locator('visible=true')).toBeVisible();

  // Server-side what-if: the server knows nobody's budget yet, so only time levers matter.
  await page.getByRole('tab', { name: 'What if' }).click();
  const slider = page.getByRole('slider', { name: /starts late by/ });
  await slider.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  const best = page.locator('article', { hasText: 'Smallest fix' });
  await expect(best).toContainText('Skip the rooftop café');
  await best.getByRole('button', { name: 'Apply to plan' }).click();
  await expect(page.getByText(/revision 2/).locator('visible=true')).toBeVisible();

  // History: restore revision 1 as revision 3 (nothing is deleted).
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByText('Applied repair: skip-cafe')).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page
    .getByRole('listitem')
    .filter({ hasText: 'r1' })
    .getByRole('button', { name: 'Restore' })
    .click();
  await expect(page.getByText(/revision 3/).locator('visible=true')).toBeVisible();
  await page.reload();
  await expect(page.getByText(/revision 3/).locator('visible=true')).toBeVisible();
});

test('a second traveler joins by invite, sees live updates, and loses access when removed', async ({
  browser,
}) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  await signUpVerified(a, 'Host');
  const created = await (
    await a.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await pa.goto(`/trips/${created.tripId}`);
  await expect(pa.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await pa.getByRole('tab', { name: 'Group' }).click();
  await pa.getByRole('button', { name: 'Create link' }).click();
  const qr = pa.getByRole('img', { name: 'Trip invite QR code' });
  await expect(qr).toBeVisible();
  await expect(qr).toHaveAttribute('width', '176');
  const link = pa.locator('code').filter({ hasText: /\/invite\// });
  await expect(link).toBeVisible();
  await pb.goto(new URL(await link.innerText()).pathname);
  await pb.getByLabel('Your display name').fill('Guest');
  await pb.getByRole('button', { name: 'Join as guest' }).click();
  await expect(pb).toHaveURL(new RegExp(`/trips/${created.tripId}`));
  await expect(pb.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();

  // Host edits; the guest's view updates through the socket without a reload.
  const rev = (
    await (
      await a.request.get(`/api/v1/trips/${created.tripId}/branches/${created.branchId}`)
    ).json()
  ).revision.number;
  await a.request.post(`/api/v1/trips/${created.tripId}/branches/${created.branchId}/revisions`, {
    data: { baseRevision: rev, commands: [{ type: 'plan.rename', title: 'Jaipur, live edit' }] },
  });
  await expect(pb.getByRole('heading', { name: 'Jaipur, live edit' })).toBeVisible({
    timeout: 10_000,
  });

  // Live cursors: the host selects a stop; the guest's timeline shows who is looking at it.
  await pa.getByRole('button', { name: /^Host: Hawa Mahal,/ }).click();
  await expect(
    pb.getByRole('button', { name: /^Host: Hawa Mahal, .*Host is looking at this/ }),
  ).toBeVisible({ timeout: 10_000 });

  // Removal: the guest is sent away and the API refuses further reads.
  const info = await (await a.request.get(`/api/v1/trips/${created.tripId}`)).json();
  const guest = info.members.find((m: { isMe: boolean; role: string }) => !m.isMe);
  await a.request.delete(`/api/v1/trips/${created.tripId}/members/${guest.id}`);
  await expect(pb).toHaveURL(/\/dashboard/, { timeout: 15_000 });
  expect((await b.request.get(`/api/v1/trips/${created.tripId}`)).status()).toBe(404);
  await a.close();
  await b.close();
});
