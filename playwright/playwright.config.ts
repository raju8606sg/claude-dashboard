import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 120_000,
  workers: 1,        // one profile at a time
  reporter: 'list',
  use: {
    headless: true,
  },
});
