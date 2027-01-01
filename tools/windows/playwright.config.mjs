import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'walk.spec.mjs',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
});
