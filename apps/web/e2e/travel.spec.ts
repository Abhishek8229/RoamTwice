import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** F10: download, go offline, record a check-in and an expense, reconnect twice, no duplicates. */
test('travel mode works through network loss without duplicating payments', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Traveler');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('heading', { name: /Train New Delhi/ })).toBeVisible();

  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeVisible();
  await page.getByRole('button', { name: 'Check in' }).click();
  await page.getByLabel('Amount').fill('300');
  await page.getByLabel('What for').fill('Chai and samosa');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('waiting to sync')).toHaveCount(2);

  // Reconnect: both commands apply once.
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  // Reconnect again (simulated flap) and reload: still exactly one payment on the server.
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  const ex = await (await context.request.get(`/api/v1/trips/${t.tripId}/expenses`)).json();
  expect(ex.items).toHaveLength(1);
  expect(ex.items[0].amountMinor).toBe(30000);
  const actuals = await (await context.request.get(`/api/v1/trips/${t.tripId}/actuals`)).json();
  expect(actuals.items.filter((a: { type: string }) => a.type === 'checkin')).toHaveLength(1);
});

/** F10: sample weather is labelled as such; reminders show; a checklist item added offline syncs. */
test('travel mode shows labelled weather, reminders, and an offline checklist add', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Packer');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  const weather = page.getByLabel('Weather');
  await expect(weather).toBeVisible();
  await expect(weather.getByText('Sample weather for testing (not a forecast).')).toBeVisible();
  await expect(page.getByLabel('Reminders').getByText(/Trip starts at/)).toBeVisible();

  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.getByLabel('New checklist item').fill('Power bank');
  await page.getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByLabel('Power bank (waiting to sync)')).toBeVisible();

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('checkbox', { name: 'Power bank', exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole('checkbox', { name: 'Power bank', exact: true }).check();
  // The toggle is queued then synced; wait for the server to record it.
  const doneAt = async () => {
    const p = await (await context.request.get(`/api/v1/trips/${t.tripId}/offline-pack`)).json();
    const items = p.checklist.filter((c: { label: string }) => c.label === 'Power bank');
    return items.length === 1 ? (items[0].doneAt as string | null) : `count ${items.length}`;
  };
  await expect.poll(doneAt, { timeout: 20_000 }).toMatch(/^\d{4}-/);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
});

/** F10: a late check-in turns into a what-if built from what was recorded, opened in Trip Studio. */
test('a late check-in offers a replan of the rest of the day from the recorded actuals', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Latecomer');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  const pack = await (await context.request.get(`/api/v1/trips/${t.tripId}/offline-pack`)).json();
  type Ev = {
    id: string;
    title: string;
    start: number;
    end: number;
    fixed: boolean;
    experience: boolean;
    kind: string;
    attendees: string[];
  };
  const me = pack.me.travelerId as string;
  const tripStart = pack.evaluation.tripStart as number;
  const target = (pack.evaluation.events as Ev[]).find(
    (e) =>
      e.attendees.includes(me) &&
      e.experience &&
      !e.fixed &&
      e.kind !== 'rest' &&
      e.end - e.start >= 60 * 60_000,
  )!;
  expect(target).toBeTruthy();
  // Preview 30–44 minutes into that stop, then check in "now": that is 30+ minutes late.
  const steps = Math.ceil((target.start + 30 * 60_000 - tripStart) / (15 * 60_000));

  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  const thumb = page.getByRole('slider', { name: 'Trip time' });
  await thumb.focus();
  for (let i = 0; i < Math.floor(steps / 10); i++) await page.keyboard.press('PageUp');
  for (let i = 0; i < steps % 10; i++) await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { level: 2, name: target.title })).toBeVisible();
  await page.getByRole('button', { name: 'Check in' }).click();

  const card = page.getByLabel('Replan');
  await expect(card.getByText(/behind the plan/).first()).toBeVisible({ timeout: 20_000 });
  await expect(
    card.getByText(new RegExp(`You recorded ${esc(target.title)} running`)),
  ).toBeVisible();
  await card.getByRole('link', { name: 'Replan the rest of the day →' }).click();
  await expect(page).toHaveURL(new RegExp(`/trips/${t.tripId}$`));
  await page.getByRole('tab', { name: 'What if' }).click();
  await expect(
    page.getByRole('button', {
      name: new RegExp(`Remove: ${esc(target.title)} runs \\d+ min late`),
    }),
  ).toBeVisible({ timeout: 20_000 });
});

