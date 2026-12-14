import { defineConfig } from 'vitest/config';

// Stress tests run 1,000 simulations; allow headroom when the whole workspace tests in parallel.
export default defineConfig({ test: { testTimeout: 60_000 } });
