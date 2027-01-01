// One isolated DROIDEX for the walk-through: the built sidecar and page, a fake
// Codex, its own HOME, no network beyond localhost and no keychain.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
export const WORK = '/private/tmp/t95-walk';
export const WEB = 4130;
export const SIDE = 4131;
const require = createRequire(join(root, 'package.json'));
export const { chromium, expect } = require('@playwright/test');
export const WebSocket = createRequire(join(root, 'sidecar/package.json'))('ws');

export function newHome() {
  mkdirSync(WORK, { recursive: true });
  const home = mkdtempSync(join(WORK, 'home-'));
  mkdirSync(join(home, '.codex', 'sessions'), { recursive: true });
  mkdirSync(join(home, '.agents', 'skills', 'release-notes'), { recursive: true });
  writeFileSync(
    join(home, '.agents', 'skills', 'release-notes', 'SKILL.md'),
    '---\nname: release-notes\ndescription: Write release notes.\n---\n\nSKILLMARK: lead with what changed.\n',
  );
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const git = (...args) =>
    execFileSync('git', [
      '-C',
      repo,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      ...args,
    ]);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'a');
  git('add', '.');
  git('commit', '-qm', 'a');
  return home;
}

export async function until(test, label, timeout = 20_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const found = await test();
    if (found) return found;
    if (Date.now() > end) throw new Error(`timeout: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
}

const profile = () => {
  const user = `/Users/${process.env.USER}`;
  const path = join(WORK, 'deny.sb');
  writeFileSync(
    path,
    `(version 1)(allow default)
(allow process-exec (with no-sandbox) (literal "/bin/ps"))
(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))
(deny process-exec (literal "/usr/bin/security"))
(deny mach-lookup (global-name "com.apple.SecurityServer")(global-name "com.apple.securityd.xpc")(global-name "com.apple.securityd"))
(deny file-read* (subpath "${user}/.claude")(subpath "${user}/.codex")(subpath "${user}/Library/Application Support")(subpath "${user}/Library/Keychains"))
(deny file-write* (subpath "${user}"))
`,
  );
  return path;
};

export async function startSidecar(home, sidecar = join(root, 'sidecar/dist/sidecar.mjs')) {
  const token = randomBytes(32).toString('hex');
  const side = spawn('/usr/bin/sandbox-exec', ['-f', profile(), process.execPath, sidecar], {
    cwd: home,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    env: {
      CODEX_PATH: join(root, 'tasks/T95/scripts/fake-codex.mjs'),
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      LANG: 'en_US.UTF-8',
      DROIDEX_USER_DATA_DIR: join(home, 'data'),
      BRIDGE_PORT: String(SIDE),
      BRIDGE_TOKEN: token,
      CANVAS_ASSET_SECRET: randomBytes(32).toString('hex'),
    },
  });
  let log = '';
  side.stdout.on('data', (chunk) => (log += chunk));
  side.stderr.on('data', (chunk) => (log += chunk));
  await until(() => log.includes('SIDECAR_READY'), `sidecar\n${log.slice(-2000)}`);
  const stop = async () => {
    if (side.exitCode !== null || side.signalCode !== null) return;
    const exited = once(side, 'exit');
    side.kill('SIGTERM');
    await exited;
  };
  return { token, stop, log: () => log };
}

export async function startWeb() {
  const web = spawn(
    process.execPath,
    [
      join(root, 'node_modules/vite/bin/vite.js'),
      'preview',
      '--host',
      '127.0.0.1',
      '--port',
      String(WEB),
      '--strictPort',
    ],
    { cwd: root, stdio: 'ignore' },
  );
  await until(
    () =>
      fetch(`http://127.0.0.1:${WEB}`).then(
        (r) => r.ok,
        () => false,
      ),
    'web',
  );
  return () => web.kill();
}

export async function openPage(browser, side, { mode = 'light', width = 1440, repo } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: mode });
  await context.addInitScript(
    ({ mode, repo }) => {
      localStorage.setItem('droid-theme', JSON.stringify({ mode }));
      localStorage.setItem('droid-draft-provider', 'codex');
      if (repo) localStorage.setItem('droid-workspaces', JSON.stringify([repo]));
    },
    { mode, repo },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.errors = [];
  page.on('pageerror', (error) => page.errors.push(String(error)));
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      const url = new URL(socket.url());
      url.hostname = '127.0.0.1';
      url.port = String(SIDE);
      url.searchParams.set('token', side.token);
      const target = new WebSocket(url.href);
      const queued = [];
      target.on('open', () => queued.splice(0).forEach((message) => target.send(message)));
      target.on('message', (message, binary) => socket.send(binary ? message : String(message)));
      target.on('close', () => socket.close().catch(() => {}));
      target.on('error', () => {});
      socket.onClose(() => target.close());
      socket.onMessage((message) =>
        target.readyState === 1 ? target.send(message) : queued.push(message),
      );
    },
  );
  await page.goto(`http://127.0.0.1:${WEB}/`);
  return page;
}

export const codexLog = (home) => {
  const file = join(home, 'codex-log.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
};
