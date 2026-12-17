import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FIXTURE_CLIENT_ID, FIXTURE_CLIENT_SECRET } from '../api/test/google-oauth-fixture.mjs';

// Never reuse an API/server without the controlled OAuth test provider.
const preload = pathToFileURL(
  fileURLToPath(new URL('../api/test/preload-google-oauth.mjs', import.meta.url)),
).href;
// E2E_BASE_URL points the suite at servers that are already running (e.g. a second checkout on other
// ports); the web servers below are then not started. Unset, the suite starts and uses :3000/:4000.
const external = process.env.E2E_BASE_URL;
const gpuArgs = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
];

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  testMatch: /.*\.spec\.ts/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: external ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { args: gpuArgs },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
      // The phone journeys run in the `mobile` project only.
      testIgnore: /mobile\.spec\.ts/,
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec\.ts/ },
    // Small cross-browser smoke subset. The SwiftShader flags above are Chromium-only.
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1440, height: 900 },
        launchOptions: { args: [] },
      },
      testMatch: /crossbrowser\.spec\.ts/,
    },
    {
      name: 'webkit',
      use: {
        ...devices['Desktop Safari'],
        viewport: { width: 1440, height: 900 },
        launchOptions: { args: [] },
      },
      testMatch: /crossbrowser\.spec\.ts/,
    },
  ],
  webServer: external
    ? []
    : [
        {
          command: 'pnpm --filter @roamtwice/api start',
          url: 'http://localhost:4000/api/v1/health/live',
          // A fixed moderator account for the moderation journey (only for this test server).
          env: {
            ...(process.env as Record<string, string>),
            MODERATOR_EMAILS: 'moderator@e2e.example.test',
            GOOGLE_CLIENT_ID: FIXTURE_CLIENT_ID,
            GOOGLE_CLIENT_SECRET: FIXTURE_CLIENT_SECRET,
            NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + preload]
              .filter(Boolean)
              .join(' '),
          },
          reuseExistingServer: false,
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
          reuseExistingServer: false,
          timeout: 180_000,
          cwd: '../..',
        },
      ],
});
