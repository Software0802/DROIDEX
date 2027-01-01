import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from '@playwright/test';
import WebSocket from '../../sidecar/node_modules/ws/wrapper.mjs';
import { BRIDGE_PROTOCOL_VERSION } from '../../packages/protocol/src/events.ts';
import { startGateway } from './gateway.mjs';

const folder = dirname(fileURLToPath(import.meta.url));
const repo = resolve(folder, '../..');
const cache = join(repo, 'node_modules/.cache/cross-pc-probe');
mkdirSync(cache, { recursive: true });
const run = mkdtempSync(join(cache, 'run-'));
const apps = [];
const bridges = [];
let gateway;

async function until(check, label, timeout = 12000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await wait(40);
  } while (Date.now() < deadline);
  throw Error(`Timed out waiting for ${label}`);
}
const pass = (text) => console.log('PASS', text);
const rows = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];

async function launch(name, port, entry) {
  const home = join(run, name);
  const profile = join(home, 'profile');
  const temp = join(home, 'tmp');
  const workspace = join(home, 'workspace');
  for (const dir of [profile, temp, workspace]) mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(profile, 'onboarding.json'),
    JSON.stringify({
      completed: true,
      version: 1,
      cliAutoUpdate: false,
      harnessCliAutoUpdate: false,
      appAutoUpdate: false,
    }),
  );
  const app = await electron.launch({
    args: [
      '--use-mock-keychain',
      '--disable-background-networking',
      '--no-proxy-server',
      join(folder, 'hidden-main.cjs'),
    ],
    cwd: workspace,
    timeout: 30000,
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      USERPROFILE: home,
      ZDOTDIR: home,
      SHELL: '/bin/sh',
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      XDG_CONFIG_HOME: join(home, 'xdg-config'),
      XDG_DATA_HOME: join(home, 'xdg-data'),
      XDG_CACHE_HOME: join(home, 'xdg-cache'),
      CODEX_HOME: join(home, '.codex'),
      CODEX_PATH: join(folder, 'fake-codex.mjs'),
      CLAUDE_PATH: '/usr/bin/false',
      DROID_PATH: '/usr/bin/false',
      DROIDEX_USER_DATA_DIR: profile,
      BRIDGE_PORT: String(port),
      ELECTRON_START_URL: gateway.localOrigin + entry,
    },
  });
  apps.push(app);
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  const observed = await app.evaluate(({ app, BrowserWindow }) => ({
    home: app.getPath('home'),
    profile: app.getPath('userData'),
    windows: BrowserWindow.getAllWindows().map((window) => window.isVisible()),
    pid: process.pid,
  }));
  assert.deepEqual(observed, { home, profile, windows: [false], pid: app.process().pid });
  const info = await until(
    () =>
      page.evaluate(async () => {
        try {
          return await window.droidex.bridgeInfo();
        } catch {
          return null;
        }
      }),
    name + ' real sidecar bridge',
  );
  assert.equal(info.port, port);
  assert(info.token);
  return { app, page, port, token: info.token, workspace, fakeLog: join(home, 'fake-turns.jsonl') };
}

async function openBridge(instance, params = {}) {
  const query = new URLSearchParams({
    token: instance.token,
    bridgeProtocol: String(BRIDGE_PROTOCOL_VERSION),
    ...params,
  });
  const socket = new WebSocket(`ws://127.0.0.1:${instance.port}/?${query}`);
  bridges.push(socket);
  const raw = [];
  const events = [];
  socket.on('message', (buffer) => {
    const message = JSON.parse(String(buffer));
    raw.push(message);
    if (message.type === 'events.batch') events.push(...message.events.map(({ event }) => event));
    else events.push(message);
  });
  socket.on('error', () => socket.terminate());
  await once(socket, 'open');
  return { socket, raw, events, send: (message) => socket.send(JSON.stringify(message)) };
}

async function createChat(bridge, app, title) {
  const clientRef = title;
  bridge.send({
    type: 'session.create',
    clientRef,
    title,
    goal: '',
    cwd: app.workspace,
    sessionPurpose: 'chat',
    provider: 'codex',
    modelId: 'gpt-probe',
    autonomy: 'off',
    interactionMode: 'auto',
  });
  const event = await until(
    () =>
      bridge.events.find(
        (event) =>
          event.clientRef === clientRef && ['session.created', 'error'].includes(event.type),
      ),
    title,
  );
  assert.equal(event.type, 'session.created', event.message);
  return event.session.appSessionId;
}

