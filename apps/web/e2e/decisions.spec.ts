import { expect, test, type Page } from '@playwright/test';
import { signUpVerified } from './helpers';

/**
 * F04 decisions through the UI: the owner sets a rule, two members vote to a visible tie, a
 * destination proposal and an anchored comment are shared, an edit makes earlier votes stale,
 * and the plan is approved and finalised at the exact revision reviewed.
 */
test('group decides with a rule, sees a tie, proposes, comments on a stop and finalises', async ({
  browser,
}) => {
  const a = await browser.newContext();
  const b = await browser.newContext();
  const pa = await a.newPage();
  const pb = await b.newPage();
  await signUpVerified(a, 'Owner');
  await signUpVerified(b, 'Member');
  const t = await (
    await a.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  const inv = await (
    await a.request.post(`/api/v1/trips/${t.tripId}/invites`, { data: { role: 'editor' } })
  ).json();
  expect(
    (await b.request.post('/api/v1/invites/accept', { data: { token: inv.token } })).ok(),
  ).toBe(true);

  const openGroup = async (p: Page) => {
    await p.goto(`/trips/${t.tripId}`);
    await expect(p.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
    await p.getByRole('tab', { name: 'Group' }).click();
    await expect(p.getByRole('heading', { name: 'Decide together' })).toBeVisible();
  };
  const branchRow = (p: Page) => p.getByRole('listitem').filter({ hasText: 'open now' }).first();

  await openGroup(pa);
  await pa.getByLabel('Decision rule').selectOption('majority_then_organizer');
  await expect(pa.getByText('Majority wins; ties go to the final approver.')).toBeVisible();
  await branchRow(pa)
    .getByRole('button', { name: /^Vote for / })
    .click();
  await expect(branchRow(pa).getByText('1 not voted yet', { exact: false })).toBeVisible();

  await openGroup(pb);
  await expect(pb.getByText('Majority wins; ties go to the final approver.')).toBeVisible();
  await branchRow(pb)
    .getByRole('button', { name: /^Vote against / })
    .click();
  await expect(branchRow(pb).getByText('Tie 1–1. The final approver decides.')).toBeVisible();

  // Member suggests a destination and comments on a specific stop.
  await pb.getByLabel('Suggestion type').selectOption('destination');
  await pb.getByLabel('Your suggestion').fill('Udaipur instead?');
  await pb.getByRole('button', { name: 'Suggest' }).click();
  const prop = pb.getByRole('listitem').filter({ hasText: 'Udaipur instead?' });
  await expect(prop).toContainText('Destination · Member');
  await prop.getByRole('button', { name: /^Vote for / }).click();
  await expect(prop.getByText('1 not voted yet', { exact: false })).toBeVisible();
  await pb.getByLabel('About').selectOption({ label: 'Hawa Mahal' });
  await pb.getByLabel('Add a comment').fill('Go before 10, it gets crowded.');
  await pb.getByRole('button', { name: 'Post' }).click();
  const note = pb.getByRole('listitem').filter({ hasText: 'Go before 10' });
  await expect(note.getByText('on Hawa Mahal')).toBeVisible();

  // An edit makes the branch votes stale: they no longer count for the new revision.
  const rev = (
    await (await a.request.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)).json()
  ).revision.number;
  await a.request.post(`/api/v1/trips/${t.tripId}/branches/${t.branchId}/revisions`, {
    data: {
      baseRevision: rev,
      commands: [{ type: 'event.update', eventId: 'lunch', patch: { durationMin: 55 } }],
    },
  });
  await openGroup(pa);
  await expect(
    branchRow(pa).getByText('2 earlier votes no longer count: the plan changed.'),
  ).toBeVisible();
  await expect(
    pa.getByRole('listitem').filter({ hasText: 'Udaipur instead?' }).getByText(/1–0/),
  ).toBeVisible();
  await expect(
    pa.getByRole('listitem').filter({ hasText: 'Go before 10' }).getByText('on Hawa Mahal'),
  ).toBeVisible();

  // Joining added the member's traveler as a revision, so read the head after the edit.
  // Both approve the current revision; the owner (any organizer by default) finalises it.
  const now = rev + 1;
  await approve(pb, now);
  await approve(pa, now);
  await expect(pa.getByText(new RegExp(`Approved revision ${now}: .*Member`))).toBeVisible();
  await pa.getByRole('button', { name: `Finalise revision ${now}` }).click();
  await expect(pa.getByRole('button', { name: 'Finalised ✓' })).toBeVisible();
  await a.close();
  await b.close();
});

async function approve(p: Page, rev: number) {
  await p.reload();
  await p.getByRole('tab', { name: 'Group' }).click();
  await p.getByRole('button', { name: `Approve revision ${rev}` }).click();
  await expect(p.getByText(`You approved revision ${rev}.`, { exact: false })).toBeVisible();
}
