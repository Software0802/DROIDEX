// Exercises A6 Remote Terminal (real node-pty / ConPTY on Windows) and
// Remote Preview (HTTP + WebSocket HMR through Mac local 127.0.0.1 loopback proxy)
// inside real Electron with isolated profiles and real OS safeStorage.
const assert = require('node:assert/strict');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, safeStorage } = require('electron');
const { createComputerRemote } = require('../../electron/computerRemote.cjs');
const { readLoopbackTailscale } = require('./computerRemoteTailscaleFixture.cjs');

const hostModule = path.resolve(__dirname, '../../sidecar/dist/remoteHost.mjs');

async function waitFor(predicate, timeoutMs = 15_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function httpRequest(options) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function assertPortRefused(host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`Expected ${host}:${port} to be closed, but connection succeeded.`));
    });
    socket.once('error', (error) => {
      socket.destroy();
      if (error.code === 'ECONNREFUSED') resolve();
      else reject(error);
    });
  });
}

function makeFakeSessionBackend() {
  return {
    listSessions: async () => [],
    hasKnownSession: async () => false,
    loadHistory: async () => ({ transcripts: [] }),
    sendMessage: async () => {},
  };
}

// Keep Electron completely isolated from any real profile or macOS keychain in local tests.
if (process.platform === 'darwin' && process.env.DROIDEX_USE_MOCK_KEYCHAIN === '1') {
  app.commandLine.appendSwitch('use-mock-keychain');
}
const isolatedElectronProfile = fsSync.mkdtempSync(
  path.join(os.tmpdir(), 'droidex-a6-electron-app-'),
);
app.setPath('userData', isolatedElectronProfile);

