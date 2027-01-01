import path from 'node:path';
import process from 'node:process';
import { defineConfig } from '@playwright/test';

const evidence = process.env.EVIDENCE_DIR;
const run = process.env.DROIDEX_WALK_RUN;

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.mjs',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: path.join(evidence, 'results', run),
  reporter: [['list'], ['html', { outputFolder: path.join(evidence, 'report', run), open: 'never' }]],
});
