import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'walk.spec.ts',
  workers: 1,
  reporter: 'list',
  outputDir: process.env.T148_DIR + '/results',
  use: { baseURL: 'http://127.0.0.1:4140', headless: true },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4140 --strictPort',
    cwd: '../..',
    url: 'http://127.0.0.1:4140',
  },
});
