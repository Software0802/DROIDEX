// Hidden instance: the built sidecar on a temporary HOME and data folder, the built
// renderer under headless Chromium. Reads only the synthetic records the test seeded.
// Usage: node ui.mjs <tree> <seeded data dir> <screenshot.png>
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [root, seed, shot] = process.argv.slice(2);
const require = createRequire(join(root, 'package.json'));
const { chromium } = require('@playwright/test');
const WebSocket = createRequire(join(root, 'sidecar/package.json'))('ws');

const home = mkdtempSync(join(tmpdir(), 't118-ui-'));
console.log('home', home);
cpSync(seed, join(home, 'data'), { recursive: true });
const SIDE = 4171;
const WEB = 4170;
const token = randomBytes(32).toString('hex');
const env = {
  PATH: `${join(process.execPath, '..')}:/usr/bin:/bin`,
  HOME: home,
  TMPDIR: process.env.TMPDIR,
  LANG: 'en_US.UTF-8',
};
const children = [];
let log = '';
const until = async (check, what, ms = 30000) => {
  const from = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - from > ms) throw new Error(`timeout ${what}\n${log.slice(-2000)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
let browser;
try {
  const side = spawn(process.execPath, [join(root, 'sidecar/dist/sidecar.mjs')], {
    cwd: home,
    env: {
      ...env,
      BRIDGE_TOKEN: token,
      CANVAS_ASSET_SECRET: randomBytes(32).toString('hex'),
      BRIDGE_PORT: String(SIDE),
      DROIDEX_USER_DATA_DIR: join(home, 'data'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(side);
  side.stdout.on('data', (data) => (log += data));
  side.stderr.on('data', (data) => (log += data));
  await until(() => /SIDECAR_READY/.test(log), 'sidecar');
  const vite = join(root, 'node_modules/vite/bin/vite.js');
  children.push(
    spawn(
      process.execPath,
      [vite, 'preview', '--host', '127.0.0.1', '--port', String(WEB), '--strictPort'],
      { cwd: root, stdio: 'ignore' },
    ),
  );
  await until(
    () => fetch(`http://127.0.0.1:${WEB}`).then((r) => r.ok, () => false),
    'web',
  );
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      const url = new URL(socket.url());
      url.port = String(SIDE);
      url.searchParams.set('token', token);
      const upstream = new WebSocket(url.href);
      const queued = [];
      upstream.on('open', () => queued.splice(0).forEach((m) => upstream.send(m)));
      socket.onMessage((m) => (upstream.readyState === 1 ? upstream.send(m) : queued.push(m)));
      upstream.on('message', (m, binary) => socket.send(binary ? m : String(m)));
      upstream.on('close', () => socket.close().catch(() => {}));
      socket.onClose(() => upstream.close());
    },
  );
  await page.goto(`http://127.0.0.1:${WEB}/`);
  await page.getByTestId('sidebar-project').filter({ hasText: 'Release' }).click();
  await page.getByTestId('project-task').first().waitFor();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: shot });
  // Headings and rows in the order the panel shows them.
  const listed = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="project-task"]');
    const panel = row.closest('[data-testid="project-tasks"]') ?? row.closest('ul').parentElement.parentElement;
    return panel.innerText;
  });
  writeFileSync(shot.replace(/\.png$/, '.txt'), `${listed}\n`);
  console.log(listed);
} finally {
  await browser?.close();
  for (const child of children) child.kill();
}
