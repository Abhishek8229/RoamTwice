// Lists the production build's static assets so Travel Mode can cache everything a full offline
// reload needs (browsers may load some chunks from memory without the service worker seeing them).
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const staticDir = join(root, '.next', 'static');
const files = [];
async function walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p);
    else if (/\.(js|css|woff2)$/.test(e.name)) files.push(p);
  }
}
await walk(staticDir);
const buildId = (await readFile(join(root, '.next', 'BUILD_ID'), 'utf8')).trim();
const assets = files
  .map((f) => '/_next/static/' + relative(staticDir, f).split(sep).join('/'))
  .sort();
await writeFile(join(root, 'public', 'sw-assets.json'), JSON.stringify({ buildId, assets }) + '\n');
console.log(`sw-assets.json: ${assets.length} assets for build ${buildId}`);
