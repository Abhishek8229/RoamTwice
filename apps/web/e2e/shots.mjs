// Visual review helper: node e2e/shots.mjs <path> [width] [height] [waitMs] [out]
// Captures a screenshot and prints console errors / failed requests for the page.
import { chromium } from '@playwright/test';

const [, , path = '/', w = '1440', h = '900', wait = '4000', out = 'shot.png', actions = ''] =
  process.argv;
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
const problems = [];
page.on(
  'console',
  (m) =>
    (m.type() === 'error' || m.type() === 'warning') &&
    problems.push(`[${m.type()}] ${m.text().slice(0, 300)}`),
);
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) =>
  problems.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`),
);
page.on('response', (r) => r.status() >= 400 && problems.push(`[http ${r.status()}] ${r.url()}`));
await page.goto(`http://localhost:3000${path}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(Number(wait));
for (const a of actions.split(';').filter(Boolean)) {
  const [kind, ...rest] = a.split(':');
  const arg = rest.join(':');
  if (kind === 'click') await page.getByRole('button', { name: arg }).first().click();
  if (kind === 'text') await page.getByText(arg).first().click();
  if (kind === 'select') {
    const [label, value] = arg.split('=');
    await page.getByLabel(label).selectOption(value);
  }
  if (kind === 'key') await page.keyboard.press(arg);
  if (kind === 'slider') {
    const [name, steps] = arg.split('=');
    const s = page.getByRole('slider', { name }).first();
    await s.focus();
    for (let i = 0; i < Number(steps); i++) await page.keyboard.press('ArrowRight');
  }
  if (kind === 'wait') await page.waitForTimeout(Number(arg));
  if (kind === 'tab') await page.getByRole('tab', { name: arg }).click();
}
await page.screenshot({ path: out });
console.log(problems.length ? problems.join('\n') : 'no console errors');
await browser.close();
