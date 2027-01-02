// T119 walkthrough in a hidden instance: built sidecar and renderer, headless
// Chromium, temporary HOME, a stand-in gh. Usage: node walk.cjs <work dir> <shots dir>
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '../../..');
const [work, shots] = process.argv.slice(2);
const { chromium } = createRequire(join(root, 'package.json'))('@playwright/test');
const WebSocket = createRequire(join(root, 'sidecar/package.json'))('ws');
const WEB = 4150;
const SIDE = 4151;
const seed = JSON.parse(readFileSync(join(work, 'seed.json'), 'utf8'));
const env = {
  PATH: `${__dirname}:${join(process.execPath, '..')}:/usr/bin:/bin`,
  HOME: work,
  TMPDIR: process.env.TMPDIR,
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/sh',
};
const pr = (conclusion) =>
  writeFileSync(
    join(work, 'prs.json'),
    JSON.stringify({
      [seed.T1.branch]: {
        number: 7,
        url: 'https://github.com/example/release/pull/7',
        title: 'T1 work',
        state: 'MERGED',
        isDraft: false,
        mergeable: 'UNKNOWN',
        reviewDecision: '',
        baseRefName: seed.branch,
        headRefOid: seed.T1.head,
        statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion }],
      },
    }),
  );
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let log = '';
let sidecar;
const until = async (check, what, ms = 30000) => {
  const from = Date.now();
  while (!(await check())) {
    if (Date.now() - from > ms) throw new Error(`timeout: ${what}\n${log.slice(-3000)}`);
    await pause(200);
  }
};
const token = randomBytes(32).toString('hex');
async function startSidecar() {
  log = '';
  sidecar = spawn(process.execPath, [join(root, 'sidecar/dist/sidecar.mjs')], {
    cwd: work,
    env: {
      ...env,
      BRIDGE_TOKEN: token,
      CANVAS_ASSET_SECRET: randomBytes(32).toString('hex'),
      BRIDGE_PORT: String(SIDE),
      DROIDEX_USER_DATA_DIR: join(work, 'data'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  sidecar.stdout.on('data', (data) => (log += data));
  sidecar.stderr.on('data', (data) => (log += data));
  await until(() => /SIDECAR_READY/.test(log), 'sidecar');
}
async function stopSidecar() {
  const gone = new Promise((done) => sidecar.once('exit', done));
  sidecar.kill();
  await gone;
}
const toolPhase = (name) =>
  console.log(
    execFileSync(process.execPath, ['--import', 'tsx', '../tasks/T119/walk/seed.ts', work, name], {
      cwd: join(root, 'sidecar'),
      env: { ...env, PATH: env.PATH },
      encoding: 'utf8',
    }),
  );

(async () => {
  mkdirSync(shots, { recursive: true });
  const web = spawn(
    process.execPath,
    [join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(WEB), '--strictPort'],
    { cwd: root, stdio: 'ignore' },
  );
  let browser;
  const errors = [];
  const open = async (scheme = 'light') => {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, colorScheme: scheme });
    const page = await context.newPage();
    // The app's theme is its own setting, not the system's.
    await page.addInitScript((mode) => {
      localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
    }, scheme);
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.routeWebSocket(
      (url) => url.searchParams.has('bridgeProtocol'),
      (socket) => {
        const url = new URL(socket.url());
        url.port = String(SIDE);
        url.searchParams.set('token', token);
        const upstream = new WebSocket(url.href);
        const queued = [];
        upstream.on('open', () => queued.splice(0).forEach((m) => upstream.send(m)));
        upstream.on('error', () => {});
        socket.onMessage((m) => (upstream.readyState === 1 ? upstream.send(m) : queued.push(m)));
        upstream.on('message', (m, binary) => socket.send(binary ? m : String(m)));
        upstream.on('close', () => socket.close().catch(() => {}));
        socket.onClose(() => upstream.close());
      },
    );
    await page.goto(`http://127.0.0.1:${WEB}/`);
    await page.getByTestId('sidebar-project').filter({ hasText: 'Release' }).click();
    await page.getByTestId('project-task').first().waitFor();
    return page;
  };
  const panel = (page) => page.getByTestId('project-tasks').innerText();
  const shot = async (page, name) => {
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(shots, `${name}.png`) });
    const text = await page.locator('[data-testid="project-tasks"], [data-testid="project-task-view"]').first().innerText();
    console.log(`\n===== ${name} =====\n${text}`);
  };
  try {
    await until(() => fetch(`http://127.0.0.1:${WEB}`).then((r) => r.ok, () => false), 'web');
    browser = await chromium.launch();

    // The pull request merged, but its check failed: nothing completes.
    pr('FAILURE');
    await startSidecar();
    let page = await open();
    await until(() => existsSync(join(work, 'gh-calls.log')) && readFileSync(join(work, 'gh-calls.log'), 'utf8').includes(seed.T1.branch), 'gh read');
    await shot(page, '01-merged-check-failed');

    // The pull request's merge, as the Project checkout would have it after a fetch.
    execFileSync(
      'git',
      ['-c', 'user.name=walk', '-c', 'user.email=walk@example.com', 'merge', '-q', '--no-ff', '-m', 'Merge PR #7', seed.T1.branch],
      { cwd: seed.cwd },
    );
    // The check passes; the next poll (every three minutes) completes the task.
    pr('SUCCESS');
    const from = Date.now();
    await until(async () => (await panel(page)).includes('Not accepted'), 'completed by DROIDEX', 220000);
    console.log(`completed after ${Math.round((Date.now() - from) / 1000)}s`);
    await shot(page, '02-completed-not-accepted');

    await page.getByRole('button', { name: /^Open 功能改动/ }).click();
    await page.getByRole('button', { name: 'Mark accepted' }).waitFor();
    await shot(page, '03-task-before-accept-light');
    const dark = await open('dark');
    await dark.getByRole('button', { name: /^Open 功能改动/ }).click();
    await shot(dark, '04-task-before-accept-dark');
    await dark.context().close();

    await page.getByRole('button', { name: 'Mark accepted' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Mark accepted' }).waitFor({ state: 'detached' });
    await shot(page, '05-accepted');
    await page.context().close();

    // The lead drops the task cancelled while queued, and closes the one with no pull request.
    await stopSidecar();
    toolPhase('cancel');
    toolPhase('close');
    await startSidecar();
    page = await open();
    await shot(page, '06-cancelled-and-lead-closed-after-restart');
    await page.getByRole('button', { name: /^Open Pi 迁移/ }).click();
    await shot(page, '07-cancelled-task');
    console.log(`\npage errors: ${errors.length ? errors.join('; ') : 'none'}`);
  } finally {
    await browser?.close();
    web.kill();
    sidecar?.kill();
    writeFileSync(join(shots, 'sidecar.log'), log);
  }
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