/** F10: corrections are new records; the corrected time drives replanning (the original is kept). */
test('correcting a recorded time removes a replan that was based on it', async ({
  page,
  context,
}) => {
  await signUpVerified(context, 'Corrector');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  const pack = await (await context.request.get(`/api/v1/trips/${t.tripId}/offline-pack`)).json();
  type Ev = {
    id: string;
    title: string;
    start: number;
    end: number;
    fixed: boolean;
    experience: boolean;
    kind: string;
    attendees: string[];
  };
  const me = pack.me.travelerId as string;
  const target = (pack.evaluation.events as Ev[]).find(
    (e) =>
      e.attendees.includes(me) &&
      e.experience &&
      !e.fixed &&
      e.kind !== 'rest' &&
      e.end - e.start >= 60 * 60_000,
  )!;
  // Recorded 40 minutes late (e.g. tapped late), sent through the normal sync path.
  await context.request.post(`/api/v1/trips/${t.tripId}/sync`, {
    data: {
      commands: [
        {
          type: 'actual.checkin',
          clientId: `checkin-${target.id}-late`,
          payload: {
            eventId: target.id,
            observedAt: new Date(target.start + 40 * 60_000).toISOString(),
          },
        },
      ],
    },
  });
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  // Preview a moment inside the stop so the replan reflects "now".
  const steps = Math.ceil((target.start + 45 * 60_000 - pack.evaluation.tripStart) / (15 * 60_000));
  const thumb = page.getByRole('slider', { name: 'Trip time' });
  await thumb.focus();
  for (let i = 0; i < Math.floor(steps / 10); i++) await page.keyboard.press('PageUp');
  for (let i = 0; i < steps % 10; i++) await page.keyboard.press('ArrowRight');
  await expect(
    page
      .getByLabel('Replan')
      .getByText(/behind the plan/)
      .first(),
  ).toBeVisible();

  const planned = new Intl.DateTimeFormat('en-GB', {
    timeZone: pack.document.zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(target.start));
  const records = page.getByLabel('My records');
  await records
    .getByRole('button', {
      name: new RegExp(`Correct the time of Checked in: ${esc(target.title)}`),
    })
    .click();
  await records.getByLabel('Actual time').fill(planned);
  await records.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByText('Correction saved. The original record is kept for the history.'),
  ).toBeVisible();
  await expect(records.getByText('(corrected)')).toBeVisible();
  await expect(page.getByLabel('Replan')).toHaveCount(0, { timeout: 20_000 });

  const actuals = (await (await context.request.get(`/api/v1/trips/${t.tripId}/actuals`)).json())
    .items as { type: string }[];
  expect(actuals.map((a) => a.type).sort()).toEqual(['checkin', 'correction']);
});

test('signing out purges the offline copy', async ({ page, context }) => {
  await signUpVerified(context, 'Purger');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  const before = await page.evaluate(
    async () =>
      (await indexedDB.databases()).some((d) => d.name === 'roamtwice') &&
      new Promise<number>((res) => {
        const r = indexedDB.open('roamtwice');
        r.onsuccess = () => {
          const tx = r.result.transaction('packs');
          const c = tx.objectStore('packs').count();
          c.onsuccess = () => res(c.result);
        };
      }),
  );
  expect(before).toBe(1);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL('/');
  const after = await page.evaluate(
    () =>
      new Promise<number>((res) => {
        const r = indexedDB.open('roamtwice');
        r.onsuccess = () => {
          const tx = r.result.transaction('packs');
          const c = tx.objectStore('packs').count();
          c.onsuccess = () => res(c.result);
        };
      }),
  );
  expect(after).toBe(0);
});
