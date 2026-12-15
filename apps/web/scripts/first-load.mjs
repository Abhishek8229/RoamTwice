// First-load asset sizes of prerendered routes, read from the production build (pnpm build).
//   node scripts/first-load.mjs [route ...]   (default: / and /play/jaipur)
// Next 16 no longer prints "First Load JS" in the build output; this sums the <script src> and
// stylesheet <link> assets referenced by each route's prerendered HTML (raw and gzip).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const next = join(root, '.next');
const routes = process.argv.slice(2).length ? process.argv.slice(2) : ['/', '/play/jaipur'];

const kb = (n) => +(n / 1024).toFixed(1);
for (const route of routes) {
  const file = route === '/' ? 'index.html' : `${route.slice(1)}.html`;
  const html = await readFile(join(next, 'server', 'app', file), 'utf8');
  // noModule polyfills are skipped by every browser that runs the app's modules.
  const js = [...html.matchAll(/<script([^>]*)src="(\/_next\/static\/[^"]+\.js)"([^>]*)>/g)]
    .filter((m) => !/noModule/i.test(m[1] + m[3]))
    .map((m) => m[2]);
  const css = [
    ...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="(\/_next\/static\/[^"]+\.css)"/g),
    ...html.matchAll(/<link[^>]+href="(\/_next\/static\/[^"]+\.css)"[^>]+rel="stylesheet"/g),
  ].map((m) => m[1]);
  const sum = async (list) => {
    let raw = 0;
    let gz = 0;
    for (const src of new Set(list)) {
      const buf = await readFile(join(next, 'static', src.replace('/_next/static/', '')));
      raw += buf.length;
      gz += gzipSync(buf).length;
    }
    return { files: new Set(list).size, rawKB: kb(raw), gzipKB: kb(gz) };
  };
  console.log(
    JSON.stringify({
      route,
      html: { gzipKB: kb(gzipSync(html).length) },
      js: await sum(js),
      css: await sum(css),
    }),
  );
}
