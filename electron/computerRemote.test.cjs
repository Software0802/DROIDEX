const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createComputerRemote } = require('./computerRemote.cjs');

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
    // Reversible obfuscated bytes so raw file inspection catches any accidental plaintext.
    encryptString: (text) => Buffer.from(Buffer.from(text, 'utf8').map((byte) => byte ^ 0x5a)),
    decryptString: (bytes) => Buffer.from(bytes.map((byte) => byte ^ 0x5a)).toString('utf8'),
  };
}

// Self-contained stub module so `npm run test:electron` never depends on a prior
// sidecar bundle build (matching electron/remoteAccess.test.cjs).
async function writeStubHostModule(dir) {
  const file = path.join(dir, 'stub-remote-host.mjs');
  await fs.writeFile(
    file,
    `import fs from 'node:fs/promises';
export function createComputerSessionPolicy({ filePath, onChanged, onSessionRevoked }) {
  let masterEnabled = false;
  let sessions = {};
  let loaded = false;
  const snap = () => ({ masterEnabled, sessions: { ...sessions } });
  const write = () => fs.writeFile(filePath, JSON.stringify({ version: 1, masterEnabled, sessions }));
  return {
    async load() {
      if (loaded) return snap();
      loaded = true;
      try {
        const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
        masterEnabled = Boolean(parsed.masterEnabled);
        sessions = { ...(parsed.sessions ?? {}) };
      } catch {}
      return snap();
    },
    snapshot: snap,
    isMasterEnabled: () => masterEnabled,
    isSessionShared: (id) => masterEnabled && sessions[id] === true,
    async setMasterEnabled(enabled) {
      await this.load();
      masterEnabled = enabled;
      await write();
      onChanged?.(snap());
      return snap();
    },
    async onSessionCreated(id) {
      await this.load();
      if (!(id in sessions)) sessions[id] = masterEnabled;
      await write();
      onChanged?.(snap());
      return snap();
    },
    async setSessionShared(id, enabled) {
      await this.load();
      if (!masterEnabled) throw new Error('Turn on Remote in Settings first.');
      const prev = sessions[id] === true;
      sessions[id] = enabled;
      if (prev && !enabled) onSessionRevoked?.(id);
      await write();
      onChanged?.(snap());
      return snap();
    },
    flush: async () => {},
  };
}

export async function createComputerRemoteHost({ load, save, policy, changed }) {
  const stored = await load();
  const state = stored
    ? JSON.parse(stored)
    : { enabled: false, listenHost: '127.0.0.1', listenPort: 4202, endpointUrl: '', hostPin: 'host-pin', hostName: 'WinHost', privateKey: 'secret-host-key', devices: [] };
  const snap = () => ({
    enabled: state.enabled,
    listenHost: state.listenHost,
    listenPort: state.enabled ? state.listenPort : null,
    endpointUrl: state.endpointUrl,
    status: state.enabled ? 'listening' : 'off',
    hostPin: state.hostPin,
    hostName: state.hostName,
    activeInvite: null,
    pending: [],
    devices: state.devices,
  });
  return {
    snapshot: snap,
    revokeSessionImmediately() {},
    async resume() {
      await policy.setMasterEnabled(state.enabled);
      changed?.(snap());
      return snap();
    },
    async setEnabled(enabled) {
      state.enabled = enabled;
      await policy.setMasterEnabled(enabled);
      await save(JSON.stringify(state));
      changed?.(snap());
      return snap();
    },
    async configure(patch) {
      Object.assign(state, patch);
      await save(JSON.stringify(state));
      changed?.(snap());
      return snap();
    },
    async createInvite() {
      if (!state.enabled) throw new Error('Turn on Computer Remote first.');
      return { invite: 'droidex-pair:v1:stub', state: snap() };
    },
    async decidePairing(pendingId, approved) {
      if (approved) state.devices.push({ id: pendingId, name: 'Mac Test', pairedAt: 1, lastSeenAt: 1, connected: true });
      await save(JSON.stringify(state));
      changed?.(snap());
      return snap();
    },
    async revokeDevice(deviceId) {
      state.devices = state.devices.filter((d) => d.id !== deviceId);
      await save(JSON.stringify(state));
      changed?.(snap());
      return snap();
    },
    async close() {},
  };
}

export async function createComputerRemoteClient({ load, save, changed, onSessionsChanged, onHostCleared }) {
  const stored = await load();
  const state = stored ? JSON.parse(stored) : { clientPrivateKey: 'secret-client-key', pairedHosts: [] };
  const snap = () => ({ pairedHosts: state.pairedHosts, outgoingPairing: null });
  return {
    snapshot: snap,
    async pairWithInvite(invite) {
      state.pairedHosts.push({ hostPin: 'host-pin', hostName: 'WinHost', endpoint: invite, pairedAt: 1, lastConnectedAt: 1, status: 'connected' });
      await save(JSON.stringify(state));
      changed?.(snap());
      onSessionsChanged?.('host-pin', 'WinHost', [{ appSessionId: 'win-1', title: 'Win Chat', cwd: 'C:\\\\work', provider: 'codex', phase: 'intake', createdAt: 1, updatedAt: 2 }]);
      return snap();
    },
    cancelOutgoingPairing: snap,
    async connectHost() { return snap(); },
    disconnectHost(hostPin) {
      onHostCleared?.(hostPin, 'disconnected');
      changed?.(snap());
      return snap();
    },
    async resumeHosts() {},
    async removeHost(hostPin) {
      state.pairedHosts = state.pairedHosts.filter((h) => h.hostPin !== hostPin);
      await save(JSON.stringify(state));
      onHostCleared?.(hostPin, 'removed');
      changed?.(snap());
      return snap();
    },
    async loadHistory(_hostPin, appSessionId) { return { transcripts: [{ id: 't1', appSessionId }] }; },
    async subscribeSession() { return { generation: 'g1', seq: 0, replayed: [], awaitingHostApproval: false }; },
    unsubscribeSession() {},
    async sendMessage() {},
    async close() {},
  };
}

export function createSidecarSessionBackend() {
  return { listSessions: async () => [], hasKnownSession: async () => false, loadHistory: async () => ({ transcripts: [] }), sendMessage: async () => {} };
}
`,
  );
  return file;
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
  const hostModule = await writeStubHostModule(dir);

  const safeStorage = makeSafeStorage({ available: false });
  const handlers = new Map();
  const remote = createComputerRemote({
    app: { getPath: () => dir },
    safeStorage,
    hostModule,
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

test('computerRemote encrypts vault via safeStorage, persists across restart, and applies session creation defaults', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-vault-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hostModule = await writeStubHostModule(dir);
  const safeStorage = makeSafeStorage({ backend: 'dpapi' });

  const createInstance = () => {
    const handlers = new Map();
    const signal = createSignal();
    let latestPolicy = null;
    const remote = createComputerRemote({
      app: { getPath: () => dir },
      safeStorage,
      hostModule,
      policyChanged: (policy) => {
        latestPolicy = policy;
        signal.notify();
      },
    });
    remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
    return {
      remote,
      handlers,
      waitPolicy: (pred) => signal.wait(() => latestPolicy !== null && pred(latestPolicy)),
    };
  };

  let instance = createInstance();
  t.after(() => instance.remote.close());

  // Session created while master is OFF defaults to OFF.
  assert.equal(
    instance.remote.handleSidecarMessage({
      type: 'remote.sessionCreated',
      appSessionId: 'chat-before',
    }),
    true,
  );
  await instance.waitPolicy((p) => p.sessions['chat-before'] === false);

  // Enable master switch, pair device & host, create session while master is ON.
  const enabledState = await instance.handlers.get('computer-remote-set-enabled')({
    enabled: true,
  });
  assert.equal(enabledState.enabled, true);
  assert.equal(enabledState.listenHost, '127.0.0.1');

  assert.equal(
    instance.remote.handleSidecarMessage({
      type: 'remote.sessionCreated',
      appSessionId: 'chat-after',
    }),
    true,
  );
  await instance.waitPolicy((p) => p.sessions['chat-after'] === true);

  await instance.handlers.get('computer-remote-decide')({ pendingId: 'dev-1', approved: true });
  await instance.handlers.get('computer-remote-pair-invite')({
    invite: 'https://win.tailnet.ts.net',
  });

  // Paired host sessions list reflects pushed sessions, and disconnect clears them cleanly.
  const listedRemote = await instance.handlers.get('computer-remote-sessions-list')();
  assert.equal(listedRemote.length, 1);
  assert.equal(listedRemote[0].hostName, 'WinHost');
  assert.equal(listedRemote[0].sessions[0].appSessionId, 'win-1');

  await instance.handlers.get('computer-remote-disconnect-host')({ hostPin: 'host-pin' });
  assert.deepEqual(await instance.handlers.get('computer-remote-sessions-list')(), []);

  // Confirm raw ciphertext on disk contains zero plaintext keys or names.
  const rawVault = await fs.readFile(path.join(dir, 'remote-pairing.bin'), 'utf8');
  assert.ok(!rawVault.includes('secret-host-key'));
  assert.ok(!rawVault.includes('secret-client-key'));
  assert.ok(!rawVault.includes('Mac Test'));

  // Restart and verify vault & policy restore cleanly.
  await instance.remote.close();
  instance = createInstance();
  await instance.remote.resume();

  const restoredState = await instance.handlers.get('computer-remote-state')();
  assert.equal(restoredState.enabled, true);
  assert.equal(restoredState.devices.length, 1);
  assert.equal(restoredState.pairedHosts.length, 1);

  const restoredPolicy = await instance.handlers.get('computer-remote-policy-get')();
  assert.equal(restoredPolicy.masterEnabled, true);
  assert.equal(restoredPolicy.sessions['chat-before'], false);
  assert.equal(restoredPolicy.sessions['chat-after'], true);

  // Revoke device removes it and persists.
  await instance.handlers.get('computer-remote-revoke-device')({ deviceId: 'dev-1' });
  const afterRevoke = await instance.handlers.get('computer-remote-state')();
  assert.equal(afterRevoke.devices.length, 0);
});
