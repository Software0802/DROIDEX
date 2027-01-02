// Exercises Computer Remote inside real Electron on Windows (or macOS/Linux)
// so real OS safeStorage (Windows DPAPI on windows-2025) encrypts/decrypts
// remote-pairing.bin across restarts and runs two isolated host/client instances.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { createComputerRemote } = require('../../electron/computerRemote.cjs');
const { readLoopbackTailscale } = require('./computerRemoteTailscaleFixture.cjs');

const hostModule = path.resolve(__dirname, '../../sidecar/dist/remoteHost.mjs');

async function waitFor(predicate, timeoutMs = 6_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for condition.');
}

function makeFakeBackend() {
  const sessions = [
    {
      appSessionId: 'win-shared',
      title: 'Shared Windows Chat',
      cwd: 'C:\\workspace',
      provider: 'codex',
      phase: 'intake',
      createdAt: 1,
      updatedAt: 2,
    },
    {
      appSessionId: 'win-private',
      title: 'Private Windows Chat',
      cwd: 'C:\\workspace',
      provider: 'codex',
      phase: 'intake',
      createdAt: 1,
      updatedAt: 2,
    },
  ];
  const sent = [];
  const listeners = new Set();
  return {
    sent,
    emit(appSessionId, event) {
      for (const listener of listeners) listener(appSessionId, event);
    },
    listSessions: async () => sessions,
    hasKnownSession: async (id) => sessions.some((s) => s.appSessionId === id),
    loadHistory: async (id) => ({ transcripts: [{ id: `row-${id}`, text: `history:${id}` }] }),
    sendMessage: async (appSessionId, text) => {
      sent.push({ appSessionId, text });
    },
    subscribeEvents: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const fsSync = require('node:fs');
const isolatedElectronProfile = fsSync.mkdtempSync(
  path.join(os.tmpdir(), 'droidex-win-remote-app-'),
);
app.setPath('userData', isolatedElectronProfile);

app.whenReady().then(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-win-remote-dpapi-'));
  const winDir = path.join(root, 'host-profile');
  const macDir = path.join(root, 'client-profile');
  await fs.mkdir(winDir, { recursive: true });
  await fs.mkdir(macDir, { recursive: true });

  const backend = makeFakeBackend();
  const build = (dir) => {
    const handlers = new Map();
    const remote = createComputerRemote({
      app: { getPath: () => dir },
      safeStorage,
      hostModule,
      createBackend: () => backend,
      readTailscale: readLoopbackTailscale,
    });
    remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
    return { remote, handlers };
  };

  let hostInst = build(winDir);
  let clientInst = build(macDir);
  let exitCode = 0;
  try {
    assert.equal(
      safeStorage.isEncryptionAvailable(),
      true,
      'Electron safeStorage (Windows DPAPI) must be available for pairing credentials.',
    );

    const enabled = await hostInst.handlers.get('computer-remote-set-enabled')({ enabled: true });
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.listenHost, '127.0.0.1');
    assert.ok(enabled.listenPort > 0);
    await hostInst.handlers.get('computer-remote-session-set')({
      appSessionId: 'win-shared',
      enabled: true,
    });

    const { invite } = await hostInst.handlers.get('computer-remote-create-invite')();
    const pairing = await clientInst.handlers.get('computer-remote-pair-invite')({
      invite,
      deviceName: 'Mac Client Fixture',
    });
    await waitFor(
      async () => (await hostInst.handlers.get('computer-remote-state')()).pending.length === 1,
    );
    const hostState = await hostInst.handlers.get('computer-remote-state')();
    assert.equal(hostState.pending[0].verificationCode, pairing.outgoingPairing.verificationCode);

    await hostInst.handlers.get('computer-remote-decide')({
      pendingId: hostState.pending[0].id,
      approved: true,
    });
    await waitFor(
      async () =>
        (await clientInst.handlers.get('computer-remote-state')()).pairedHosts[0]?.status ===
        'connected',
    );

    // Raw ciphertext on disk must NOT contain plaintext keys or device names.
    const rawHostVault = await fs.readFile(path.join(winDir, 'remote-pairing.bin'), 'utf8');
    assert.ok(!rawHostVault.includes('Mac Client Fixture'));
    assert.ok(!rawHostVault.includes('"privateKey"'));

    // Restart both instances -> reconnect without re-pairing & verify session auth on Windows!
    await clientInst.remote.close();
    await hostInst.remote.close();

    hostInst = build(winDir);
    clientInst = build(macDir);
    await hostInst.remote.resume();
    await clientInst.remote.resume();

    const clientState = await clientInst.handlers.get('computer-remote-state')();
    const hostPin = clientState.pairedHosts[0].hostPin;
    assert.equal(clientState.pairedHosts[0].status, 'connected');

    const { client } = await clientInst.remote.getRuntime();
    assert.deepEqual(
      (await client.listSessions(hostPin)).map((s) => s.appSessionId),
      ['win-shared'],
    );
    await assert.rejects(() => client.loadHistory(hostPin, 'win-private'), /not shared/i);
    await assert.rejects(() => client.sendMessage(hostPin, 'forged-id', 'no'), /not found/i);
    const sentReceipt = await client.sendMessage(
      hostPin,
      'win-shared',
      'hello from mac',
      'dpapi-msg-1',
    );
    assert.equal(sentReceipt.clientMessageId, 'dpapi-msg-1');
    assert.deepEqual(backend.sent, [{ appSessionId: 'win-shared', text: 'hello from mac' }]);
    const statusAfterSend = await client.queryMessageStatus(hostPin, 'win-shared', 'dpapi-msg-1');
    assert.equal(statusAfterSend.status, 'completed');
    const conflictOutcome = await client.sendMessageSafe(
      hostPin,
      'win-shared',
      'different body with same id',
      'dpapi-msg-1',
    );
    assert.equal(conflictOutcome.outcome, 'rejected');
    assert.equal(conflictOutcome.code, 'message_id_conflict');
    assert.equal(backend.sent.length, 1);

    // Verify host strips raw approval arguments before sending over the encrypted channel.
    const sub = await client.subscribeSession(hostPin, 'win-shared');
    assert.equal(sub.awaitingHostApproval, undefined);
    backend.emit('win-shared', {
      type: 'approval.requested',
      request: {
        appSessionId: 'win-shared',
        requestId: 'req-dpapi-1',
        kind: 'exec',
        title: 'Run command',
        detail: 'deploy --secret=DPAPI_SECRET_ARG_001',
        canAlwaysAllow: false,
        raw: { secret: 'DPAPI_SECRET_ARG_001' },
      },
    });
    const afterApproval = await client.listSessions(hostPin);
    assert.equal(afterApproval[0].awaitingHostApproval, true);
    assert.equal(JSON.stringify(afterApproval).includes('DPAPI_SECRET_ARG_001'), false);
    const subscribedDuringApproval = await client.subscribeSession(hostPin, 'win-shared');
    assert.equal(subscribedDuringApproval.awaitingHostApproval, true);
    assert.equal(JSON.stringify(subscribedDuringApproval).includes('DPAPI_SECRET_ARG_001'), false);

    // Revoke device -> immediate disconnect.
    const refreshedHost = await hostInst.handlers.get('computer-remote-state')();
    await hostInst.handlers.get('computer-remote-revoke-device')({
      deviceId: refreshedHost.devices[0].id,
    });
    await waitFor(
      async () =>
        (await clientInst.handlers.get('computer-remote-state')()).pairedHosts[0]?.status ===
        'revoked',
    );
    console.log(
      `Computer Remote Electron safeStorage (${process.platform}) check passed: DPAPI/Keychain encrypted, paired, restarted, authorized, and revoked.`,
    );
  } catch (error) {
    exitCode = 1;
    console.error(error);
  } finally {
    await clientInst.remote.close().catch(() => {});
    await hostInst.remote.close().catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    await fs.rm(isolatedElectronProfile, { recursive: true, force: true }).catch(() => {});
    app.exit(exitCode);
  }
});
