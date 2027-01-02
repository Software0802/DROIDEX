const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createComputerRemote } = require('./computerRemote.cjs');

const hostModule = path.resolve(__dirname, '../sidecar/dist/remoteHost.mjs');

function makeSafeStorage({ available = true, backend = 'keychain' } = {}) {
  let isAvailable = available;
  let selectedBackend = backend;
  return {
    setAvailable(next) {
      isAvailable = next;
    },
    setBackend(next) {
      selectedBackend = next;
    },
    isEncryptionAvailable: () => isAvailable,
    getSelectedStorageBackend: () => selectedBackend,
    // Reversible obfuscated bytes so raw file inspection catches any accidental plaintext!
    encryptString: (text) => Buffer.from(Buffer.from(text, 'utf8').map((byte) => byte ^ 0x5a)),
    decryptString: (bytes) => Buffer.from(bytes.map((byte) => byte ^ 0x5a)).toString('utf8'),
  };
}

function makeFakeBackend() {
  const sessions = [
    {
      appSessionId: 'chat-1',
      title: 'Windows Chat',
      cwd: '/repo',
      provider: 'codex',
      phase: 'intake',
      createdAt: 1,
      updatedAt: 2,
    },
  ];
  return {
    listSessions: async () => sessions,
    hasKnownSession: async (id) => sessions.some((s) => s.appSessionId === id),
    loadHistory: async () => ({ transcripts: [{ id: 'm1', text: 'hello' }] }),
    sendMessage: async () => undefined,
  };
}

function createSignal() {
  const listeners = new Set();
  return {
    notify() {
      for (const listener of [...listeners]) listener();
    },
    wait(predicate, timeoutMs = 4000) {
      if (predicate()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error('Timed out waiting for condition.'));
        }, timeoutMs);
        timer.unref();
        const check = () => {
          if (!predicate()) return;
          clearTimeout(timer);
          listeners.delete(check);
          resolve();
        };
        listeners.add(check);
      });
    },
  };
}

test('computerRemote refuses plaintext fallback when safeStorage is unavailable or basic_text', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-lock-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const safeStorage = makeSafeStorage({ available: false });
  const handlers = new Map();
  const remote = createComputerRemote({
    app: { getPath: () => dir },
    safeStorage,
    hostModule,
    createBackend: makeFakeBackend,
  });
  t.after(() => remote.close());
  remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });

  await assert.rejects(
    () => handlers.get('computer-remote-set-enabled')({ enabled: true }),
    /secure storage/i,
  );
  await assert.rejects(() => fs.access(path.join(dir, 'remote-pairing.bin')));

  safeStorage.setAvailable(true);
  safeStorage.setBackend('basic_text');
  await assert.rejects(
    () => handlers.get('computer-remote-set-enabled')({ enabled: true }),
    /secure storage/i,
  );
  await assert.rejects(() => fs.access(path.join(dir, 'remote-pairing.bin')));
});

test('two isolated Electron-main instances pair, encrypt credentials, restart without re-pairing, and revoke', async (t) => {
  const winDir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-win-host-'));
  const macDir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-mac-client-'));
  t.after(() =>
    Promise.all([
      fs.rm(winDir, { recursive: true, force: true }),
      fs.rm(macDir, { recursive: true, force: true }),
    ]),
  );

  const winStorage = makeSafeStorage({ backend: 'dpapi' });
  const macStorage = makeSafeStorage({ backend: 'keychain' });

  const createInstance = (dir, safeStorage) => {
    const handlers = new Map();
    const signal = createSignal();
    let latestState = null;
    let latestPolicy = null;
    const remote = createComputerRemote({
      app: { getPath: () => dir },
      safeStorage,
      hostModule,
      createBackend: makeFakeBackend,
      changed: (state) => {
        latestState = state;
        signal.notify();
      },
      policyChanged: (policy) => {
        latestPolicy = policy;
        signal.notify();
      },
    });
    remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
    return {
      remote,
      handlers,
      waitState: (pred) => signal.wait(() => latestState !== null && pred(latestState)),
      waitPolicy: (pred) => signal.wait(() => latestPolicy !== null && pred(latestPolicy)),
    };
  };

  let win = createInstance(winDir, winStorage);
  let mac = createInstance(macDir, macStorage);
  t.after(() => Promise.all([win.remote.close(), mac.remote.close()]));

  // Enable host and verify sidecar sessionCreated follows master switch!
  const enabledState = await win.handlers.get('computer-remote-set-enabled')({ enabled: true });
  assert.equal(enabledState.enabled, true);
  assert.equal(enabledState.listenHost, '127.0.0.1');
  assert.ok(enabledState.listenPort > 0);

  assert.equal(
    win.remote.handleSidecarMessage({ type: 'remote.sessionCreated', appSessionId: 'chat-1' }),
    true,
  );
  await win.waitPolicy((p) => p.sessions['chat-1'] === true);

  // Generate 10-minute invite on Windows and pair from Mac.
  const { invite } = await win.handlers.get('computer-remote-create-invite')();
  const macPairingState = await mac.handlers.get('computer-remote-pair-invite')({
    invite,
    deviceName: 'Mac Test',
  });
  await win.waitState((s) => s.pending.length === 1);
  const winState = await win.handlers.get('computer-remote-state')();
  assert.equal(
    winState.pending[0].verificationCode,
    macPairingState.outgoingPairing.verificationCode,
  );

  // Approve on Windows -> Mac becomes connected.
  await win.handlers.get('computer-remote-decide')({
    pendingId: winState.pending[0].id,
    approved: true,
  });
  await mac.waitState((s) => s.pairedHosts[0]?.status === 'connected');

  // Confirm encrypted vaults on disk contain zero plaintext private keys or device names.
  const winBytes = await fs.readFile(path.join(winDir, 'remote-pairing.bin'), 'utf8');
  const macBytes = await fs.readFile(path.join(macDir, 'remote-pairing.bin'), 'utf8');
  assert.ok(!winBytes.includes('Mac Test'));
  assert.ok(!winBytes.includes('"privateKey"'));
  assert.ok(!macBytes.includes('"clientPrivateKey"'));

  // Restart BOTH instances -> Mac reconnects automatically without re-pairing!
  await mac.remote.close();
  await win.remote.close();

  win = createInstance(winDir, winStorage);
  mac = createInstance(macDir, macStorage);
  await win.remote.resume();
  await mac.remote.resume();

  const macAfterRestart = await mac.handlers.get('computer-remote-state')();
  assert.equal(macAfterRestart.pairedHosts.length, 1);
  assert.equal(macAfterRestart.pairedHosts[0].status, 'connected');

  // Revoke Mac on Windows -> immediately disconnected & removed!
  const winAfterRestart = await win.handlers.get('computer-remote-state')();
  await win.handlers.get('computer-remote-revoke-device')({
    deviceId: winAfterRestart.devices[0].id,
  });
  await mac.waitState((s) => s.pairedHosts[0]?.status === 'revoked');
});
