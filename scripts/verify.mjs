#!/usr/bin/env node
/**
 * Full local verification, in the same order as CI. Records command, revision, result and
 * duration to reports/local/verify-<timestamp>.json (gitignored). Skips must be explicit:
 *   pnpm verify -- --skip=e2e,optimizer
 */
import { execSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const skip = new Set(
  (process.argv.find((a) => a.startsWith('--skip=')) ?? '--skip=')
    .slice(7)
    .split(',')
    .filter(Boolean),
);
const steps = [
  ['secrets', 'pnpm secrets:scan'],
  ['format', 'pnpm format:check'],
  ['generate', 'pnpm db:generate'],
  ['lint', 'pnpm lint'],
  ['typecheck', 'pnpm typecheck'],
  ['unit', 'pnpm test'],
  ['migrate', 'pnpm db:migrate'],
  ['seed', 'pnpm db:seed'],
  ['integration', 'pnpm test:integration'],
  ['optimizer', 'pnpm test:optimizer'],
  ['build', 'pnpm build'],
  ['e2e', 'pnpm test:e2e'],
];
const rev = execSync('git rev-parse --short HEAD').toString().trim();
const dirty = execSync('git status --porcelain').toString().trim().length > 0;
const results = [];
let failed = false;
for (const [id, cmd] of steps) {
  if (skip.has(id)) {
    results.push({ id, cmd, result: 'skipped', reason: 'requested with --skip' });
    console.log(`⏭  ${id} (skipped)`);
    continue;
  }
  const t0 = Date.now();
  console.log(`▶  ${id}: ${cmd}`);
  const r = spawnSync(cmd, { shell: true, stdio: 'inherit' });
  const ms = Date.now() - t0;
  const ok = r.status === 0;
  results.push({ id, cmd, result: ok ? 'passed' : 'failed', ms });
  console.log(`${ok ? '✔' : '✖'}  ${id} ${(ms / 1000).toFixed(1)} s`);
  if (!ok) {
    failed = true;
    break;
  }
}
mkdirSync('reports/local', { recursive: true });
const file = `reports/local/verify-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(
  file,
  JSON.stringify(
    {
      revision: rev,
      dirty,
      node: process.version,
      platform: process.platform,
      at: new Date().toISOString(),
      results,
    },
    null,
    2,
  ),
);
console.log(`\n${failed ? 'FAILED' : 'All steps passed'} — report: ${file}`);
process.exit(failed ? 1 : 0);
