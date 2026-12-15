import { expect, test, type Page } from '@playwright/test';
import { createSampleTrip, signUpVerified } from './helpers';

/**
 * F11 story editor: keyboard ordering with announcements, editable and announced captions,
 * a keyboard crop control only on photo scenes (applied in the preview and stored with the
 * story), the reduced-motion presentation and the route replay's recorded/planned labels.
 */

/** A 1200x800 two-tone PNG made in the browser (no fixture file needed). */
async function twoTonePng(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1200;
    c.height = 800;
    const x = c.getContext('2d')!;
    x.fillStyle = '#ff0000';
    x.fillRect(0, 0, 600, 800);
    x.fillStyle = '#0000ff';
    x.fillRect(600, 0, 600, 800);
    return c.toDataURL('image/png').split(',')[1]!;
  });
  return Buffer.from(b64, 'base64');
}

test('story editor: order by keyboard, captions, crop, reduced motion and route labels', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await signUpVerified(context, 'Storyteller');
  const { tripId } = await createSampleTrip(context.request);
  const req = context.request;
  await page.goto(`/trips/${tripId}/memories`);

  // A private photo of the owner's, uploaded through the same three steps as the UI.
  const png = await twoTonePng(page);
  const intent = await req.post(`/api/v1/trips/${tripId}/uploads/intent`, {
    data: { mime: 'image/png', bytes: png.length, purpose: 'photo' },
  });
  expect(intent.ok()).toBe(true);
  const { uploadId } = (await intent.json()) as { uploadId: string };
  expect(
    (
      await req.put(`/api/v1/uploads/${uploadId}/content`, {
        data: png,
        headers: { 'content-type': 'image/png' },
      })
    ).ok(),
  ).toBe(true);
  expect((await req.post(`/api/v1/uploads/${uploadId}/confirm`)).ok()).toBe(true);

  await page.getByRole('button', { name: 'Create my recap' }).click();
  const scenes = page.getByRole('list', { name: 'Story scenes' }).locator(':scope > li');
  await expect(scenes.first()).toHaveAttribute('aria-label', /^Scene 1 of \d+: Title$/);
  const count = await scenes.count();

  // --- Ordering by keyboard: the move is announced and focus stays on the moved scene. ---
  const statsUp = page.getByRole('button', { name: 'Move By the numbers up' });
  await statsUp.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'By the numbers moved' })).toHaveText(
    `By the numbers moved to position 2 of ${count}`,
  );
  await expect(statsUp).toBeFocused();
  await expect(scenes.nth(1)).toHaveAttribute('aria-label', `Scene 2 of ${count}: By the numbers`);
  // Alt+Arrow on the focused scene moves it too.
  await scenes.nth(1).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(scenes.nth(2)).toHaveAttribute('aria-label', `Scene 3 of ${count}: By the numbers`);
  await expect(scenes.nth(2)).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(scenes.nth(1)).toHaveAttribute('aria-label', `Scene 2 of ${count}: By the numbers`);
  // The first scene cannot move up; that is announced instead of silently ignored.
  await page.getByRole('button', { name: 'Move Title up' }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Title is' })).toHaveText(
    'Title is already first',
  );

  // --- Captions: editable, shown under the preview and announced (polite live region). ---
  const caption = page.getByLabel(/^Caption for Title/);
  await caption.fill('Our Jaipur weekend');
  const live = page.getByTestId('scene-caption');
  await expect(live).toHaveAttribute('aria-live', 'polite');
  await expect(live).toContainText('Title: Our Jaipur weekend');

  // --- Route replay: every leg labelled; nothing was recorded, so all legs are planned. ---
  const legs = page.getByRole('list', { name: 'Route legs' }).getByRole('listitem');
  await expect(legs.first()).toContainText('(planned)');
  expect(await legs.filter({ hasText: '(recorded)' }).count()).toBe(0);
  await expect(
    page.getByText(/^0 of \d+ legs recorded; the rest are planned$/).first(),
  ).toBeVisible();

  // --- Crop: present only on the photo scene, operable by keyboard, applied in the preview. ---
  await expect(page.getByRole('group', { name: /^Crop / })).toHaveCount(1);
  const crop = page.getByRole('group', { name: 'Crop Photo 1' });
  const hx = crop.getByRole('slider', { name: 'Horizontal focus' });
  await hx.focus();
  await page.keyboard.press('Home');
  await expect(hx).toHaveAttribute('aria-valuetext', '0%');
  await expect(live).toContainText('Photo 1'); // the preview jumped to the photo scene
  const thumb = crop.getByRole('img', { name: /^Crop preview of Photo 1/ });
  await expect(thumb).toHaveAccessibleName(/0% from the left, 50% from the top, zoom 1\.0×/);
  await page.keyboard.press('End');
  await expect(hx).toHaveAttribute('aria-valuetext', '100%');
  await expect(thumb).toHaveAccessibleName(/100% from the left/);
  const zoom = crop.getByRole('slider', { name: 'Zoom' });
  await zoom.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(zoom).toHaveAttribute('aria-valuetext', '1.5×');
  await expect(crop.getByRole('img', { name: /zoom 1\.5×/ })).toBeVisible();

  // --- Reduced motion, stored with the story so the video matches. ---
  await page.getByRole('switch', { name: 'Reduced motion' }).click();
  await expect(
    page.getByText(/Reduced motion: each scene is shown in its final state/),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Save story' }).click();
  await expect(page.getByText('Story saved')).toBeVisible();

  // Persisted: reload and read it back from the page and the API.
  await page.reload();
  await expect(scenes.nth(1)).toHaveAttribute('aria-label', `Scene 2 of ${count}: By the numbers`);
  await expect(page.getByLabel(/^Caption for Title/)).toHaveValue('Our Jaipur weekend');
  await expect(
    page.getByRole('group', { name: 'Crop Photo 1' }).getByRole('slider', { name: 'Zoom' }),
  ).toHaveAttribute('aria-valuetext', '1.5×');
  await expect(page.getByRole('switch', { name: 'Reduced motion' })).toBeChecked();

  const { recap } = (await (await req.get(`/api/v1/trips/${tripId}/recap`)).json()) as {
    recap: {
      story: {
        presentation?: { reducedMotion: boolean };
        slides: {
          id: string;
          kind: string;
          caption: string;
          crop?: { x: number; y: number; zoom: number };
          lines?: { basis?: string; label?: string }[];
        }[];
      };
    };
  };
  const slides = recap.story.slides;
  expect(slides[1]!.id).toBe('stats');
  expect(slides.find((s) => s.id === 'title')!.caption).toBe('Our Jaipur weekend');
  expect(slides.find((s) => s.kind === 'photo')!.crop).toEqual({ x: 1, y: 0.5, zoom: 1.5 });
  expect(slides.filter((s) => s.kind !== 'photo').every((s) => s.crop === undefined)).toBe(true);
  expect(recap.story.presentation).toEqual({ reducedMotion: true });
  const lines = slides.find((s) => s.kind === 'route')!.lines!;
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.every((l) => l.basis === 'planned' && /\(planned\)$/.test(l.label ?? ''))).toBe(
    true,
  );
  expect(JSON.stringify(recap.story)).not.toContain('Malviya Nagar'); // a private home in the sample

  // The API refuses an out-of-range crop instead of storing it.
  const bad = await req.put(`/api/v1/trips/${tripId}/recap`, {
    data: {
      order: slides.map((s) => s.id),
      slides: slides
        .filter((s) => s.kind === 'photo')
        .map((s) => ({ id: s.id, include: true, caption: '', crop: { x: 0.5, y: 0.5, zoom: 9 } })),
    },
  });
  expect(bad.status()).toBe(422);

  // Regenerating from the trip keeps the crop and the reduced-motion choice.
  await page.getByRole('button', { name: 'Regenerate from trip' }).click();
  await expect(
    page
      .getByRole('group', { name: 'Crop Photo 1' })
      .getByRole('slider', { name: 'Horizontal focus' }),
  ).toHaveAttribute('aria-valuetext', '100%');
  await expect(page.getByRole('switch', { name: 'Reduced motion' })).toBeChecked();
});
