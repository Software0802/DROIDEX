const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createComputerRemote } = require('./computerRemote.cjs');
const { readComputerRemoteTailscale } = require('./computerRemoteTailscale.cjs');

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

export function createComputerAuthorizedDirs({ filePath, onChanged }) {
  let directories = [];
  let loaded = false;
  const snap = () => ({ directories: directories.map((d) => ({ ...d })) });
  const write = () => fs.writeFile(filePath, JSON.stringify({ version: 1, directories }));
  return {
    async load() {
      if (loaded) return snap();
      loaded = true;
      try {
        const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
        directories = Array.isArray(parsed.directories) ? parsed.directories : [];
      } catch {}
      return snap();
    },
    snapshot: snap,
    async assertAuthorizedDirectory(dirPath) { const entry = directories.find((dir) => dir.path === dirPath); if (!entry) throw new Error('not authorized'); return { root: entry, resolvedPath: entry.path }; },
    async addDirectory(dirPath, label) {
      await this.load();
      directories = [...directories, { id: 'dir-' + String(directories.length + 1), path: dirPath, label: label || dirPath, addedAt: 1 }];
      await write();
      onChanged?.(snap());
      return snap();
    },
    async removeDirectory(pathOrId) {
      await this.load();
      directories = directories.filter((d) => d.id !== pathOrId && d.path !== pathOrId);
      await write();
      onChanged?.(snap());
      return snap();
    },
    flush: async () => {},
  };
}

