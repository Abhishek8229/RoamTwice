#!/usr/bin/env node
/**
 * Lightweight secret and oversized-file scan over tracked + staged files.
 * CI additionally runs gitleaks. Exits non-zero on findings.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const files = execFileSync('git', ['ls-files', '-c', '-o', '--exclude-standard'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean);

const PATTERNS = [
  ['AWS access key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['OpenAI-style key', /\bsk-(proj-)?[A-Za-z0-9_-]{32,}\b/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{32,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Slack token', /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/],
  ['Private key block', /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----/],
  ['Stripe live key', /\b(sk|rk)_live_[0-9a-zA-Z]{20,}\b/],
];
const ALLOW = [/^docs\/BUILD_BRIEF\.md$/, /^pnpm-lock\.yaml$/, /^services\/optimizer\/uv\.lock$/];
const MAX_BYTES = 4 * 1024 * 1024;
const findings = [];

for (const f of files) {
  if (ALLOW.some((r) => r.test(f))) continue;
  let size;
  try {
    size = statSync(f).size;
  } catch {
    continue;
  }
  if (size > MAX_BYTES)
    findings.push(`${f}: file is ${(size / 1048576).toFixed(1)} MiB (limit 4 MiB)`);
  if (size > 8 * 1024 * 1024 || /\.(png|jpe?g|webp|gif|ico|woff2?|pbf|gz|zip|mp4)$/i.test(f))
    continue;
  if (/(^|\/)\.env$/.test(f) || /(^|\/)\.env\.(?!example$)/.test(f))
    findings.push(`${f}: environment file must not be committed`);
  const text = readFileSync(f, 'utf8');
  for (const [name, re] of PATTERNS) {
    if (re.test(text)) findings.push(`${f}: possible ${name}`);
  }
}

if (findings.length) {
  console.error('Secret/size scan failed:\n' + findings.map((x) => `  - ${x}`).join('\n'));
  process.exit(1);
}
console.log(`Secret/size scan passed (${files.length} files).`);
