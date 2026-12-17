import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createSampleTrip, signUpVerified } from './helpers';

/**
 * Accessibility: axe (WCAG 2 A/AA) on the main screens, failing on serious or critical
 * violations, plus a keyboard-only journey through the simulator.
 */

async function scan(page: Page, name: string) {
  // Let entrance animations settle so colour-contrast is measured on final colours.
  await page.waitForTimeout(800);
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  const bad = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')} :: ${n.failureSummary}`),
    }));
  expect(bad, `${name}: serious/critical axe violations`).toEqual([]);
}

test('guest screens have no serious accessibility violations', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Live your trip/i })).toBeVisible();
  await scan(page, 'landing');

  await page.goto('/play/jaipur');
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await expect(page.getByLabel('Simulation status')).toBeVisible();
  await scan(page, '/play/jaipur');

  await page.goto(
    `/plan/new?prompt=${encodeURIComponent('Five friends from Delhi and Jaipur, two days in Jaipur, ₹8,000 each, forts and food.')}`,
  );
  await expect(page.getByRole('heading', { name: /what we understood/ })).toBeVisible();
  await scan(page, '/plan/new');

  await page.goto('/discover');
  await expect(
    page.getByRole('heading', { name: 'Compare destinations for the group' }),
  ).toBeVisible();
  await scan(page, '/discover');

  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in to RoamTwice' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await scan(page, '/sign-in');
});

test('signed-in screens have no serious accessibility violations', async ({ page, context }) => {
  test.setTimeout(150_000);
  await signUpVerified(context, 'Axe');
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Your trips' })).toBeVisible();
  await scan(page, 'dashboard (empty)');

  const t = await createSampleTrip(context.request);
  await page.goto('/dashboard');
  await expect(page.getByRole('link', { name: /Jaipur weekend/ }).first()).toBeVisible();
  await scan(page, 'dashboard');

  await page.goto(`/trips/${t.tripId}`);
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await expect(page.getByLabel('Simulation status')).toBeVisible();
  await scan(page, 'Trip Studio');

  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  await scan(page, 'Travel Mode');

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await scan(page, '/settings');
});

type Focused = { tag: string; role: string | null; label: string; id: string };
const focused = (page: Page) =>
  page.evaluate<Focused>(() => {
    const el = document.activeElement as HTMLElement | null;
    const labelledBy = el?.getAttribute('aria-labelledby');
    return {
      tag: el?.tagName ?? '',
      role: el?.getAttribute('role') ?? null,
      id: el?.id ?? '',
      label:
        el?.getAttribute('aria-label') ??
        (labelledBy ? (document.getElementById(labelledBy)?.textContent ?? '') : ''),
    };
  });

async function tabUntil(
  page: Page,
  match: (f: Focused) => boolean,
  { back = false, max = 120 } = {},
): Promise<Focused> {
  const seen = new Set<string>();
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    const f = await focused(page);
    if (match(f)) return f;
    seen.add(`${f.tag}#${f.id}:${f.label}`);
  }
  throw new Error(`focus target not reached in ${max} presses; saw ${[...seen].join(' | ')}`);
}

test('keyboard only: reach the timeline, seek, play/pause and use a what-if', async ({ page }) => {
  await page.goto('/play/jaipur');
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  const slider = page.getByRole('slider', { name: /^Trip time/ });
  const now = async () => Number(await slider.getAttribute('aria-valuenow'));
  const dock = page.getByLabel('Playback');

  // Skip link is first.
  await page.keyboard.press('Tab');
  expect((await focused(page)).tag).toBe('A');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();

  await tabUntil(page, (f) => f.role === 'slider' && f.label.startsWith('Trip time'));
  await expect(slider).toBeFocused();
  const t0 = await now();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  expect(await now()).toBe(t0 + 10);
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await now()).toBe(t0 - 50);

  await page.keyboard.press('Space');
  await expect(dock.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await expect.poll(now).toBeGreaterThan(t0);
  await page.keyboard.press('Space');
  await expect(dock.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await expect(slider).toBeFocused();

  // No keyboard trap: focus moves on from the timeline.
  await page.keyboard.press('Tab');
  await expect(slider).not.toBeFocused();

  // Back to the what-if controls in the side panel, still keyboard only.
  await tabUntil(page, (f) => f.id === 'wf-withdraw', { back: true });
  await expect(page.getByLabel('A friend cancels')).toBeFocused();
  const late = page.getByRole('slider', { name: /starts late by/ });
  await tabUntil(page, (f) => f.role === 'slider' && /starts late by/.test(f.label));
  await expect(late).toBeFocused();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await expect(late).toHaveAttribute('aria-valuenow', '90');
  await expect(page.getByText(/Without changes: \d+ hard conflict/)).toBeVisible();
  await expect(dock.getByText(/\d+ conflicts?$/)).toBeVisible();

  // Reach and activate "Preview on map" for the smallest fix with Enter.
  const preview = page
    .locator('article', { hasText: 'Smallest fix' })
    .getByRole('button', { name: 'Preview on map' });
  await expect(preview).toBeVisible();
  for (let i = 0; i < 60; i++) {
    if (await preview.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(preview).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Previewing repair')).toBeVisible();
});