export function createComputerUploadsHost() {
  return { upload: async () => ({}), resolveForSend: async () => [], revokeDevice() {}, revokeSession() {} };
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
    async listLocalDecisionWorkspaces() { return [{ rootId: 'dir-1', rootPath: '/dev/projects', path: '/dev/projects', name: 'Projects', isGitRepo: true }]; },
    getDeviceConnectionId() { return undefined; },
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
    async createInvite({ resolveEndpoint }) {
      if (!state.enabled) throw new Error('Turn on Computer Remote first.');
      return { invite: await resolveEndpoint(snap()), state: snap() };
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
    async resolveApprovalLocal(params) {
      return { appSessionId: params.appSessionId, interactionRequestId: params.interactionRequestId, applied: true, alreadySettled: false, settlement: { requestId: params.interactionRequestId, appSessionId: params.appSessionId, hostGeneration: 'g1', status: 'settled', settledBy: 'host', decision: params.decision, settledAt: 1 } };
    },
    async resolveQuestionLocal(params) {
      return { appSessionId: params.appSessionId, interactionRequestId: params.interactionRequestId, applied: true, alreadySettled: false, settlement: { requestId: params.interactionRequestId, appSessionId: params.appSessionId, hostGeneration: 'g1', status: 'settled', settledBy: 'host', decision: params.cancelled ? 'cancelled' : 'answered', settledAt: 1 } };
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
    async listProjects() { return { authorizedDirs: [], projects: [{ rootId: 'r1', rootPath: '/dev', path: '/dev/app', name: 'app', isGitRepo: true }] }; },
    async getProjectBranches(_hostPin, projectPath) { return { projectPath, isGitRepo: true, currentBranch: 'main', detached: false, localBranches: [], remoteBranches: [], worktrees: [] }; },
    async checkoutBranch(_hostPin, input) { return { projectPath: input.projectPath, currentBranch: input.branch, detached: false, ok: true }; },
    async createWorktree(_hostPin, input) { if (input.clientRequestId === 'uncertain') { const error = new Error('uncertain'); error.code = 'worktree_unconfirmed'; throw error; } return { projectPath: input.projectPath, worktreePath: input.projectPath + '/.worktrees/wt', branch: input.clientRequestId }; },
    async createSession(_hostPin, input) { return { clientRequestId: input.clientRequestId, session: { appSessionId: 'win-new', title: input.title || 'New', cwd: input.cwd, provider: 'codex', phase: 'intake', createdAt: 1, updatedAt: 1 }, deduplicated: false }; },
    async uploadAttachment(_hostPin, input) { return { attachmentId: 'att-1', fileName: input.fileName, mimeType: input.mimeType, kind: input.kind, sizeBytes: 4, sha256: 'a'.repeat(64) }; },
    async respondApproval(_hostPin, input) { return { appSessionId: input.appSessionId, interactionRequestId: input.interactionRequestId, applied: true, alreadySettled: false, settlement: { requestId: input.interactionRequestId, appSessionId: input.appSessionId, hostGeneration: input.hostGeneration, status: 'settled', settledBy: 'remote', decision: input.decision, settledAt: 1 } }; },
    async respondQuestion(_hostPin, input) { return { appSessionId: input.appSessionId, interactionRequestId: input.interactionRequestId, applied: true, alreadySettled: false, settlement: { requestId: input.interactionRequestId, appSessionId: input.appSessionId, hostGeneration: input.hostGeneration, status: 'settled', settledBy: 'remote', decision: input.cancelled ? 'cancelled' : 'answered', settledAt: 1 } }; },
    async stopSession() {},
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

test('creating an invite requires a fresh, unambiguous private TCP route', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-serve-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hostModule = await writeStubHostModule(dir);
  const address = 'cedar.tailnet.ts.net';
  let status = { BackendState: 'Running', Self: { DNSName: `${address}.` } };
  const route = { TCP: { 7443: { TCPForward: '127.0.0.1:4202' } } };
  let serve = route;
  const handlers = new Map();
  const remote = createComputerRemote({
    app: { getPath: () => dir },
    safeStorage: makeSafeStorage(),
    hostModule,
    readTailscale: (listener) =>
      readComputerRemoteTailscale(listener, async (_command, args) => {
        if (args.join(' ') === 'status --json') {
          if (!status) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          return { stdout: JSON.stringify(status) };
        }
        assert.deepEqual(args, ['serve', 'status', '--json']);
        return { stdout: JSON.stringify(serve) };
      }),
  });
  t.after(() => remote.close());
  remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
  const check = handlers.get('computer-remote-tailscale');
  const invite = handlers.get('computer-remote-create-invite');
  await handlers.get('computer-remote-set-enabled')({ enabled: true });
  assert.deepEqual(await check(), {
    status: 'connected',
    address,
    route: { status: 'ready', address, port: 7443, target: '127.0.0.1:4202' },
  });
  assert.equal((await invite()).invite, `http://${address}:7443`);

  // A previous successful check must not let a later unsafe rule create an invite.
  const manual = { endpointUrl: 'https://manual.tailnet.ts.net' };
  serve = { ...route, Foreground: { instance: { AllowFunnel: { [`${address}:7443`]: true } } } };
  await assert.rejects(() => invite(manual), /Funnel is on/);
  serve = {
    ...route,
    Foreground: { instance: { TCP: { 7443: { TCPForward: '127.0.0.1:8080' } } } },
  };
  await assert.rejects(() => invite(manual), /could not verify/);
  serve = { TCP: { 7443: { TCPForward: '127.0.0.1:4203' } } };
  await assert.rejects(() => invite(manual), /No Serve rule/);
  serve = { TCP: { 7443: { TCPForward: '127.0.0.1:4202', TerminateTLS: address } } };
  await assert.rejects(() => invite(manual), /without TLS termination/);
  serve = null;
  await assert.rejects(() => invite(manual), /Set up a Tailscale Serve TCP route/);
  status = { BackendState: 'NeedsLogin' };
  assert.equal((await check()).status, 'signed_out');
  await assert.rejects(() => invite(manual), /Sign in to Tailscale/);
  status = null;
  assert.equal((await check()).status, 'missing');
  await assert.rejects(() => invite(manual), /Install Tailscale/);
});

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

test('computerRemote A4 IPC guards local-only authorized dirs against remote senders and routes project/upload/approval/stop calls', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-a4-ipc-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hostModule = await writeStubHostModule(dir);
  const safeStorage = makeSafeStorage({ backend: 'dpapi' });

  const handlers = new Map();
  const dirSnapshots = [];
  const remote = createComputerRemote({
    app: { getPath: () => dir },
    safeStorage,
    hostModule,
    authorizedDirsChanged: (snap) => dirSnapshots.push(snap),
  });
  t.after(() => remote.close());
  remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });

  // Remote sender MUST be rejected from adding/removing authorized dirs or calling host-local approval resolution.
  const remoteSender = { id: 'remote:peer-1' };
  await assert.rejects(
    () => handlers.get('computer-remote-local-attachment-upload')({ path: path.join(dir, 'synthetic.txt') }, remoteSender),
    /locally on the host/i,
  );
  const syntheticAttachment = path.join(dir, 'synthetic.txt');
  await fs.writeFile(syntheticAttachment, 'synthetic');
  const uploadedLocal = await handlers.get('computer-remote-local-attachment-upload')({ hostPin: 'host-pin', appSessionId: 's1', path: syntheticAttachment });
  assert.equal(uploadedLocal.fileName, 'synthetic.txt');
  await assert.rejects(
    () =>
      handlers.get('computer-remote-authorized-dirs-add')(
        { path: '/evil', label: 'Evil' },
        remoteSender,
      ),
    /locally on the host/i,
  );
  await assert.rejects(
    () =>
      handlers.get('computer-remote-authorized-dirs-remove')({ pathOrId: 'dir-1' }, remoteSender),
    /locally on the host/i,
  );
  await assert.rejects(
    () =>
      handlers.get('computer-remote-host-approval-resolve')(
        { appSessionId: 's1', interactionRequestId: 'r1', decision: 'allow_once' },
        remoteSender,
      ),
    /locally on the host/i,
  );
  await assert.rejects(
    () => handlers.get('computer-remote-decision-workspaces')({}, remoteSender),
    /locally on the host/i,
  );
  await assert.rejects(
    () => handlers.get('computer-remote-decision-access-list')({}, remoteSender),
    /locally on the host/i,
  );
  await assert.rejects(
    () =>
      handlers.get('computer-remote-decision-access-set')(
        { deviceId: 'dev-1', workspace: '/dev/projects', enabled: true },
        remoteSender,
      ),
    /locally on the host/i,
  );

  // Local sender succeeds and persists authorized dirs.
  const added = await handlers.get('computer-remote-authorized-dirs-add')({
    path: '/dev/projects',
    label: 'Projects',
  });
  assert.equal(added.directories.length, 1);
  assert.equal(dirSnapshots.length, 1);
  assert.equal(
    (await handlers.get('computer-remote-authorized-dirs-list')()).directories.length,
    1,
  );

  // Client A4 IPC handlers route cleanly.
  const projects = await handlers.get('computer-remote-projects-list')({ hostPin: 'host-pin' });
  assert.equal(projects.projects[0].name, 'app');
  const worktree = await handlers.get('computer-remote-project-worktree-create')({
    hostPin: 'host-pin',
    projectPath: '/dev/app',
    clientRequestId: 'stable',
  });
  assert.equal(worktree.branch, 'stable');
  assert.deepEqual(
    await handlers.get('computer-remote-project-worktree-create')({
      hostPin: 'host-pin',
      projectPath: '/dev/app',
      clientRequestId: 'uncertain',
    }),
    { unconfirmed: true },
  );
  const created = await handlers.get('computer-remote-session-create')({
    hostPin: 'host-pin',
    clientRequestId: 'cr-1',
    cwd: '/dev/app',
  });
  assert.equal(created.session.appSessionId, 'win-new');
  const uploaded = await handlers.get('computer-remote-attachment-upload')({
    hostPin: 'host-pin',
    kind: 'file',
    fileName: 'a.txt',
    mimeType: 'text/plain',
    dataBase64: 'aGk=',
  });
  assert.equal(uploaded.attachmentId, 'att-1');
  const approved = await handlers.get('computer-remote-approval-respond')({
    hostPin: 'host-pin',
    appSessionId: 'win-new',
    interactionRequestId: 'apr-1',
    hostGeneration: 'g1',
    decision: 'allow_once',
  });
  assert.equal(approved.applied, true);
  await handlers.get('computer-remote-session-stop')({
    hostPin: 'host-pin',
    appSessionId: 'win-new',
  });
});

