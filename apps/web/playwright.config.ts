import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // In CI, failures are also written as annotations on the run.
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: 'http://localhost:3100',
    // Locally this can use the installed Edge; CI installs Chromium.
    ...(process.env.CI ? {} : { channel: 'msedge' }),
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node e2e/stack.mjs',
    url: 'http://localhost:3199',
    timeout: 240_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
