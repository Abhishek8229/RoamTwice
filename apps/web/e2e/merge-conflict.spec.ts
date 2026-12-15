import { expect, test } from '@playwright/test';
import { createSampleTrip, signUpVerified } from './helpers';

/**
 * F07 conflicting merge: the same stop is changed differently on main and on a branch. Compare
 * lists the conflict with ours/theirs/original choices, Merge stays disabled until it is resolved,
 * and the chosen value lands on main.
 */
test('a conflicting change must be resolved before merging, and the choice is kept', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Merger');
  const req = context.request;
  const t = await createSampleTrip(req);
  const created = await req.post(`/api/v1/trips/${t.tripId}/branches`, {
    data: { name: 'Long Hawa Mahal' },
  });
  expect(created.ok()).toBe(true);
  const { branchId: alt } = await created.json();

  const head = async (branchId: string) =>
    (await req.get(`/api/v1/trips/${t.tripId}/branches/${branchId}`)).json();
  const durationOf = async (branchId: string) =>
    ((await head(branchId)).document.events as { id: string; durationMin: number }[]).find(
      (e) => e.id === 'hawa-mahal',
    )!.durationMin;
  const original = await durationOf(t.branchId);
  const edit = async (branchId: string, durationMin: number, message: string) => {
    const h = await head(branchId);
    const r = await req.post(`/api/v1/trips/${t.tripId}/branches/${branchId}/revisions`, {
      data: {
        baseRevision: h.revision.number,
        message,
        commands: [{ type: 'event.update', eventId: 'hawa-mahal', patch: { durationMin } }],
      },
    });
    expect(r.ok(), await r.text()).toBe(true);
  };
  await edit(t.branchId, original + 15, 'A bit longer at Hawa Mahal');
  await edit(alt, original + 45, 'Much longer at Hawa Mahal');

  const info = await (await req.get(`/api/v1/trips/${t.tripId}`)).json();
  const mainName = info.branches.find((b: { id: string }) => b.id === t.branchId).name as string;
  await page.goto(`/trips/${t.tripId}/compare?a=${t.branchId}&b=${alt}`);
  await expect(page.getByRole('heading', { name: 'What differs' })).toBeVisible();
  const mergeCard = page
    .locator('section, div')
    .filter({ has: page.getByRole('heading', { name: /Bring changes from .Long Hawa Mahal./ }) })
    .last();
  await expect(
    mergeCard.getByText('Both branches changed durationMin of Hawa Mahal', { exact: true }),
  ).toBeVisible();

  const choices = mergeCard.getByRole('group', { name: /Resolution for Both branches changed/ });
  const ours = choices.getByRole('radio', { name: `Keep ${mainName}: ${original + 15}` });
  const theirs = choices.getByRole('radio', { name: `Take Long Hawa Mahal: ${original + 45}` });
  const base = choices.getByRole('radio', { name: `Original: ${original}` });
  await expect(ours).toHaveCount(1);
  await expect(theirs).toHaveCount(1);
  await expect(base).toHaveCount(1);

  const blocked = mergeCard.getByRole('button', { name: 'Resolve 1 conflict(s) to merge' });
  await expect(blocked).toBeDisabled();
  // The API refuses an unresolved merge too.
  const early = await req.post(`/api/v1/trips/${t.tripId}/merge`, {
    data: { sourceBranchId: alt, targetBranchId: t.branchId, resolutions: {} },
  });
  expect(early.status()).toBe(409);

  // The radios are visually hidden inside their labels; choose like a user does.
  await mergeCard
    .locator('label')
    .filter({ hasText: `Take Long Hawa Mahal: ${original + 45}` })
    .click();
  const merge = mergeCard.getByRole('button', { name: 'Merge', exact: true });
  await expect(merge).toBeEnabled();
  await merge.click();
  await expect(page.getByText(/Merged .Long Hawa Mahal. into/)).toBeVisible();
  await expect(mergeCard.getByText(/No conflicts\. 0 change\(s\) will be applied/)).toBeVisible();

  expect(await durationOf(t.branchId)).toBe(original + 45);
  // The branch keeps its own history and value.
  expect(await durationOf(alt)).toBe(original + 45);
  const revs = await (
    await req.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}/revisions`)
  ).json();
  expect(
    revs.items.some((r: { message: string }) =>
      /Merged changes from another branch/.test(r.message),
    ),
  ).toBe(true);
  expect(
    revs.items.some((r: { message: string }) => r.message === 'A bit longer at Hawa Mahal'),
  ).toBe(true);
});