test('failed session-sharing save cannot restore remote approval access after restart', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-decision-restart-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hostModule = await writeStubHostModule(dir);
  const run = {};
  function createInstance() {
    const handlers = new Map();
    const remote = createComputerRemote({ app: { getPath: () => dir }, safeStorage: makeSafeStorage({ backend: 'dpapi' }), hostModule, platform: 'win32', computerAuthorityRun: () => run, computerAuthority: async () => undefined });
    remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
    return { remote, handlers };
  }
  let instance = createInstance();
  await instance.handlers.get('computer-remote-set-enabled')({ enabled: true });
  await instance.handlers.get('computer-remote-decide')({ pendingId: 'dev-1', approved: true });
  await instance.handlers.get('computer-remote-authorized-dirs-add')({ path: '/dev/projects', label: 'Projects' });
  await instance.handlers.get('computer-remote-session-set')({ appSessionId: 'session', enabled: true });
  const access = await instance.handlers.get('computer-remote-decision-access-set')({ deviceId: 'dev-1', workspace: '/dev/projects', enabled: true });
  assert.equal(access.length, 1);
  const policyFile = path.join(dir, 'remote-session-policy.json');
  const backup = path.join(dir, 'synthetic-policy-before-failure.json');
  await fs.rename(policyFile, backup);
  await fs.mkdir(policyFile);
  await assert.rejects(instance.handlers.get('computer-remote-session-set')({ appSessionId: 'session', enabled: false }));
  await fs.rmdir(policyFile);
  await fs.rename(backup, policyFile);
  await instance.remote.close();
  instance = createInstance();
  t.after(() => instance.remote.close());
  await instance.remote.resume();
  assert.equal((await instance.handlers.get('computer-remote-policy-get')()).sessions.session, true);
  assert.deepEqual(await instance.handlers.get('computer-remote-decision-access-list')(), []);
});
