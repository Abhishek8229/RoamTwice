import { expect, test } from '@playwright/test';
import { signUpVerified } from './helpers';

/** F11: private recap → deterministic preview → server-rendered MP4 → sanitised share → revoke. */
test('recap renders a real vertical video and a share can be revoked', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(240_000);
  await signUpVerified(context, 'Memoirist');
  const t = await (
    await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
  ).json();
  await page.goto(`/trips/${t.tripId}/memories`);
  await page.getByRole('button', { name: 'Create my recap' }).click();
  await expect(page.getByRole('img', { name: /Recap preview/ })).toBeVisible();
  await expect(page.getByText('Planned spend').first()).toBeVisible();

  await page.getByRole('button', { name: 'Render video' }).click();
  await expect(page.getByRole('link', { name: 'Download MP4' })).toBeVisible({ timeout: 180_000 });
  const { url } = await (await context.request.get(`/api/v1/trips/${t.tripId}/recap/video`)).json();
  const bytes = await (await context.request.get(url)).body();
  expect(bytes.length).toBeGreaterThan(50_000);
  expect(bytes.subarray(4, 8).toString()).toBe('ftyp'); // MP4 container

  // Share a sanitised version, open it as an unrelated visitor, then revoke.
  await page.getByRole('button', { name: 'Preview what is shared' }).click();
  await expect(page.getByText(/Never shared:/)).toBeVisible();
  await page.getByRole('button', { name: 'Publish' }).click();
  const link = page.getByRole('link', { name: /^\/p\// });
  await expect(link).toBeVisible();
  const slug = (await link.textContent())!.replace('/p/', '');
  const visitor = await browser.newContext();
  const v = await visitor.newPage();
  await v.goto(`/p/${slug}`);
  await expect(v.getByRole('heading', { name: 'Jaipur weekend' })).toBeVisible();
  await expect(v.getByText('Memoirist')).toHaveCount(0);
  await page.getByRole('button', { name: 'Unpublish' }).click();
  await v.reload();
  await expect(v.getByText(/unpublished or has expired/)).toBeVisible();
  await visitor.close();
});