app.whenReady().then(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a6-term-preview-'));
  const winDir = path.join(root, 'host-profile');
  const macDir = path.join(root, 'client-profile');
  const workDir = path.join(root, 'workspace');
  await fs.mkdir(winDir, { recursive: true });
  await fs.mkdir(macDir, { recursive: true });
  await fs.mkdir(workDir, { recursive: true });

  // Scripts run inside the real PTY to verify Ctrl+C, resize, burst seq ordering, and disconnect replay.
  await fs.writeFile(
    path.join(workDir, 'interrupt.cjs'),
    `process.on('SIGINT', () => { console.log('A6_GOT_SIGINT'); process.exit(0); });
console.log('A6_WAIT_SIGINT');
setInterval(() => {}, 1000);
`,
  );
  await fs.writeFile(
    path.join(workDir, 'size.cjs'),
    `console.log('A6_SIZE=' + process.stdout.columns + 'x' + process.stdout.rows);\n`,
  );
  await fs.writeFile(
    path.join(workDir, 'burst.cjs'),
    `for (let i = 0; i < 60; i++) console.log('A6_BURST_' + String(i).padStart(3, '0'));\n`,
  );
  await fs.writeFile(
    path.join(workDir, 'offline-emit.cjs'),
    `const fs = require('node:fs');
const path = require('node:path');
console.log('A6_OFFLINE_ARMED');
const trigger = path.join(__dirname, 'offline-go.flag');
const done = path.join(__dirname, 'offline-done.flag');
const timer = setInterval(() => {
  if (!fs.existsSync(trigger)) return;
  clearInterval(timer);
  console.log('A6_OFFLINE_LINE_1');
  console.log('A6_OFFLINE_LINE_2');
  console.log('A6_OFFLINE_DONE');
  fs.writeFileSync(done, 'ok');
  process.exit(0);
}, 30);
`,
  );

  // Real HTTP + WebSocket HMR dev server on 127.0.0.1:4268.
  const devPort = 4163;
  const hmrSockets = new Set();
  const devServer = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><body>A6_PREVIEW_HTML</body></html>');
      return;
    }
    if (req.url === '/main.js') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end('console.log("A6_PREVIEW_JS");');
      return;
    }
    res.writeHead(404).end('not found');
  });
  const crypto = require('node:crypto');
  devServer.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`, 'utf8')
      .digest('base64');
    const proto = req.headers['sec-websocket-protocol'] ? 'Sec-WebSocket-Protocol: vite-hmr\r\n' : '';
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${proto}\r\n`,
    );
    hmrSockets.add(socket);
    const sendText = (text) => {
      const payload = Buffer.from(text, 'utf8');
      const header = Buffer.from([0x81, payload.length]);
      socket.write(Buffer.concat([header, payload]));
    };
    sendText(JSON.stringify({ type: 'connected', source: 'a6-hmr' }));
    socket.on('close', () => hmrSockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    devServer.once('error', reject);
    devServer.listen(devPort, '127.0.0.1', resolve);
  });

  const outputs = [];
  const revocations = [];
  const buildInstance = (dir, extra = {}) => {
    const handlers = new Map();
    const remote = createComputerRemote({
      app: { getPath: () => dir },
      safeStorage,
      hostModule,
      createBackend: makeFakeSessionBackend,
      defaultTerminalCwd: async () => workDir,
      ...extra,
    });
    remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
    return { remote, handlers };
  };

  const hostInst = buildInstance(winDir, { readTailscale: readLoopbackTailscale });
  const clientInst = buildInstance(macDir, {
    terminalOutput: (env) => outputs.push(env),
    terminalRevoked: (env) => revocations.push(env),
  });

  let exitCode = 0;
  try {
    const remoteExports = await import(pathToFileURL(hostModule).href);
    const riskNotice = remoteExports.COMPUTER_REMOTE_TERMINAL_RISK_NOTICE;
    assert.ok(riskNotice && riskNotice.code);
    assert.match(riskNotice.message, /Windows/i);

    // 1. Pair host and client using real Electron safeStorage.
    await hostInst.handlers.get('computer-remote-set-enabled')({ enabled: true });
    const { invite } = await hostInst.handlers.get('computer-remote-create-invite')();
    await clientInst.handlers.get('computer-remote-pair-invite')({
      invite,
      deviceName: 'Mac A6 Fixture',
    });
    await waitFor(
      async () => (await hostInst.handlers.get('computer-remote-state')()).pending.length === 1,
      8_000,
      'pending pairing',
    );
    const hostState = await hostInst.handlers.get('computer-remote-state')();
    await hostInst.handlers.get('computer-remote-decide')({
      pendingId: hostState.pending[0].id,
      approved: true,
    });
    await waitFor(
      async () =>
        (await clientInst.handlers.get('computer-remote-state')()).pairedHosts[0]?.status ===
        'connected',
      8_000,
      'client connected',
    );
    const hostPin = (await clientInst.handlers.get('computer-remote-state')()).pairedHosts[0]
      .hostPin;

    // 2. Remote Terminal default OFF + explicit local confirmation.
    const initialTermState = await hostInst.handlers.get('computer-remote-terminal-state')();
    assert.equal(initialTermState.enabled, false);
    await assert.rejects(
      () => clientInst.handlers.get('computer-remote-terminal-open')({ hostPin, cwd: workDir }),
      /turned off/i,
    );
    await assert.rejects(
      () => hostInst.handlers.get('computer-remote-terminal-set-enabled')({ enabled: true }),
      /confirmation/i,
    );
    const enabledTermState = await hostInst.handlers.get('computer-remote-terminal-set-enabled')({
      enabled: true,
      confirmed: true,
      acknowledgedRiskCode: riskNotice.code,
    });
    assert.equal(enabledTermState.enabled, true);

    // 3. Open real PTY over encrypted channel, test Ctrl+C, resize, burst ordering, disconnect replay & zero queued input.
    const opened = await clientInst.handlers.get('computer-remote-terminal-open')({
      hostPin,
      cwd: workDir,
      cols: 80,
      rows: 24,
    });
    const terminalId = opened.terminal.terminalId;
    const combinedOutput = () =>
      outputs
        .filter((entry) => entry.terminalId === terminalId)
        .map((entry) => entry.data)
        .join('');

    // Ctrl+C interrupts foreground node script and keeps shell alive.
    await clientInst.handlers.get('computer-remote-terminal-input')({
      hostPin,
      terminalId,
      data: 'node interrupt.cjs\r',
    });
    await waitFor(() => combinedOutput().includes('A6_WAIT_SIGINT'), 12_000, 'A6_WAIT_SIGINT');
    await clientInst.handlers.get('computer-remote-terminal-input')({
      hostPin,
      terminalId,
      data: '\x03',
    });
    await waitFor(() => combinedOutput().includes('A6_GOT_SIGINT'), 12_000, 'A6_GOT_SIGINT');

    // Resize PTY and confirm live process sees updated columns & rows.
    await clientInst.handlers.get('computer-remote-terminal-resize')({
      hostPin,
      terminalId,
      cols: 112,
      rows: 34,
    });
    await clientInst.handlers.get('computer-remote-terminal-input')({
      hostPin,
      terminalId,
      data: 'node size.cjs\r',
    });
    await waitFor(() => combinedOutput().includes('A6_SIZE=112x34'), 12_000, 'A6_SIZE=112x34');

    // High-frequency burst stays strictly ordered by seq.
    await clientInst.handlers.get('computer-remote-terminal-input')({
      hostPin,
      terminalId,
      data: 'node burst.cjs\r',
    });
    await waitFor(() => combinedOutput().includes('A6_BURST_059'), 12_000, 'A6_BURST_059');
    const termChunks = outputs.filter((entry) => entry.terminalId === terminalId);
    for (let i = 1; i < termChunks.length; i += 1) {
      assert.equal(
        termChunks[i].seq,
        termChunks[i - 1].seq + 1,
        'Terminal output seq must be strictly consecutive.',
      );
    }
    const burstText = combinedOutput();
    let prevPos = -1;
    for (let i = 0; i < 60; i += 1) {
      const marker = `A6_BURST_${String(i).padStart(3, '0')}`;
      const pos = burstText.indexOf(marker);
      assert.ok(pos > prevPos, `Expected ${marker} after previous burst line.`);
      prevPos = pos;
    }

    // Disconnect while background output runs; inputs while disconnected MUST fail and NEVER run!
    await clientInst.handlers.get('computer-remote-terminal-input')({
      hostPin,
      terminalId,
      data: 'node offline-emit.cjs\r',
    });
    await waitFor(() => combinedOutput().includes('A6_OFFLINE_ARMED'), 12_000, 'A6_OFFLINE_ARMED');
    const preDisconnectChunks = outputs.filter((entry) => entry.terminalId === terminalId);
    const lastSeq = preDisconnectChunks[preDisconnectChunks.length - 1].seq;
    await clientInst.handlers.get('computer-remote-disconnect-host')({ hostPin });
    await assert.rejects(
      () =>
        clientInst.handlers.get('computer-remote-terminal-input')({
          hostPin,
          terminalId,
          data: 'node -e "console.log(\'A6_NEVER_REPLAY_INPUT\')"\r',
        }),
      /disconnected/i,
    );
    await fs.writeFile(path.join(workDir, 'offline-go.flag'), 'go');
    await waitFor(
      () => fsSync.existsSync(path.join(workDir, 'offline-done.flag')),
      10_000,
      'offline-done.flag',
    );
    // Allow PTY data event to flush into the host ring buffer before reconnecting.
    await new Promise((resolve) => setTimeout(resolve, 250));

    await clientInst.handlers.get('computer-remote-connect-host')({ hostPin });
    const replayed = await clientInst.handlers.get('computer-remote-terminal-subscribe')({
      hostPin,
      terminalId,
      afterSeq: lastSeq,
    });
    const replayedText = replayed.replayed.map((c) => c.data).join('');
    assert.ok(replayedText.includes('A6_OFFLINE_LINE_1'), 'Missed offline output must replay.');
    assert.ok(replayedText.includes('A6_OFFLINE_DONE'), 'Missed offline output must complete.');
    assert.ok(
      !replayedText.includes('A6_NEVER_REPLAY_INPUT') &&
        !combinedOutput().includes('A6_NEVER_REPLAY_INPUT'),
      'Input sent while disconnected must never execute after reconnect.',
    );

    // Disable remote terminal switch -> immediate revocation and rejection.
    await hostInst.handlers.get('computer-remote-terminal-set-enabled')({ enabled: false });
    await waitFor(
      () => revocations.some((r) => r.reason === 'terminal_disabled'),
      5_000,
      'terminal_disabled revocation',
    );
    await assert.rejects(
      () =>
        clientInst.handlers.get('computer-remote-terminal-input')({
          hostPin,
          terminalId,
          data: 'echo blocked\r',
        }),
      /turned off/i,
    );

    // 4. Remote Preview: register port, verify HTTP + WebSocket HMR via Mac 127.0.0.1 proxy, negative checks, zero residual listeners.
    await assert.rejects(
      () =>
        hostInst.handlers.get('computer-remote-preview-register-port')({
          port: devPort,
          targetHost: '192.168.1.44',
        }),
      /127\.0\.0\.1 or localhost/i,
    );
    await hostInst.handlers.get('computer-remote-preview-register-port')({
      port: devPort,
      targetHost: '127.0.0.1',
      label: 'A6 Vite Sim',
    });
    await assert.rejects(
      () =>
        clientInst.handlers.get('computer-remote-preview-start')({
          hostPin,
          remotePort: 4269,
          preferredLocalPort: 4276,
        }),
      /not registered/i,
    );

    const proxy = await clientInst.handlers.get('computer-remote-preview-start')({
      hostPin,
      remotePort: devPort,
      preferredLocalPort: 4275,
    });
    assert.equal(proxy.listenHost, '127.0.0.1');
    assert.equal(proxy.localPort, 4275);

    const htmlRes = await httpRequest({ hostname: '127.0.0.1', port: 4275, path: '/' });
    assert.equal(htmlRes.statusCode, 200);
    assert.ok(htmlRes.body.includes('A6_PREVIEW_HTML'));

    const jsRes = await httpRequest({ hostname: '127.0.0.1', port: 4275, path: '/main.js' });
    assert.equal(jsRes.statusCode, 200);
    assert.ok(jsRes.body.includes('A6_PREVIEW_JS'));

    // WebSocket HMR upgrade + push.
    const ws = new WebSocket('ws://127.0.0.1:4275/', ['vite-hmr']);
    const wsMessages = [];
    ws.addEventListener('message', (event) => wsMessages.push(String(event.data)));
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    await waitFor(() => wsMessages.some((m) => m.includes('a6-hmr')), 5_000, 'ws connected');
    for (const sock of hmrSockets) {
      const payload = Buffer.from(JSON.stringify({ type: 'update', file: 'App.tsx' }), 'utf8');
      sock.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
    }
    await waitFor(() => wsMessages.some((m) => m.includes('App.tsx')), 5_000, 'hmr update');
    ws.close();

    // Revoke device -> Mac preview proxy closes immediately with zero residual listeners.
    const currentHost = await hostInst.handlers.get('computer-remote-state')();
    await hostInst.handlers.get('computer-remote-revoke-device')({
      deviceId: currentHost.devices[0].id,
    });
    const clientRuntime = await clientInst.remote.getRuntime();
    await waitFor(
      () => clientRuntime.previewProxies.activeListenerCount() === 0,
      5_000,
      'zero preview listeners after revoke',
    );
    await assertPortRefused('127.0.0.1', 4275);

    console.log(
      `A6 Electron check (${process.platform}) passed: real PTY (Ctrl+C, resize, seq order, replay, no-queue-on-disconnect, disable/revoke) + loopback preview proxy (HTTP, WS HMR, negative checks, zero residual listeners).`,
    );
  } catch (error) {
    exitCode = 1;
    console.error(error);
  } finally {
    await clientInst.remote.close().catch(() => {});
    await hostInst.remote.close().catch(() => {});
    for (const sock of hmrSockets) sock.destroy();
    await new Promise((resolve) => devServer.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    await fs.rm(isolatedElectronProfile, { recursive: true, force: true }).catch(() => {});
    app.exit(exitCode);
  }
});
