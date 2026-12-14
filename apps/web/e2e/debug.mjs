import { chromium } from '@playwright/test';
const b = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
p.on('console', (m) => console.log('console', m.type(), m.text().slice(0, 200)));
await p.goto('http://localhost:3000/play/jaipur', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(10000);
console.log(
  await p.evaluate(() => {
    const c = document.querySelector('canvas');
    const gl = document.createElement('canvas').getContext('webgl2');
    return (
      document.body.innerText.match(/Simplified 2D view[^)]*\)/)?.[0] +
      JSON.stringify({
        canvas: !!c,
        w: c?.width,
        h: c?.height,
        cls: c?.className,
        gl: !!gl,
        maps: document.querySelectorAll('.maplibregl-map').length,
      })
    );
  }),
);
await b.close();
