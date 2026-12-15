import { expect, test, type Page } from '@playwright/test';
import { createSampleTrip, joinWithRole, signUpVerified } from './helpers';

/**
 * F04 roles: an owner, an editor and a viewer in three browser contexts. The viewer can read but
 * not change the plan (UI and API), the editor's change reaches the owner live, a viewer refresh
 * keeps their sandbox, and a ?branch= deep link opens that branch.
 */
test('owner, editor and viewer see the plan with the right powers', async ({ browser }) => {
  test.setTimeout(180_000);
  const owner = await browser.newContext();
  const editor = await browser.newContext();
  const viewer = await browser.newContext();
  await signUpVerified(owner, 'Owner');
  await signUpVerified(editor, 'Editor');
  await signUpVerified(viewer, 'Viewer');
  const t = await createSampleTrip(owner.request);
  await joinWithRole(owner.request, editor.request, t.tripId, 'editor');
  await joinWithRole(owner.request, viewer.request, t.tripId, 'viewer');
  const mainUrl = `/trips/${t.tripId}/branches/${t.branchId}`;
  const headRev = async () =>
    (await (await owner.request.get(`/api/v1${mainUrl}`)).json()).revision.number as number;

  const po = await owner.newPage();
  const pe = await editor.newPage();
  const pv = await viewer.newPage();
  const open = async (p: Page, role: string) => {
    await p.goto(`/trips/${t.tripId}`);
    await expect(p.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
    await expect(p.getByText(new RegExp(`you are ${role}`)).locator('visible=true')).toBeVisible();
    await expect(p.getByLabel('Live').locator('visible=true')).toBeVisible({ timeout: 15_000 });
  };
  await open(po, 'owner');
  await open(pe, 'editor');
  await open(pv, 'viewer');

  // Viewer: plan visible, no edit controls.
  await pv.getByRole('tab', { name: 'Itinerary' }).click();
  await expect(pv.getByRole('button', { name: /Hawa Mahal/ }).first()).toBeVisible();
  // Count in the DOM, not only visible ones: editors' controls are revealed on hover/focus.
  const editControls = (p: Page) =>
    p.locator(
      'button[aria-label^="Lengthen "], button[aria-label^="Shorten "], button[aria-label^="Remove "], button[aria-label^="Move "]',
    );
  await expect(editControls(pv)).toHaveCount(0);
  await expect(pv.getByRole('tab', { name: 'Add stop' })).toHaveCount(0);
  // Editors get the edit controls (shown on hover/focus on desktop).
  await pe.getByRole('tab', { name: 'Itinerary' }).click();
  await expect.poll(() => editControls(pe).count()).toBeGreaterThan(0);
  await expect(pe.getByRole('tab', { name: 'Add stop' })).toBeVisible();

  // Viewer can explore a what-if but cannot apply the repair.
  await pv.getByRole('tab', { name: 'What if' }).click();
  const late = pv.getByRole('slider', { name: /starts late by/ });
  await late.focus();
  for (let i = 0; i < 6; i++) await pv.keyboard.press('ArrowRight');
  await expect(late).toHaveAttribute('aria-valuenow', '90');
  const best = pv.locator('article', { hasText: 'Smallest fix' });
  await expect(best).toBeVisible({ timeout: 20_000 });
  await expect(best.getByRole('button', { name: 'Apply to plan' })).toBeDisabled();

  // ...and the API refuses the viewer's writes.
  const rev0 = await headRev();
  const pre = await viewer.request.post(`/api/v1${mainUrl}/scenarios/preview`, {
    data: {
      baseRevision: rev0,
      scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: 90 }],
      locks: [],
    },
  });
  expect(pre.ok()).toBe(true);
  const { previewId } = await pre.json();
  const apply = await viewer.request.post(`/api/v1${mainUrl}/scenarios/apply`, {
    data: { previewId, candidate: 'best', baseRevision: rev0, requestId: `viewer-${Date.now()}` },
  });
  expect([403, 404]).toContain(apply.status());
  const write = await viewer.request.post(`/api/v1${mainUrl}/revisions`, {
    data: { baseRevision: rev0, commands: [{ type: 'plan.rename', title: 'Viewer was here' }] },
  });
  expect([403, 404]).toContain(write.status());
  const branchTry = await viewer.request.post(`/api/v1/trips/${t.tripId}/branches`, {
    data: { name: 'Viewer branch' },
  });
  expect([403, 404]).toContain(branchTry.status());
  expect(await headRev()).toBe(rev0);

  // Editor lengthens Hawa Mahal through the UI; the owner sees it without reloading.
  await po.getByRole('tab', { name: 'Itinerary' }).click();
  // The itinerary entry's own button (not the timeline blocks or the lock button).
  const stop = (p: Page) =>
    p
      .getByRole('tabpanel', { name: 'Itinerary' })
      .getByRole('button', { name: /^\d\d:\d\d Hawa Mahal / });
  await expect(stop(po)).toHaveCount(1);
  const before = await stop(po).innerText();
  await stop(pe).hover();
  await pe.getByRole('button', { name: 'Lengthen Hawa Mahal by 15 minutes' }).click();
  await expect(pe.getByText('Saved: Lengthened Hawa Mahal')).toBeVisible();
  await expect(
    po.getByText(new RegExp(`revision ${rev0 + 1} `)).locator('visible=true'),
  ).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => stop(po).innerText()).not.toBe(before);
  expect(await headRev()).toBe(rev0 + 1);

  // The viewer also follows live, and a refresh keeps their what-if sandbox.
  await expect(
    pv.getByText(new RegExp(`revision ${rev0 + 1} `)).locator('visible=true'),
  ).toBeVisible({ timeout: 15_000 });
  await pv.reload();
  await expect(pv.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await expect(
    pv.getByText(new RegExp(`revision ${rev0 + 1} · you are viewer`)).locator('visible=true'),
  ).toBeVisible();
  await pv.getByRole('tab', { name: 'What if' }).click();
  await expect(pv.getByRole('slider', { name: /starts late by/ })).toHaveAttribute(
    'aria-valuenow',
    '90',
  );
  await expect(
    pv.getByRole('button', { name: /^Remove: Sunday 14 Feb starts 90 min late/ }),
  ).toBeVisible();
  await expect(
    pv
      .locator('article', { hasText: 'Smallest fix' })
      .getByRole('button', { name: 'Apply to plan' }),
  ).toBeDisabled({ timeout: 20_000 });

  // Deep link to a specific branch.
  const created = await owner.request.post(`/api/v1/trips/${t.tripId}/branches`, {
    data: { name: 'Plan B' },
  });
  expect(created.ok()).toBe(true);
  const { branchId: planB } = await created.json();
  await pv.goto(`/trips/${t.tripId}?branch=${planB}`);
  await expect(
    pv.getByText(/Plan B · revision \d+ · you are viewer/).locator('visible=true'),
  ).toBeVisible();
  await pv.reload();
  await expect(
    pv.getByText(/Plan B · revision \d+ · you are viewer/).locator('visible=true'),
  ).toBeVisible();
  // The same link works for the editor too.
  await pe.goto(`/trips/${t.tripId}?branch=${planB}`);
  await expect(
    pe.getByText(/Plan B · revision \d+ · you are editor/).locator('visible=true'),
  ).toBeVisible();

  await owner.close();
  await editor.close();
  await viewer.close();
});
