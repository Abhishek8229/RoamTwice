import { expect, test } from '@playwright/test';
import { createSampleTrip, signUpVerified } from './helpers';

/**
 * Denied permissions: in Travel Mode with geolocation denied, "Share for 2 hours" explains the
 * denial, the grant is still created (no position) and stopped cleanly, and the app keeps working.
 */
test('travel mode keeps working when location permission is denied', async ({
  page,
  context,
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Denying a permission explicitly uses the Chromium CDP');
  await signUpVerified(context, 'Denied');
  const t = await createSampleTrip(context.request);

  // Explicitly deny geolocation for the app origin in this context (Playwright can only grant).
  const pageCdp = await context.newCDPSession(page);
  const { targetInfo } = await pageCdp.send('Target.getTargetInfo');
  const browserContextId = targetInfo.browserContextId;
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Browser.setPermission', {
    permission: { name: 'geolocation' },
    setting: 'denied',
    origin: 'http://localhost:3000',
    browserContextId,
  });
  // Record what the browser reports to the app (observation only; behaviour is unchanged).
  await page.addInitScript(() => {
    const w = window as unknown as { __geoErrors: number[] };
    w.__geoErrors = [];
    const geo = navigator.geolocation;
    const original = geo.getCurrentPosition.bind(geo);
    geo.getCurrentPosition = (ok, fail, opts) =>
      original(
        ok,
        (err) => {
          w.__geoErrors.push(err.code);
          fail?.(err);
        },
        opts,
      );
  });

  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`/trips/${t.tripId}/travel`);
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  expect(
    await page.evaluate(
      async () => (await navigator.permissions.query({ name: 'geolocation' })).state,
    ),
  ).toBe('denied');

  const groupStatus = async () => {
    const s = await (await context.request.get(`/api/v1/trips/${t.tripId}/group-status`)).json();
    return s.items.find((x: { name: string }) => x.name === 'Denied') as {
      sharing: boolean;
      position: unknown;
    };
  };

  await page.getByRole('button', { name: 'Share for 2 hours' }).click();
  await expect(
    page.getByText('Location permission was denied. The group just won’t see your position.'),
  ).toBeVisible({ timeout: 5_000 });
  // PERMISSION_DENIED (1), not a timeout.
  expect(
    await page.evaluate(() => (window as unknown as { __geoErrors: number[] }).__geoErrors),
  ).toEqual([1]);
  await expect(page.getByText(/Sharing with the group until \d\d:\d\d/)).toBeVisible();
  expect(await groupStatus()).toMatchObject({ sharing: true, position: null });

  // Stop sharing cleanly.
  await page.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(page.getByText('Location sharing stopped.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share for 2 hours' })).toBeVisible();
  expect(await groupStatus()).toMatchObject({ sharing: false, position: null });

  // The rest of Travel Mode still works.
  await page.getByRole('button', { name: 'Check in' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Synced' })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(async () => {
      const a = await (await context.request.get(`/api/v1/trips/${t.tripId}/actuals`)).json();
      return a.items.filter((x: { type: string }) => x.type === 'checkin').length;
    })
    .toBe(1);
  expect(errors).toEqual([]);
  await cdp.send('Browser.resetPermissions', { browserContextId });
  await cdp.detach();
  await pageCdp.detach();
});
