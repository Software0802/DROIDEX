import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: ['installed.spec.mjs', 'login.spec.mjs'],
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
});
