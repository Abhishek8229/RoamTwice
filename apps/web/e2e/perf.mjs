// Browser performance probe against a running production build (pnpm build + start).
//   node e2e/perf.mjs [baseUrl]
// Reports LCP/CLS (median of PERF_RUNS loads, default 5) for the landing page and the sample simulator on a throttled mobile profile,
// playback frame rate, and seek feedback latency (key press → scrubber value updated).
// Chromium here renders WebGL in software (SwiftShader); GPU numbers on real devices differ.
import { chromium, devices } from '@playwright/test';
import os from 'node:os';

const base = process.argv[2] ?? 'http://localhost:3000';
const gpu = process.env.PERF_GPU === '1';
const browser = await chromium.launch({
  args: gpu
    ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

async function vitalsOnce(path, profile) {
  const context = await browser.newContext(profile.context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  if (profile.cpu) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  if (profile.net) await cdp.send('Network.emulateNetworkConditions', profile.net);
  await page.addInitScript(() => {
    window.__lcp = 0;
    window.__lcpEl = '';
    window.__cls = 0;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        window.__lcp = e.startTime;
        const el = e.element;
        window.__lcpEl = el
          ? `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}"`
          : e.url || '(removed)';
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(base + path, { waitUntil: 'load' });
  await page.waitForTimeout(4000);
  const r = await page.evaluate(() => ({
    lcpMs: Math.round(window.__lcp),
    fcpMs: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0),
    cls: +window.__cls.toFixed(3),
    lcpElement: window.__lcpEl,
  }));
  await context.close();
  return r;
}

// Single loads vary by a second or more on the throttled profile (software rendering shares the
// CPU), so each figure is the median of PERF_RUNS fresh-context loads (default 5).
const runs = Math.max(1, Number(process.env.PERF_RUNS ?? 5));
async function vitals(path, profile) {
  const all = [];
  for (let i = 0; i < runs; i++) all.push(await vitalsOnce(path, profile));
  const med = (k) => [...all].sort((a, b) => a[k] - b[k])[Math.floor((all.length - 1) / 2)][k];
  const byLcp = [...all].sort((a, b) => a.lcpMs - b.lcpMs);
  return {
    lcpMs: med('lcpMs'),
    cls: med('cls'),
    fcpMs: med('fcpMs'),
    lcpElement: byLcp[Math.floor((all.length - 1) / 2)].lcpElement,
    runs: all.map((r) => `${r.lcpMs}/${r.cls}`).join(' '),
  };
}
async function playback() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${base}/play/jaipur`, { waitUntil: 'load' });
  await page.getByRole('button', { name: 'Play', exact: true }).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Play', exact: true }).first().click();
  const fps = await page.evaluate(
    () =>
      new Promise((res) => {
        const times = [];
        const start = performance.now();
        const step = (t) => {
          times.push(t);
          if (t - start < 5000) requestAnimationFrame(step);
          else {
            const gaps = times.slice(1).map((x, i) => x - times[i]);
            gaps.sort((a, b) => a - b);
            res({
              fps: +(times.length / ((t - start) / 1000)).toFixed(1),
              p95FrameMs: +gaps[Math.floor(gaps.length * 0.95)].toFixed(1),
            });
          }
        };
        requestAnimationFrame(step);
      }),
  );
  await page.keyboard.press('Space'); // pause
  const slider = page.getByRole('slider', { name: /Trip time/ });
  await slider.focus();
  const seeks = [];
  for (let i = 0; i < 40; i++) {
    const ms = await page.evaluate(
      () =>
        new Promise((res) => {
          const el = document.querySelector('[role="slider"][aria-label^="Trip time"]');
          const before = el.getAttribute('aria-valuenow');
          const t0 = performance.now();
          const obs = new MutationObserver(() => {
            if (el.getAttribute('aria-valuenow') !== before) {
              obs.disconnect();
              requestAnimationFrame(() => res(performance.now() - t0));
            }
          });
          obs.observe(el, { attributes: true });
          el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        }),
    );
    seeks.push(ms);
  }
  seeks.sort((a, b) => a - b);
  await context.close();
  return {
    ...fps,
    seekFeedbackMs: {
      p50: +seeks[Math.floor(seeks.length / 2)].toFixed(1),
      p95: +seeks[Math.floor(seeks.length * 0.95)].toFixed(1),
    },
  };
}

const mobile = {
  context: { ...devices['Pixel 7'] },
  cpu: 4,
  net: {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  },
};
const desktop = { context: { viewport: { width: 1440, height: 900 } } };
const report = {
  measuredAt: new Date().toISOString(),
  machine: {
    cpu: os.cpus()[0]?.model.trim(),
    cores: os.cpus().length,
    renderer: gpu ? 'hardware (ANGLE D3D11)' : 'SwiftShader (software WebGL)',
  },
  mobileProfile: 'Pixel 7 viewport, 4x CPU slowdown, 150 ms RTT, 1.6 Mbps down (Fast 3G-like)',
  runsPerFigure: runs,
  landing: { mobile: await vitals('/', mobile), desktop: await vitals('/', desktop) },
  simulator: {
    mobile: await vitals('/play/jaipur', mobile),
    desktop: await vitals('/play/jaipur', desktop),
  },
  // PERF_VITALS_ONLY=1 skips the playback run (quicker when iterating on load performance).
  playbackDesktop: process.env.PERF_VITALS_ONLY === '1' ? null : await playback(),
};
console.log(JSON.stringify(report, null, 2));
await browser.close();