async function messages(page, type) {
  return page.evaluate((type) => window.probe.messages.filter((m) => m.type === type), type);
}
const waitMessage = (page, type, filter = () => true) =>
  until(async () => (await messages(page, type)).find(filter), type);
const events = (page) => messages(page, 'event');
const writeB = (page, command) => page.evaluate((cmd) => window.probe.write(cmd), command);
const sendB = (page, sessionId, text, clientMessageId) =>
  page.evaluate(
    ({ sessionId, text, clientMessageId }) => window.probe.send(sessionId, text, clientMessageId),
    { sessionId, text, clientMessageId },
  );

async function main() {
  gateway = await startGateway({ port: 4150, stateDirectory: run });
  assert.equal(gateway.server.address().address, '127.0.0.1');
  await assert.rejects(
    new Promise((resolve, reject) =>
      createServer().once('error', reject).listen(4150, '127.0.0.1', resolve),
    ),
    { code: 'EADDRINUSE' },
  );
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((item) => item && !item.internal && item.family === 'IPv4');
  if (lan) {
    const fromLan = await fetch(`http://${lan.address}:4150/cross-pc-probe`, {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    assert.equal(fromLan, null);
  }
  pass(
    `loopback bind, EADDRINUSE and ${lan ? 'local LAN-address refusal' : 'no LAN address to test'}`,
  );

  const A = await launch('A', 4151, '/local-bootstrap');
  const B = await launch('B', 4152, '/cross-pc-probe');
  assert.notEqual(A.app.process().pid, B.app.process().pid);
  assert.notEqual(A.token, B.token);
  const a = await openBridge(A);
  const b = await openBridge(B);
  const sharedId = await createChat(a, A, 'Shared A session');
  const privateId = await createChat(a, A, 'Unshared A session');
  const ownB = await createChat(b, B, 'Local B session');
  assert(new Set([sharedId, privateId, ownB]).size === 3);
  pass('two hidden Electron mains and two product sidecars, separate profiles, tokens and chats');

  const runtime = {
    shared: { sessionId: sharedId, title: 'Shared A session' },
    send({ sessionId, text, clientMessageId }) {
      a.send({ type: 'session.send', appSessionId: sessionId, text, requestId: clientMessageId });
    },
  };
  gateway.attach(runtime);
  a.socket.on('message', (buffer) => {
    const message = JSON.parse(String(buffer));
    const batch =
      message.type === 'events.batch' ? message.events.map(({ event }) => event) : [message];
    for (const item of batch) {
      if (item.type !== 'event.appended' || item.event.kind !== 'text') continue;
      const { appSessionId, author, textUpdate, text } = item.event;
      if (author === 'user') gateway?.publish(appSessionId, { kind: 'user', text });
      else if (textUpdate?.kind === 'delta')
        gateway?.publish(appSessionId, { kind: 'delta', messageId: textUpdate.messageId, text });
    }
  });

  await waitMessage(B.page, 'ready', (m) => !m.authenticated);
  await writeB(B.page, { type: 'list' });
  await waitMessage(B.page, 'error', (m) => m.code === 'not_paired');
  await B.page.locator('#pair').click();
  const pair = await waitMessage(B.page, 'pending');
  assert.equal(gateway.approve('wrong-request'), false);
  assert.equal(gateway.approve(pair.id), true);
  assert.equal(gateway.approve(pair.id), false);
  const listed = await waitMessage(B.page, 'sessions');
  assert.deepEqual(listed.items, [{ sessionId: sharedId, title: 'Shared A session' }]);
  await writeB(B.page, {
    type: 'sendText',
    sessionId: privateId,
    text: 'must not arrive',
    clientMessageId: 'private-attempt',
  });
  await waitMessage(B.page, 'error', (m) => m.code === 'session_not_shared');
  pass('pair once from A, list only shared session, deny sending to unshared session');

  const firstSend = await sendB(B.page, sharedId, 'hello from B', 'live-1');
  await waitMessage(B.page, 'accepted', (m) => m.clientMessageId === firstSend && !m.duplicate);
  await waitMessage(B.page, 'event', (m) => m.text === 'first|');
  assert(!(await events(B.page)).some((m) => m.text === 'third'));
  await waitMessage(B.page, 'event', (m) => m.text === 'third');
  assert.deepEqual(
    (await events(B.page)).filter((m) => m.kind === 'delta').map((m) => m.text),
    ['first|', 'second|', 'third'],
  );
  assert.equal(rows(A.fakeLog).filter((row) => row.text === 'hello from B').length, 1);
  assert.equal(rows(B.fakeLog).filter((row) => row.text).length, 0);
  pass(
    'B text reached A fake Codex once, with three live deltas back; B agent received zero turns',
  );

  const aCursor = a.raw.findLast((message) => message.type === 'events.batch');
  assert(aCursor);
  gateway.cutBeforeReceipt();
  await sendB(B.page, sharedId, 'reply lost on purpose', 'lost-receipt');
  await until(
    () => rows(A.fakeLog).some((r) => r.text === 'reply lost on purpose'),
    'A accepted second turn',
  );
  gateway.setOffline(true);
  const secondTurn = rows(A.fakeLog).find((r) => r.text === 'reply lost on purpose').turnId;
  await until(
    () => rows(A.fakeLog).some((r) => r.completed === secondTurn),
    'offline turn complete',
  );
  assert.equal((await events(B.page)).filter((m) => m.text === 'third').length, 1);
  gateway.setOffline(false);
  await waitMessage(B.page, 'accepted', (m) => m.clientMessageId === 'lost-receipt' && m.duplicate);
  assert(
    !(await messages(B.page, 'accepted')).some(
      (m) => m.clientMessageId === 'lost-receipt' && !m.duplicate,
    ),
  );
  await until(
    async () => (await events(B.page)).filter((m) => m.text === 'third').length === 2,
    'B replay',
  );
  const replayed = await events(B.page);
  assert.deepEqual(
    replayed.map((m) => m.seq),
    replayed.map((_, i) => i + 1),
  );
  assert.deepEqual(
    replayed.filter((m) => m.kind === 'delta').map((m) => m.text),
    ['first|', 'second|', 'third', 'first|', 'second|', 'third'],
  );
  await writeB(B.page, {
    type: 'sendText',
    sessionId: sharedId,
    text: 'different text',
    clientMessageId: 'lost-receipt',
  });
  await waitMessage(B.page, 'error', (m) => m.code === 'message_id_conflict');
  assert.equal(rows(A.fakeLog).filter((row) => row.text === 'reply lost on purpose').length, 1);
  const restored = await openBridge(A, {
    resumeGeneration: aCursor.generation,
    resumeSeq: String(aCursor.lastSeq),
  });
  await until(
    () =>
      restored.events.some(
        (m) => m.type === 'event.appended' && m.event.kind === 'text' && m.event.text === 'third',
      ),
    'product bridge replay',
  );
  assert.equal(restored.raw.find((m) => m.type === 'events.batch').firstSeq, aCursor.lastSeq + 1);
  pass(
    'lost receipt retried with same ID, zero duplicate turns, unchanged payload enforced, contiguous replay; product bridge cursor replay also passed',
  );

  await sendB(B.page, sharedId, 'probe approval', 'approval-1');
  const approval = await until(
    () =>
      a.events.find((m) => m.type === 'approval.requested' && m.request.appSessionId === sharedId),
    'local approval request',
  );
  await writeB(B.page, {
    type: 'approval.respond',
    appSessionId: sharedId,
    requestId: approval.request.requestId,
    outcome: 'proceed_once',
  });
  await waitMessage(B.page, 'error', (m) => m.code === 'unsupported_operation');
  assert(
    !(await events(B.page)).some((m) => JSON.stringify(m).includes(approval.request.requestId)),
  );
  assert(!rows(A.fakeLog).some((row) => row.decision));
  a.send({
    type: 'approval.respond',
    appSessionId: sharedId,
    requestId: approval.request.requestId,
    outcome: 'proceed_once',
  });
  await waitMessage(B.page, 'event', (m) => m.text === 'approved|');
  assert.equal(rows(A.fakeLog).find((row) => row.decision)?.decision, 'accept');
  await until(
    async () => (await events(B.page)).filter((m) => m.text === 'third').length === 3,
    'last turn complete',
  );
  pass(
    'approval stays on A, B command rejected while A request waited, A response resumed the turn',
  );

  const cursorBeforeRestart = await B.page.evaluate(() => window.probe.cursor());
  const authenticatedCount = (await messages(B.page, 'ready')).filter(
    (m) => m.authenticated,
  ).length;
  await gateway.close();
  gateway = undefined;
  await assert.rejects(fetch('http://127.0.0.1:4150/cross-pc-probe'));
  gateway = await startGateway({ port: 4150, stateDirectory: run });
  gateway.attach(runtime);
  await until(
    async () =>
      (await messages(B.page, 'ready')).filter((m) => m.authenticated).length > authenticatedCount,
    'stored device auth after relaunch',
  );
  const duplicateCount = (await messages(B.page, 'accepted')).filter((m) => m.duplicate).length;
  await sendB(B.page, sharedId, 'hello from B', 'live-1');
  await until(
    async () =>
      (await messages(B.page, 'accepted')).filter((m) => m.duplicate).length > duplicateCount,
    'stored receipt after relaunch',
  );
  assert.equal(rows(A.fakeLog).filter((r) => r.text === 'hello from B').length, 1);
  assert.equal(await B.page.evaluate(() => window.probe.cursor()), cursorBeforeRestart);
  pass(
    'gateway close/relaunch on the same port, B credential and receipt survived; A runtime stayed alive',
  );

  const shareRevokeStart = performance.now();
  gateway.unshare();
  await waitMessage(B.page, 'sessions', (m) => m.items.length === 0);
  assert.equal(await B.page.locator('#sessions li').count(), 0);
  const beforeUnshareAttempts = (await messages(B.page, 'error')).filter(
    (m) => m.code === 'session_not_shared',
  ).length;
  await writeB(B.page, {
    type: 'sendText',
    sessionId: sharedId,
    text: 'after unshare',
    clientMessageId: 'unshared-later',
  });
  await until(
    async () =>
      (await messages(B.page, 'error')).filter((m) => m.code === 'session_not_shared').length >
      beforeUnshareAttempts,
    'unshared session write denied',
  );
  await B.page.locator('#reconnect').click();
  await until(
    async () =>
      (await messages(B.page, 'sessions')).filter((m) => m.items.length === 0).length >= 2,
    'unshared session still absent after reconnect',
  );
  pass(
    `unshare cleared the list without unpairing; read and write remained blocked after reconnect (${Math.round(performance.now() - shareRevokeStart)} ms for the sequence)`,
  );

  const revokeStarted = performance.now();
  gateway.revoke();
  await waitMessage(B.page, 'revoked');
  const latency = Math.round(performance.now() - revokeStarted);
  await B.page.locator('#reconnect').click();
  await until(
    async () => (await messages(B.page, 'revoked')).length === 2,
    'old credential refusal',
  );
  assert.equal((await messages(B.page, 'pending')).length, 1);
  assert.equal(await B.page.locator('#sessions li').count(), 0);
  const persisted = JSON.parse(readFileSync(join(run, 'state.json'), 'utf8'));
  assert.equal(persisted.device, null);
  assert.equal(Object.keys(persisted.receipts).length, 3);
  assert.equal(rows(B.fakeLog).filter((row) => row.text).length, 0);
  assert(
    !rows(A.fakeLog).some((r) =>
      ['must not arrive', 'different text', 'after unshare'].includes(r.text),
    ),
  );
  pass(
    `revoke closed B in ${latency} ms (poll upper bound), reconnect with old credential refused`,
  );

  await gateway.close();
  gateway = undefined;
  await assert.rejects(fetch('http://127.0.0.1:4150/cross-pc-probe'));
  gateway = await startGateway({ port: 4150, stateDirectory: run });
  assert.equal((await fetch('http://127.0.0.1:4150/cross-pc-probe')).status, 200);
  pass('closing removed the probe listener; same-port relaunch served the page');
}

try {
  await main();
} finally {
  for (const socket of bridges) socket.terminate();
  if (gateway) await gateway.close();
  for (const app of apps.reverse()) {
    const exit = once(app.process(), 'exit');
    try {
      await app.evaluate(({ app }) => app.quit());
      const closed = await Promise.race([exit.then(() => true), wait(5000, false, { ref: false })]);
      if (!closed) app.process().kill('SIGTERM');
    } catch {
      if (app.process().exitCode === null) app.process().kill('SIGTERM');
    }
    await app.close().catch(() => {});
  }
  rmSync(run, { recursive: true, force: true });
}
