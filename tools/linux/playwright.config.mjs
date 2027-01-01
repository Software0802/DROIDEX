import path from 'node:path';
import process from 'node:process';
import { defineConfig } from '@playwright/test';

const evidence = process.env.EVIDENCE_DIR;

export default defineConfig({
  testDir: '.',
  testMatch: 'walk.spec.mjs',
  timeout: 420_000,
  expect: { timeout: 30_000 },
  outputDir: path.join(evidence, 'results'),
  reporter: [['list'], ['html', { outputFolder: path.join(evidence, 'report'), open: 'never' }]],
});
