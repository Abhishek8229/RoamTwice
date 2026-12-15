#!/usr/bin/env node
/** Checks local prerequisites without printing secret values. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';

const results = [];
const check = (name, ok, hint) => results.push({ name, ok, hint });

function version(cmd, args = ['--version']) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: process.platform === 'win32',
    }).trim();
  } catch {
    return null;
  }
}

const node = process.versions.node;
check(`Node.js ${node}`, Number(node.split('.')[0]) === 24, 'Install Node.js 24 LTS (see .nvmrc)');
const pnpm = version('pnpm');
check(
  `pnpm ${pnpm ?? 'missing'}`,
  !!pnpm && Number(pnpm.split('.')[0]) >= 12,
  'corepack enable && corepack prepare pnpm@12.16.1 --activate',
);
const docker = version('docker', ['info', '--format', '{{.ServerVersion}}']);
check(
  `Docker engine ${docker ?? 'not reachable'}`,
  !!docker,
  'Start Docker Desktop (Windows/macOS) or the docker service (Linux)',
);
const uv = version('uv');
check(
  `uv ${uv ?? 'missing'} (optimizer only)`,
  !!uv,
  'Install uv: https://docs.astral.sh/uv/ — needed for services/optimizer',
);
check('.env present', existsSync('.env'), 'cp .env.example .env');

if (existsSync('.env')) {
  const env = Object.fromEntries(
    readFileSync('.env', 'utf8')
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
  );
  for (const key of ['DATABASE_URL', 'REDIS_URL', 'BETTER_AUTH_SECRET', 'APP_ENCRYPTION_KEY']) {
    check(`${key} set`, !!env[key], `Set ${key} in .env (value not shown)`);
  }
  if (env.BETTER_AUTH_SECRET)
    check(
      'BETTER_AUTH_SECRET length ≥ 32',
      env.BETTER_AUTH_SECRET.length >= 32,
      "Generate: node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\"",
    );
}

function port(p) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: p, timeout: 800 }, () => {
      s.destroy();
      resolve(true);
    });
    s.on('error', () => resolve(false));
    s.on('timeout', () => {
      s.destroy();
      resolve(false);
    });
  });
}
// Windows (Hyper-V / WinNAT) reserves dynamic TCP port ranges that move after a reboot. Docker then
// cannot publish a service port and the container starts without it, so check explicitly.
if (process.platform === 'win32') {
  const out = version('netsh', ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp']);
  const ranges = [...(out ?? '').matchAll(/^\s*(\d+)\s+(\d+)/gm)].map((m) => [+m[1], +m[2]]);
  for (const [name, p, envVar] of [
    ['Postgres', 25432, 'POSTGRES_PORT'],
    ['Redis', 26379, 'REDIS_PORT'],
    ['S3 (SeaweedFS)', 28333, 'S3_PORT'],
    ['Mailpit SMTP', 21025, 'SMTP_PORT'],
    ['Mailpit UI', 28025, 'MAILPIT_UI_PORT'],
    ['Web', 3000, 'WEB_PORT'],
    ['API', 4000, 'API_PORT'],
  ]) {
    const hit = ranges.find(([a, b]) => p >= a && p <= b);
    check(
      `${name} port ${p} not reserved by Windows`,
      !hit,
      hit &&
        `Port ${p} is inside the excluded range ${hit[0]}-${hit[1]}. Set ${envVar} (and the matching URL) in .env to a free port, or restart the "winnat" service.`,
    );
  }
}

for (const [name, p] of [
  ['Postgres', 25432],
  ['Redis', 26379],
  ['S3 (SeaweedFS)', 28333],
  ['Mailpit SMTP', 21025],
]) {
  check(`${name} on :${p}`, await port(p), 'pnpm infra:up');
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? '✔' : '✖'} ${r.name}${r.ok ? '' : `\n    → ${r.hint}`}`);
}
console.log(failed ? `\n${failed} check(s) need attention.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
