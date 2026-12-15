// Visual review: signs up a fresh user, creates a trip and captures key screens.
// node e2e/review.mjs <outDir> [width] [height] [only]
import { chromium } from '@playwright/test';

const [, , out = '../../tmp/review', w = '1440', h = '900', only = ''] = process.argv;
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const context = await browser.newContext({
  viewport: { width: Number(w), height: Number(h) },
  baseURL: 'http://localhost:3000',
  isMobile: Number(w) < 600,
  hasTouch: Number(w) < 600,
});
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on(
  'console',
  (m) => m.type() === 'error' && problems.push(`[console] ${m.text().slice(0, 200)}`),
);

const email = `review-${Date.now()}@example.test`;
await context.request.post('/api/auth/sign-up/email', {
  data: { name: 'Riya Sharma', email, password: 'correct-horse-battery-staple' },
  headers: { origin: 'http://localhost:3000' },
});
let link;
for (let i = 0; i < 40 && !link; i++) {
  const list = await (
    await context.request.get(
      `http://localhost:58025/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
    )
  ).json();
  if (list.messages?.[0])
    link = String(
      (
        await (
          await context.request.get(`http://localhost:58025/api/v1/message/${list.messages[0].ID}`)
        ).json()
      ).Text,
    ).match(/http:\/\/localhost:3000(\S+)/)?.[1];
  else await new Promise((r) => setTimeout(r, 250));
}
await context.request.get(link, { maxRedirects: 0 }).catch(() => {});
await context.request.post('/api/auth/sign-in/email', {
  data: { email, password: 'correct-horse-battery-staple' },
  headers: { origin: 'http://localhost:3000' },
});
const trip = await (
  await context.request.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } })
).json();
await context.request.put(`/api/v1/trips/${trip.tripId}/me/private`, {
  data: { budgetMinor: 750000 },
});

const shots = [
  ['dashboard', '/dashboard', []],
  ['studio', `/trips/${trip.tripId}`, []],
  ['studio-group', `/trips/${trip.tripId}`, [['tab', 'Group']]],
  ['studio-history', `/trips/${trip.tripId}`, [['tab', 'History']]],
  ['studio-money', `/trips/${trip.tripId}`, [['tab', 'Money']]],
  ['studio-stress', `/trips/${trip.tripId}`, [['tab', 'Stress']]],
  ['discover', '/discover', []],
  [
    'plan-new',
    `/plan/new?prompt=${encodeURIComponent('Five college friends want four days in February. Three start in Delhi, one in Lucknow and one in Jaipur. We have ₹8,000 each. We want mountains, adventure, good food and somewhere peaceful. Everyone must be back for Monday morning classes. One person wants to avoid overnight buses.')}`,
    [],
  ],
  ['settings', '/settings', []],
  ['explore', '/explore', []],
  ['travel', `/trips/${trip.tripId}/travel`, []],
  ['memories', `/trips/${trip.tripId}/memories`, [['click', 'Create my recap']]],
];
for (const [name, path, actions] of shots) {
  if (only && !only.split(',').includes(name)) continue;
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(name.startsWith('studio') ? 7000 : 2500);
  for (const [kind, arg] of actions) {
    if (kind === 'click') {
      await page
        .getByRole('button', { name: arg })
        .click()
        .catch(() => {});
      await page.waitForTimeout(3000);
    }
    if (kind === 'tab') {
      if (Number(w) < 768)
        await page
          .getByRole('button', { name: /What if · Itinerary/ })
          .click()
          .catch(() => {});
      await page.getByRole('tab', { name: arg }).locator('visible=true').first().click();
      await page.waitForTimeout(1500);
    }
  }
  await page.screenshot({ path: `${out}/${name}-${w}.png` });
  console.log(`shot ${name}`);
}
console.log(problems.length ? problems.join('\n') : 'no page errors');
await browser.close();
