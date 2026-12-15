#!/usr/bin/env node
/**
 * Backup/restore rehearsal against the local Compose database (never a remote one).
 *  1. pg_dump -Fc of `roamtwice` inside the postgres container
 *  2. restore into a scratch database `roamtwice_restore_check`
 *  3. compare row counts of every table and the applied migration list
 *  4. drop the scratch database
 * Prints a short report and exits non-zero on any mismatch. Usage: node scripts/rehearse-restore.mjs
 */
import { execFileSync } from 'node:child_process';

const SCRATCH = 'roamtwice_restore_check';
const sh = (cmd) =>
  execFileSync('docker', ['compose', 'exec', '-T', 'postgres', 'sh', '-c', cmd], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const psql = (db, sql) =>
  sh(`psql -U roamtwice -d ${db} -At -F '|' -c "${sql.replace(/"/g, '\\"')}"`).trim();

const started = Date.now();
const tables = psql(
  'roamtwice',
  "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE 'spatial_ref_sys' ORDER BY 1",
)
  .split('\n')
  .filter(Boolean);
const countSql = tables.map((t) => `SELECT '${t}', count(*) FROM "${t}"`).join(' UNION ALL ');

const before = psql('roamtwice', countSql);
sh('pg_dump -U roamtwice -d roamtwice -Fc -f /tmp/rehearsal.dump');
const size = sh('stat -c %s /tmp/rehearsal.dump').trim();
sh(`dropdb -U roamtwice --if-exists ${SCRATCH} && createdb -U roamtwice ${SCRATCH}`);
try {
  sh(`pg_restore -U roamtwice -d ${SCRATCH} --no-owner --exit-on-error /tmp/rehearsal.dump`);
  const after = psql(SCRATCH, countSql);
  const migA = psql('roamtwice', 'SELECT migration_name FROM _prisma_migrations ORDER BY 1');
  const migB = psql(SCRATCH, 'SELECT migration_name FROM _prisma_migrations ORDER BY 1');
  const ok = before === after && migA === migB;
  const rows = before
    .split('\n')
    .map((l) => l.split('|'))
    .reduce((a, [, n]) => a + Number(n), 0);
  console.info(
    JSON.stringify(
      {
        result: ok ? 'restore verified' : 'MISMATCH',
        tables: tables.length,
        rows,
        migrations: migA.split('\n').length,
        dumpBytes: Number(size),
        seconds: Math.round((Date.now() - started) / 100) / 10,
        at: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  if (!ok) {
    console.error('before:\n' + before + '\nafter:\n' + after);
    process.exitCode = 1;
  }
} finally {
  sh(`dropdb -U roamtwice --if-exists ${SCRATCH}; rm -f /tmp/rehearsal.dump`);
}
