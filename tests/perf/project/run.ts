// The Project perf scenario, against the budgets the Project redesign was
// planned with. Counts are gates and fail the run; timings are only reported.
// It measures the built app, so run `npm run build:renderer` first. Writes
// reports/perf/project.{json,md}.
//
//   npm run perf:project

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { measureSidecar } from './sidecar';
import { measureUi } from './ui';

interface Row {
  metric: string;
  /** Measured before the redesign, on the same seeds; null where there was nothing to measure. */
  before: number | null;
  now: number;
  limit: number;
  gate: boolean;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('No port is free.'));
      });
    });
  });

/** Serves `dist` while `work` runs. */
async function preview<T>(work: (url: string) => Promise<T>): Promise<T> {
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}/`;
  const vite = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      'preview',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--strictPort',
    ],
    { stdio: 'ignore' },
  );
  try {
    for (let tries = 0; ; tries += 1) {
      if (
        await fetch(url).then(
          (reply) => reply.ok,
          () => false,
        )
      )
        break;
      if (tries > 200) throw new Error('The preview server did not start.');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return await work(url);
  } finally {
    vite.kill();
  }
}

function startupBytes() {
  const out = execFileSync(process.execPath, ['tools/check-bundle-budgets.mjs'], {
    encoding: 'utf8',
  });
  const bytes = (label: string) => {
    const found = new RegExp(`${label}: (\\d+) bytes`).exec(out);
    if (!found) throw new Error(`The bundle check printed no "${label}".`);
    return Number(found[1]);
  };
  return { js: bytes('Initial renderer JS'), css: bytes('Initial CSS') };
}

async function main() {
  if (!existsSync(join('dist', 'index.html'))) throw new Error('Run npm run build:renderer first.');
  const bytes = startupBytes();
  const sidecar = await measureSidecar();
  const browser = await chromium.launch();
  const ui = await preview((url) => measureUi(browser, url)).finally(() => browser.close());

  const gate = (metric: string, before: number | null, now: number, limit: number): Row => ({
    metric,
    before,
    now,
    limit,
    gate: true,
  });
  const advisory = (metric: string, before: number | null, now: number, limit: number): Row => ({
    metric,
    before,
    now: Math.round(now * 10) / 10,
    limit,
    gate: false,
  });
  const rows = [
    gate('startup script, bytes', 1_591_949, bytes.js, 1_592_000),
    gate('startup styles, bytes', 127_171, bytes.css, 128_000),
    gate('task rows mounted, 200 tasks all open', 200, ui.mountedRows, 80),
    gate('other rows changed by one report', null, ui.otherRowsChanged, 0),
    gate('snapshot of 20 × 200 tasks, bytes', 1_104_291, sidecar.snapshotBytes, 1_159_505),
    gate('reads or queries per access check', null, sidecar.accessTouches, 0),
    advisory('switch Project, p95 ms', 166, ui.switchP95Ms, 200),
    advisory('first open of a Project, ms', 482, ui.firstOpenMs, 600),
    advisory('long tasks over 50 updates', 0, ui.longTasks, 0),
    advisory('search of 2,000 files, p95 ms', 2.7, sidecar.searchMs, 5),
    advisory('context of 40 notes, p95 ms', 4.4, sidecar.startPackMs, 20),
    advisory('usage of 500,000 records, p95 ms', null, sidecar.usageMs, 50),
  ];
  const verdict = (row: Row) => (row.now <= row.limit ? 'ok' : row.gate ? 'FAIL' : 'over');
  const table = [
    '| Metric | Before | Now | Limit | Kind | Result |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (row) =>
        `| ${row.metric} | ${String(row.before ?? '—')} | ${String(row.now)} | ${String(row.limit)} | ${row.gate ? 'gate' : 'advisory'} | ${verdict(row)} |`,
    ),
  ].join('\n');
  const machine = `${cpus()[0]?.model ?? 'unknown CPU'}, Node ${process.version}`;
  mkdirSync(join('reports', 'perf'), { recursive: true });
  writeFileSync(
    join('reports', 'perf', 'project.md'),
    `# Project perf\n\n${machine}\n\n${table}\n`,
  );
  writeFileSync(
    join('reports', 'perf', 'project.json'),
    `${JSON.stringify({ machine, rows, ui, sidecar }, null, 2)}\n`,
  );
  console.log(table);
  if (rows.some((row) => verdict(row) === 'FAIL')) process.exitCode = 1;
}

await main();
