import { defineConfig, devices } from '@playwright/test';

const reuse = !process.env.CI;
const gpuArgs = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
];

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { args: gpuArgs },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec\.ts/ },
  ],
  webServer: [
    {
      command: 'pnpm --filter @roamtwice/api start',
      url: 'http://localhost:4000/api/v1/health/live',
      // A fixed moderator account for the moderation journey (only for this test server).
      env: {
        ...(process.env as Record<string, string>),
        MODERATOR_EMAILS: 'moderator@e2e.example.test',
      },
      reuseExistingServer: reuse,
      timeout: 120_000,
      cwd: '../..',
    },
    // Recap rendering, stress runs and outbox fan-out need the job worker (same build CI ships).
    // E2E_EXTERNAL_WORKER=1 uses an already running worker instead (e.g. the container image).
    ...(process.env.E2E_EXTERNAL_WORKER
      ? []
      : [
          {
            command: 'pnpm --filter @roamtwice/worker start',
            wait: { stdout: /worker started/ },
            timeout: 120_000,
            cwd: '../..',
          },
        ]),
    {
      command: 'pnpm --filter @roamtwice/web start',
      url: 'http://localhost:3000',
      reuseExistingServer: reuse,
      timeout: 180_000,
      cwd: '../..',
    },
  ],
});
