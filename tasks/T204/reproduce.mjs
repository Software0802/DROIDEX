/* global process, URL, window, localStorage, performance, console */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const [root, renderer, entry, mode = 'check', port = '4101'] = process.argv.slice(2);
if (
  !root?.startsWith('/private/tmp/') ||
  !renderer?.startsWith('/private/tmp/') ||
  !entry?.startsWith('/private/tmp/')
)
  throw new Error('Both code builds and the fixture must be in /private/tmp.');
const fixtureProfile = JSON.parse(
  await readFile(join(root, 'profile/projects/index.json'), 'utf8'),
);
assert.ok(['check', 'observe'].includes(mode));
assert.ok(/^415[1-9]$/.test(port));
const fixtureIds = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
];
assert.deepEqual(Object.keys(fixtureProfile.projects).sort(), fixtureIds);
for (const id of fixtureIds) {
  const { record } = JSON.parse(
    await readFile(join(root, 'profile/projects', id, 'record.json'), 'utf8'),
  );
  assert.equal(
    record.autoCleanup,
    false,
    'Automatic reclamation must be off in a read-only trial.',
  );
  assert.equal(record.cleanupAuthorization, undefined);
}
const token = randomUUID();
const logs = [];
const cases = [];
const trace = [];
const commands = new Map();
const trial = await mkdtemp(join(root, `${mode}-`));
const home = join(trial, 'home');
const bin = join(trial, 'bin');
await Promise.all([home, bin].map((dir) => mkdir(dir)));

// A localhost-only experiment. The current branch's preview runs this fake
// gh against real synthetic worktrees. The fake says no merged PR was found.
await writeFile(
  join(bin, 'gh'),
  `#!/bin/sh
case "$1" in
  api)
    sleep 0.1
    printf 'api\\n' >> "$ROUTING_PROBES"
    printf '[]\\n'
    ;;
  *) exit 1 ;;
esac
`,
  { mode: 0o700 },
);
await writeFile(
  join(bin, 'lsof'),
  `#!/bin/sh
printf 'probe\\n' >> "$ROUTING_LSOF"
exec /usr/sbin/lsof "$@"
`,
  { mode: 0o700 },
);

const env = {
  PATH: `${bin}:/usr/bin:/bin:/usr/sbin`,
  HOME: home,
  USERPROFILE: home,
  TMPDIR: trial,
  DROIDEX_USER_DATA_DIR: join(root, 'profile'),
  DROIDEX_HISTORY_DIR: join(trial, 'history'),
  BRIDGE_TOKEN: token,
  BRIDGE_PORT: port,
  CANVAS_ASSET_SECRET: randomUUID(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'file',
  ROUTING_PROBES: join(trial, 'gh.log'),
  ROUTING_LSOF: join(trial, 'lsof.log'),
  PLAYWRIGHT_SKIP_BROWSER_GC: '1',
};

// Keep the product renderer and WebSocket endpoint on dedicated loopback ports.
const rendererPort = Number(port) - 1;
const contentTypes = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const http = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  const path = resolve(renderer, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!path.startsWith(`${renderer}/`)) return res.writeHead(404).end();
  const data = await readFile(path).catch(() => null);
  if (!data) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': contentTypes[extname(path)] ?? 'application/octet-stream' });
  res.end(data);
});
http.listen(rendererPort, '127.0.0.1');
await once(http, 'listening');
const sidecar = spawn(process.execPath, [entry], {
  cwd: dirname(entry),
  env,
  stdio: ['pipe', 'pipe', 'pipe'],
});
sidecar.stdout.on('data', (chunk) => logs.push(String(chunk)));
sidecar.stderr.on('data', (chunk) => logs.push(String(chunk)));
const ended = once(sidecar, 'exit');

