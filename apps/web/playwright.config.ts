/// <reference types="node" />
import { defineConfig, devices } from '@playwright/test';
import { keyServerPort, previewPort } from './e2e/support/access.js';

const previewUrl = `http://127.0.0.1:${previewPort}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // One Worker: every test shares the preview's single local D1 database.
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: previewUrl,
    trace: 'on-first-retry',
  },
  projects: [
    { name: 'Desktop Chrome', use: { ...devices['Desktop Chrome'] } },
    { name: 'Pixel 5', use: { ...devices['Pixel 5'] } },
  ],
  webServer: [
    {
      command: 'npx tsx e2e/support/access.ts',
      url: `http://127.0.0.1:${keyServerPort}/cdn-cgi/access/certs`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'npx tsx e2e/support/preview.ts',
      url: previewUrl,
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
});
