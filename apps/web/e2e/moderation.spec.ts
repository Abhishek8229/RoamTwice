import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/**
 * F11 community safety: a visitor reports a public plan through the form, a moderator sees it in
 * the queue and hides the plan, the link stops working, and a non-moderator cannot open the queue.
 */
test('a reported public plan can be reviewed and hidden by a moderator', async ({ browser }) => {
  const authorCtx = await browser.newContext();
  await signUpVerified(authorCtx, 'Author');
  const a = authorCtx.request;
  const t = await (
    await a.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  const head = await (await a.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)).json();
  const pub = await (
    await a.post(`/api/v1/trips/${t.tripId}/publications`, {
      data: { revisionId: head.revision.id, region: 'Rajasthan' },
    })
  ).json();
  expect(pub.slug).toBeTruthy();

  const visitorCtx = await browser.newContext();
  await signUpVerified(visitorCtx, 'Visitor');
  const v = await visitorCtx.newPage();
  await v.goto(`/p/${pub.slug}`);
  await expect(v.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await v.getByRole('button', { name: 'Report' }).click();
  const form = v.getByRole('form', { name: 'Report this plan' });
  await form.getByLabel('It gives unsafe advice').check();
  await form.getByLabel('Details (optional)').fill('Suggests a 15 minute train transfer at night.');
  await form.getByRole('button', { name: 'Send report' }).click();
  await expect(v.getByText('Thanks. A moderator will review it.')).toBeVisible();
  await expect(form).toHaveCount(0);

  // A regular traveler cannot see the queue.
  await v.goto('/moderation');
  await expect(v.getByText('This page is for RoamTwice moderators.')).toBeVisible();

  const modCtx = await browser.newContext();
  await signUpVerified(modCtx, 'Moderator', 'moderator@e2e.example.test');
  const m = await modCtx.newPage();
  await m.goto('/moderation');
  const item = m.getByRole('listitem').filter({ hasText: 'Suggests a 15 minute train transfer' });
  await expect(item).toBeVisible();
  await expect(item.getByText('Unsafe advice')).toBeVisible();
  await item.getByRole('button', { name: 'Hide plan' }).click();
  await expect(m.getByText('Plan hidden from Explore and its public link.')).toBeVisible();
  await expect(item).toHaveCount(0);

  await v.goto(`/p/${pub.slug}`);
  await expect(v.getByRole('heading', { name: 'Jaipur weekend' })).toHaveCount(0);
  for (const c of [authorCtx, visitorCtx, modCtx]) await c.close();
});
