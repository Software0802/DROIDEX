// Three hidden copies side by side: the reported commit, and that commit with
// each candidate one-line fix. Run from the exported copy; see README.md.
import { defineConfig, devices } from '@playwright/test';

const root = process.env.T83_ROOT ?? '..';
const copies = [
  { name: 'reported', dir: 'tree', port: 4140 },
  { name: 'fix-shared-id', dir: 'tree-a', port: 4141 },
  { name: 'fix-row-only', dir: 'tree-b', port: 4142 },
];

export default defineConfig({
  testDir: './tests/integration',
  testMatch: 'sidebar-selection.spec.ts',
  globalSetup: './tools/test-lock.mjs',
  fullyParallel: true,
  workers: 4,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [['list']],
  outputDir: `${root}/results`,
  webServer: copies.map(({ dir, port }) => ({
    command: `npx vite preview --host 127.0.0.1 --port ${String(port)} --strictPort`,
    cwd: `${root}/${dir}`,
    url: `http://127.0.0.1:${String(port)}`,
    reuseExistingServer: false,
  })),
  projects: copies.map(({ name, port }) => ({
    name,
    use: {
      ...devices['Desktop Chrome'],
      baseURL: `http://127.0.0.1:${String(port)}`,
      headless: true,
      colorScheme: 'dark' as const,
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
    },
  })),
});
