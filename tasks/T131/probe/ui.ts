// The real page against the offline sidecar, in a browser without a window.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { lab, listen, repo, ROOT, sidecar, Team, until } from './lab.ts';
const require = createRequire(join(ROOT, 'package.json'));
const { chromium } = require('@playwright/test');
const WebSocket = createRequire(join(ROOT, 'sidecar/package.json'))('ws');
export const SHOTS = join(ROOT, 'tasks/T131/shots');
mkdirSync(SHOTS, { recursive: true });

export async function open(key: string, harness: 'claude' | 'codex', web = 4105) {
  await listen();
  const l = lab(`ui-${harness}`);
  const s = await sidecar(l);
  const team = await Team.create(s, l, key, harness, repo(l, 'app').dir);
  await team.start();
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(web), '--strictPort'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  process.on('exit', () => vite.kill());
  let ready = false;
  vite.stdout.on('data', (d) => (ready ||= /Local/.test(String(d))));
  await until('the page server', () => ready);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  // The page outside the desktop app looks for its sidecar on a fixed port; this is the one that runs.
  await page.routeWebSocket(/127\.0\.0\.1:8765|localhost:8765/, (route: any) => {
    const url = new URL(route.url());
    url.port = String(s.port);
    url.searchParams.set('token', s.token);
    const up = new WebSocket(url.href);
    const early: string[] = [];
    up.on('open', () => early.splice(0).forEach((m) => up.send(m)));
    up.on('message', (d: Buffer) => route.send(String(d)));
    up.on('close', () => route.close());
    route.onMessage((m: string) => (up.readyState === 1 ? up.send(m) : early.push(m)));
    route.onClose(() => up.close());
  });
  await page.goto(`http://127.0.0.1:${web}/`, { waitUntil: 'domcontentloaded' });
  const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
  return { l, s, team, page, shot, close: async () => (await browser.close(), vite.kill()) };
}
