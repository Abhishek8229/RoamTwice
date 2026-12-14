import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from 'dotenv';

/** Apply every migration to the isolated test database before the suite runs. */
export default function setup() {
  config({ path: resolve(import.meta.dirname, '../../../../.env'), quiet: true });
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test(\?|$)/.test(url))
    throw new Error('TEST_DATABASE_URL must point at a database whose name ends in _test');
  execSync('pnpm exec prisma migrate deploy', {
    cwd: resolve(import.meta.dirname, '../..'),
    env: { ...process.env, MIGRATION_DATABASE_URL: url },
    stdio: 'inherit',
  });
}