let browser;
try {
  for (let i = 0; !logs.join('').includes(`SIDECAR_READY ${port}`); i += 1) {
    if (i > 180 || sidecar.exitCode !== null)
      throw new Error(`The isolated sidecar did not start (${sidecar.exitCode}).`);
    await sleep(100);
  }
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.ROUTING_BROWSER,
    env,
  });
  const context = await browser.newContext({ viewport: { width: 1400, height: 1050 } });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' && [String(rendererPort), port].includes(url.port)
      ? route.continue()
      : route.abort();
  });
  // Supply the same endpoint that Electron's preload exposes. Everything
  // after socket construction runs through the production renderer and sidecar.
  await context.addInitScript(
    ({ port, token }) => {
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        constructor(value, protocols) {
          const url = new URL(value);
          if (url.hostname !== '127.0.0.1' || url.port !== '8765')
            throw new Error('Unexpected WebSocket origin');
          url.port = port;
          url.searchParams.set('token', token);
          super(url, protocols);
          window.fixtureSocket = this;
        }
      };
    },
    { port, token },
  );
  await context.addInitScript(() => {
    localStorage.setItem(
      'droid-theme',
      JSON.stringify({ mode: 'system', presetId: 'pitch-black' }),
    );
  });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.text().includes('Dropped bridge event')) trace.push({ dropped: message.text() });
  });
  page.on('pageerror', (error) => trace.push({ pageError: error.message }));
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      const { type, requestId, projectId, clientProtocolVersion } = JSON.parse(String(payload));
      if (
        type !== 'project.detail.read' &&
        type !== 'project.read' &&
        type !== 'project.cleanup.preview'
      )
        return;
      const request = {
        type,
        requestId,
        projectId,
        clientProtocolVersion,
        sentAt: performance.now(),
      };
      commands.set(requestId, request);
      trace.push(request);
    });
    socket.on('framereceived', ({ payload }) => {
      const { events } = JSON.parse(String(payload));
      for (const { event } of events ?? []) {
        const request = commands.get(event.requestId);
        if (!request) continue;
        request.response = {
          type: event.type,
          ok: event.ok,
          ms: Math.round(performance.now() - request.sentAt),
          cleanupEntries: event.detail?.cleanupPreview?.length,
          rationale: event.detail?.routingRationale.summary,
          error: event.error,
        };
      }
    });
  });
  await page.goto(`http://127.0.0.1:${rendererPort}`);
  const exactError =
    "Couldn't load routing rationale: DROIDEX did not answer. Check the Project before trying again.";
  const panel = page.getByTestId('project-routing-rationale');
  const error = panel.getByText(exactError, { exact: true });
  const success = panel.getByText('Limit reading:', { exact: false });

  const settle = async () => {
    await error.or(success).waitFor({ timeout: 24_000 });
    return (await error.isVisible()) ? 'timeout' : 'ok';
  };
  const detailRequests = () =>
    [...commands.values()].filter((request) => request.type === 'project.detail.read');
  async function waitFor(predicate, limitMs = 3000) {
    const stop = performance.now() + limitMs;
    while (!predicate()) {
      if (performance.now() > stop) throw new Error('Expected wire traffic did not arrive.');
      await sleep(30);
    }
  }

  for (const name of ['Small control', 'Large size control', 'Large with worktrees']) {
    const sidebar = page.getByTestId('sidebar-project').filter({ hasText: name });
    await sidebar.click({ button: 'right', timeout: 25_000 });
    const start = performance.now();
    const count = detailRequests().length;
    await page.getByRole('menuitem', { name: 'Settings…' }).click();
    const fold = panel.getByRole('button', { name: 'Routing rationale' });
    if ((await fold.getAttribute('aria-expanded')) === 'false') await fold.click();
    await waitFor(() => detailRequests().length > count);
    const request = detailRequests()[count];
    const largeWithWorktrees = name === 'Large with worktrees';
    if (largeWithWorktrees) {
      await page.evaluate(({ projectId, clientProtocolVersion }) => {
        window.fixtureSocket.send(
          JSON.stringify({
            type: 'project.read',
            requestId: 'synthetic-other-read',
            projectId,
            clientProtocolVersion,
          }),
        );
      }, request);
      await waitFor(() => commands.get('synthetic-other-read')?.response);
      assert.equal(commands.get('synthetic-other-read').response.ok, true);
    }
    const result = await settle();
    cases.push({
      name,
      result,
      ms: Math.round(performance.now() - start),
      requestId: request.requestId,
    });
    console.log(JSON.stringify(cases.at(-1)));
    if (!largeWithWorktrees) assert.equal(result, 'ok', name);
    if (largeWithWorktrees && result === 'ok') {
      const cleanup = page.getByTestId('settings-cleanup-summary');
      await cleanup
        .getByText("Couldn't load cleanup preview:", { exact: false })
        .waitFor({ timeout: 20_000 });
      assert.equal(
        await success.isVisible(),
        true,
        'Routing rationale remains visible after cleanup times out.',
      );
      assert.equal(await cleanup.getByRole('button', { name: 'Retry' }).isVisible(), true);
      const cleanupRequest = [...commands.values()].find(
        (item) => item.type === 'project.cleanup.preview' && item.projectId === request.projectId,
      );
      await waitFor(() => cleanupRequest?.response, 100_000);
      assert.ok(cleanupRequest.response.ms > 15_000);
      assert.equal(await success.isVisible(), true);
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await sleep(300);
        assert.equal(await page.locator('html').getAttribute('data-theme'), colorScheme);
        console.log(
          JSON.stringify({
            colorScheme,
            actual: await page.locator('html').getAttribute('data-theme'),
          }),
        );
        await panel.screenshot({ path: join(trial, `${colorScheme}.png`) });
      }
      const beforeRetry = [...commands.values()].filter(
        (item) => item.type === 'project.cleanup.preview',
      ).length;
      await cleanup.getByRole('button', { name: 'Retry' }).click();
      await waitFor(
        () =>
          [...commands.values()].filter((item) => item.type === 'project.cleanup.preview').length >
          beforeRetry,
      );
      assert.equal(await success.isVisible(), true);
    }
    if (result === 'timeout') {
      await error.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(trial, 'timeout.png') });
      await waitFor(() => request.response, 100_000);
      assert.equal(request.response.ok, true);
      assert.ok(request.response.ms > 15_000);
      assert.equal(await error.isVisible(), true, 'The original UI ignores the late success.');
      const retryStart = performance.now();
      await panel.getByRole('button', { name: 'Retry' }).click();
      await waitFor(() => detailRequests().length > count + 1);
      const retry = detailRequests()[count + 1];
      assert.notEqual(request.requestId, retry.requestId);
      assert.equal(
        await error.isVisible(),
        true,
        'Retry leaves the previous error visible while loading.',
      );
      // The same error text stays visible when a retry also times out, so wait
      // from the new send time before checking whether any success applied.
      await success
        .waitFor({ timeout: Math.max(1, 15_150 - (performance.now() - retry.sentAt)) })
        .catch(() => undefined);
      const retryResult = await settle();
      cases.push({
        name: 'Retry',
        result: retryResult,
        ms: Math.round(performance.now() - retryStart),
        requestId: retry.requestId,
      });
      console.log(JSON.stringify(cases.at(-1)));
      await waitFor(() => retry.response, 100_000);
      assert.equal(retry.response.ok, true);
      if (retryResult === 'timeout') assert.ok(retry.response.ms > 15_000);
      if (mode === 'check')
        assert.equal(result, 'ok', 'The rationale should load before the renderer deadline.');
    }
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  }
} finally {
  await browser?.close();
  http.close();
  sidecar.stdin.end();
  await Promise.race([ended, sleep(4000)]);
  if (sidecar.exitCode === null && sidecar.signalCode === null) {
    sidecar.kill('SIGTERM');
    await Promise.race([ended, sleep(4000)]);
  }
  const count = (path) =>
    readFile(path, 'utf8').then(
      (data) => data.trim().split('\n').length,
      () => 0,
    );
  await writeFile(join(trial, 'sidecar.log'), logs.join('').replaceAll(token, '<test token>'));
  const evidence = {
    cases,
    trace,
    ghApiCalls: await count(env.ROUTING_PROBES),
    lsofCalls: await count(env.ROUTING_LSOF),
    sidecarClosed: sidecar.exitCode !== null || sidecar.signalCode !== null,
  };
  await writeFile(join(trial, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ evidence, trial }));
}
