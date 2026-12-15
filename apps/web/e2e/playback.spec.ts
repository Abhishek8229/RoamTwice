import { expect, test, type Page } from '@playwright/test';

/**
 * F02 playback on the guest sample: the clock plays, the keyboard scrubs across midnight, seeking
 * and stepping agree, speed and follow work, and the no-WebGL fallback is still playable.
 */

// Jaipur sample: Saturday 13 Feb 2027 -> Sunday 14 Feb 2027 in Asia/Kolkata (UTC+05:30).
const SUNDAY_MIDNIGHT_MIN = Date.UTC(2027, 1, 13, 18, 30) / 60_000;

function controls(page: Page) {
  const hud = page.getByLabel('Simulation status');
  const slider = page.getByRole('slider', { name: /^Trip time/ });
  const now = async () => Number(await slider.getAttribute('aria-valuenow'));
  const spent = hud
    .locator('div')
    .filter({ has: page.getByText('Spent so far', { exact: true }) })
    .last()
    .locator('p')
    .nth(1);
  return { hud, slider, now, spent };
}

async function openSample(page: Page) {
  await page.goto('/play/jaipur');
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await expect(page.getByLabel('Simulation status')).toBeVisible();
}

test('play advances the clock and pausing stops it', async ({ page }) => {
  await openSample(page);
  const { hud, now } = controls(page);
  const t0 = await now();
  const hud0 = await hud.innerText();
  const dock = page.getByLabel('Playback');
  await dock.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(dock.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await expect.poll(now).toBeGreaterThan(t0 + 5);
  await dock.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(dock.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  // The HUD shows the new time once paused, and the clock stays put.
  await expect.poll(() => hud.innerText()).not.toBe(hud0);
  const paused = await now();
  await page.waitForTimeout(600);
  expect(await now()).toBe(paused);
});

test('keyboard scrubbing crosses midnight from Saturday to Sunday', async ({ page }) => {
  await openSample(page);
  const { hud, slider, now } = controls(page);
  // The sample opens on Sunday morning; scrub back into Saturday night with the keyboard only.
  await slider.focus();
  expect(await now()).toBeGreaterThan(SUNDAY_MIDNIGHT_MIN);
  await expect(hud).toContainText('Sunday, 14 Feb');
  while ((await now()) - 60 >= SUNDAY_MIDNIGHT_MIN) await page.keyboard.press('Shift+ArrowLeft');
  while ((await now()) >= SUNDAY_MIDNIGHT_MIN) await page.keyboard.press('ArrowLeft');
  expect(await now()).toBeGreaterThanOrEqual(SUNDAY_MIDNIGHT_MIN - 5);
  // Within the last 5 minutes of Saturday.
  await expect(hud).toContainText('Saturday, 13 Feb');
  await expect(hud).toContainText(/23:5\d/);
  await expect(slider).toHaveAttribute('aria-valuetext', /Saturday, 13 Feb 23:5\d/);

  await page.keyboard.press('ArrowRight');
  await expect(hud).toContainText('Sunday, 14 Feb');
  await expect(hud).toContainText(/00:0\d/);
  await expect(slider).toHaveAttribute('aria-valuetext', /Sunday, 14 Feb 00:0\d/);

  await page.keyboard.press('ArrowLeft');
  await expect(hud).toContainText('Saturday, 13 Feb');
  await expect(hud).toContainText(/23:5\d/);
});

test('seeking directly and stepping there show the same time and spend', async ({ page }) => {
  await openSample(page);
  const { hud, slider, now, spent } = controls(page);
  const reading = async () => ({
    t: await now(),
    text: await slider.getAttribute('aria-valuetext'),
    spent: await spent.innerText(),
    hud: await hud.innerText(),
  });
  await slider.focus();

  // Directly: two 3-hour jumps.
  await page.keyboard.press('Home');
  await page.keyboard.press('PageUp');
  await page.keyboard.press('PageUp');
  const direct = await reading();

  // Stepped: 72 five-minute steps.
  await page.keyboard.press('Home');
  for (let i = 0; i < 72; i++) await page.keyboard.press('ArrowRight');
  const stepped = await reading();

  // Stepped by hours.
  await page.keyboard.press('Home');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
  const hourly = await reading();

  expect(stepped).toEqual(direct);
  expect(hourly).toEqual(direct);
  // Six hours in, the group has spent something: the comparison is not of empty values.
  expect(direct.spent).not.toMatch(/^₹0$/);
  await expect(hud).toContainText(direct.spent);
});

test('playback speed changes how fast the clock runs', async ({ page }) => {
  await openSample(page);
  const { slider, now } = controls(page);
  const dock = page.getByLabel('Playback');
  const speed = page.getByLabel('Playback speed');
  const measure = async () => {
    await slider.focus();
    await page.keyboard.press('Home');
    const t0 = await now();
    const r0 = Date.now();
    await dock.getByRole('button', { name: 'Play', exact: true }).click();
    await page.waitForTimeout(1500);
    await dock.getByRole('button', { name: 'Pause', exact: true }).click();
    const realSeconds = (Date.now() - r0) / 1000;
    return ((await now()) - t0) / realSeconds; // simulated minutes per real second
  };

  await speed.selectOption({ label: '2 h/s' });
  await expect(speed).toHaveValue('2h');
  const fast = await measure();
  await speed.selectOption({ label: '1 min/s' });
  await expect(speed).toHaveValue('1m');
  const slow = await measure();

  // 2 h/s is 120 sim-min per second; 1 min/s is 1. Allow generous scheduling slack.
  expect(fast).toBeGreaterThan(40);
  expect(fast).toBeLessThan(160);
  expect(slow).toBeLessThan(5);
  expect(fast).toBeGreaterThan(slow * 10);
});

test('following a traveler focuses the HUD on them', async ({ page }) => {
  await openSample(page);
  const { hud } = controls(page);
  const follow = page.getByLabel('Follow traveler');
  await follow.selectOption({ label: 'Follow Zoya' });
  await expect(hud).toContainText('Following Zoya');
  await follow.selectOption({ label: 'Follow Ishaan' });
  await expect(hud).toContainText('Following Ishaan');
  await follow.selectOption({ label: 'Free camera' });
  await expect(hud).not.toContainText('Following');
});

test('without WebGL the 2D fallback still lets you step through the itinerary', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      ...rest: unknown[]
    ) {
      if (/webgl/i.test(type)) return null;
      return (original as (...a: unknown[]) => RenderingContext | null).call(this, type, ...rest);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
  await openSample(page);
  await expect(page.getByRole('img', { name: 'Simplified route map' })).toBeVisible();
  await expect(page.getByText(/Simplified 2D view \(WebGL is not available/)).toBeVisible();

  const { hud, now } = controls(page);
  await page.getByRole('tab', { name: 'Itinerary' }).click();
  await page
    .getByRole('button', { name: /Hawa Mahal/ })
    .first()
    .click();
  await expect(hud).toContainText('Hawa Mahal');
  const atHawa = await now();
  await page
    .getByRole('button', { name: /Amber Fort/ })
    .first()
    .click();
  await expect(hud).toContainText('Amber Fort');
  expect(await now()).not.toBe(atHawa);

  // Day stepping and playback work on the fallback too.
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(hud).toContainText('Saturday, 13 Feb');
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(hud).toContainText('Sunday, 14 Feb');
  const t0 = await now();
  await page.getByLabel('Playback').getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(now).toBeGreaterThan(t0);
  await page.getByLabel('Playback').getByRole('button', { name: 'Pause', exact: true }).click();
  expect(errors).toEqual([]);
});

test('low-power graphics and the simple 2D map can be chosen and persist', async ({ page }) => {
  await openSample(page);
  await page.getByRole('button', { name: 'Display settings' }).click();
  const low = page.getByRole('switch', { name: /Low-power graphics/ });
  if ((await low.getAttribute('aria-checked')) !== 'true') await low.click();
  await expect(low).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('switch', { name: 'Simple 2D map' }).click();
  await expect(page.getByRole('img', { name: 'Simplified route map' })).toBeVisible();
  await expect(page.getByText(/Simplified 2D view \(chosen in settings\)/)).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await page.getByRole('button', { name: 'Display settings' }).click();
  await expect(page.getByRole('switch', { name: /Low-power graphics/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});
