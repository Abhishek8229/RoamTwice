import { defineConfig } from 'vitest/config';

// Real PostgreSQL + PostGIS + pgvector. Uses TEST_DATABASE_URL (database name must end in _test).
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['test/integration/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
