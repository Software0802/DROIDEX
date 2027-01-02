import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  COMPUTER_INVITE_TTL_MS,
  COMPUTER_REMOTE_HANDLE,
  COMPUTER_REMOTE_PATH,
  acceptHostHello,
  decodeComputerInvite,
  encodeComputerInvite,
  endpointToWebSocketUrl,
  fingerprint,
  parseComputerHostMessage,
  signIdentity,
  validateComputerRemoteEndpoint,
  validateLoopbackListenHost,
  type ComputerHostOfflineReason,
  type SharedSessionSummary,
} from '../../../packages/remote/src/index.js';
import { createComputerRemoteClient } from './computerClient.js';
import { createComputerRemoteHost, type ComputerSessionBackend } from './computerHost.js';
import { createComputerSessionPolicy } from './computerSessionPolicy.js';

function createMemoryVault() {
  let stored: string | null = null;
  return {
    load: async () => stored,
    save: async (value: string) => {
      stored = value;
    },
    raw: () => stored,
  };
}

test('a busy saved port stays unchanged and can be retried after release', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-port-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const vault = createMemoryVault();
  const policy = createComputerSessionPolicy({ filePath: path.join(dir, 'policy.json') });
  const options = {
    load: vault.load,
    save: vault.save,
    policy,
    backend: createFakeBackend([]).backend,
    defaultListenPort: 4160,
  };
  const host = await createComputerRemoteHost(options);
  await host.setEnabled(true);
  await host.close();
  const blocker = http.createServer();
  await new Promise<void>((resolve, reject) =>
    blocker.once('error', reject).listen(4160, '127.0.0.1', resolve),
  );
  t.after(() => blocker.close());
  const restarted = await createComputerRemoteHost(options);
  t.after(() => restarted.close());
  await assert.rejects(restarted.resume(), /4160/);
  assert.equal(restarted.snapshot().portInUse, true);
  await assert.rejects(
    restarted.createInvite({ resolveEndpoint: async () => assert.fail('listener is not bound') }),
    /4160/,
  );
  const stored = vault.raw();
  assert.ok(stored);
  assert.equal(JSON.parse(stored).listenPort, 4160);
  await new Promise<void>((resolve, reject) =>
    blocker.close((error) => (error ? reject(error) : resolve())),
  );
  await restarted.resume();
  assert.equal(restarted.snapshot().listenPort, 4160);
  assert.equal(restarted.snapshot().portInUse, undefined);
});

function createFakeBackend(initial: SharedSessionSummary[]) {
  const sessions = new Map<string, SharedSessionSummary>(
    initial.map((item) => [item.appSessionId, item]),
  );
  const transcripts = new Map<string, unknown[]>();
  const sentMessages: { appSessionId: string; text: string }[] = [];
  const listeners = new Set<(appSessionId: string, event: unknown) => void>();
  let slowHistoryGate: {
    appSessionId: string;
    started: () => void;
    release: () => void;
    aborted: boolean;
  } | null = null;

  const backend: ComputerSessionBackend = {
    async listSessions(_appSessionIds: string[], signal?: AbortSignal) {
      if (signal?.aborted) throw new Error('Aborted');
      return [...sessions.values()];
    },
    async hasKnownSession(appSessionId: string, signal?: AbortSignal) {
      if (signal?.aborted) throw new Error('Aborted');
      return sessions.has(appSessionId);
    },
    async loadHistory(appSessionId, { signal }) {
      if (slowHistoryGate && slowHistoryGate.appSessionId === appSessionId) {
        const gate = slowHistoryGate;
        gate.started();
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            gate.aborted = true;
            reject(new Error('Aborted'));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
          const origRelease = gate.release;
          gate.release = () => {
            signal?.removeEventListener('abort', onAbort);
            origRelease();
            resolve();
          };
        });
      }
      if (signal?.aborted) throw new Error('Aborted');
      return { transcripts: [...(transcripts.get(appSessionId) ?? [])] };
    },
    async sendMessage(appSessionId, text, signal) {
      if (signal?.aborted) throw new Error('Aborted');
      sentMessages.push({ appSessionId, text });
    },
    subscribeEvents(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    backend,
    sessions,
    transcripts,
    sentMessages,
    emit(appSessionId: string, event: unknown) {
      for (const listener of listeners) listener(appSessionId, event);
    },
    blockNextHistory(appSessionId: string) {
      let resolveStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        resolveStarted = resolve;
      });
      const gate = {
        appSessionId,
        started: resolveStarted,
        release: () => undefined,
        aborted: false,
      };
      slowHistoryGate = gate;
      return {
        started,
        release: () => {
          gate.release();
          if (slowHistoryGate === gate) slowHistoryGate = null;
        },
        wasAborted: () => gate.aborted,
      };
    },
  };
}

function createSignal() {
  const listeners = new Set<() => void>();
  return {
    notify() {
      for (const listener of [...listeners]) listener();
    },
    wait(check: () => boolean, timeoutMs = 4_000): Promise<void> {
      if (check()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(onChange);
          reject(new Error('Timed out waiting for condition.'));
        }, timeoutMs);
        timer.unref();
        const onChange = () => {
          if (!check()) return;
          clearTimeout(timer);
          listeners.delete(onChange);
          resolve();
        };
        listeners.add(onChange);
      });
    },
  };
}

test('full lifecycle: invite -> verification code -> approve -> restart reconnect without re-pairing -> revoke aborts in-flight read', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-remote-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const now = 1_700_000_000_000;
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const policyFile = path.join(dir, 'policy.json');
  const signal = createSignal();

  const fake = createFakeBackend([
    {
      appSessionId: 'session-shared',
      title: 'Shared Chat',
      cwd: '/repo/shared',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
    {
      appSessionId: 'session-private',
      title: 'Private Chat',
      cwd: '/repo/private',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
  ]);
  fake.transcripts.set('session-shared', [{ id: 'row-1', text: 'hello from windows' }]);
  fake.transcripts.set('session-private', [{ id: 'row-secret', text: 'must stay private' }]);

  const policy = createComputerSessionPolicy({ filePath: policyFile });
  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy,
    backend: fake.backend,
    changed: () => signal.notify(),
    now: () => now,
  });
  t.after(() => host.close());

  await host.setEnabled(true);
  await policy.setSessionShared('session-shared', true);

  const created = await host.createInvite();
  assert.equal(created.view.expiresAt, now + COMPUTER_INVITE_TTL_MS);
  // Invite token must never be saved in plaintext in the host store.
  assert.ok(!hostVault.raw()?.includes(decodeComputerInvite(created.invite).token));

  const receivedEvents: { appSessionId: string; seq: number; event: unknown }[] = [];
  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    onSessionEvent: (_hostPin, appSessionId, entry) => {
      receivedEvents.push({ appSessionId, seq: entry.seq, event: entry.event });
      signal.notify();
    },
    now: () => now,
  });
  t.after(() => client.close());

  const cancelled = client.pairWithInvite(created.invite, 'Mac Studio');
  assert.equal(client.snapshot().outgoingPairing?.status, 'connecting');
  client.cancelOutgoingPairing();
  await assert.rejects(cancelled, /Pairing cancelled/);
  assert.equal(client.snapshot().outgoingPairing, null);

  // 1. Pair using the one-time invite; both sides derive the exact same verification code.
  const pairing = await client.pairWithInvite(created.invite, 'Mac Studio');
  await signal.wait(() => host.snapshot().pending.length === 1);
  const hostPending = host.snapshot().pending[0];
  assert.ok(hostPending);
  assert.match(pairing.verificationCode, /^\d{3} \d{3}$/);
  assert.equal(hostPending.verificationCode, pairing.verificationCode);

  // Before Windows approves, the Mac client cannot read or write anything.
  await assert.rejects(() => client.listSessions(pairing.hostPin), /Not connected/);

  // 2. Windows approves -> Mac becomes authorized and connected.
  await host.decidePairing(hostPending.id, true);
  await pairing.approved;

  const listed = await client.listSessions(pairing.hostPin);
  assert.deepEqual(
    listed.map((s) => s.appSessionId),
    ['session-shared'],
  );

  const history = await client.loadHistory(pairing.hostPin, 'session-shared');
  assert.deepEqual(history.transcripts, [{ id: 'row-1', text: 'hello from windows' }]);

  const subscribed = await client.subscribeSession(pairing.hostPin, 'session-shared');
  assert.equal(subscribed.seq, 0);
  fake.emit('session-shared', { kind: 'text', text: 'live update 1' });
  fake.emit('session-private', { kind: 'text', text: 'private update must not leak' });
  await signal.wait(() => receivedEvents.length === 1);
  assert.equal(receivedEvents[0]?.appSessionId, 'session-shared');
  assert.deepEqual(receivedEvents[0]?.event, { kind: 'text', text: 'live update 1' });

  await client.sendMessage(pairing.hostPin, 'session-shared', 'run tests');
  assert.deepEqual(fake.sentMessages, [{ appSessionId: 'session-shared', text: 'run tests' }]);

  // 3. Restart BOTH host and client -> Mac reconnects automatically without re-pairing!
  await client.close();
  await host.close();

  const restartedPolicy = createComputerSessionPolicy({ filePath: policyFile });
  const restartedHost = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: restartedPolicy,
    backend: fake.backend,
    now: () => now,
  });
  t.after(() => restartedHost.close());
  await restartedHost.resume();

  const restartedClient = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    now: () => now,
  });
  t.after(() => restartedClient.close());
  await restartedClient.resumeHosts();

  assert.equal(restartedClient.snapshot().pairedHosts[0]?.status, 'connected');
  const listedAfterRestart = await restartedClient.listSessions(pairing.hostPin);
  assert.deepEqual(
    listedAfterRestart.map((s) => s.appSessionId),
    ['session-shared'],
  );

  // Publish an event before subscribing so replay (补播) returns it.
  fake.emit('session-shared', { kind: 'text', text: 'missed while offline' });
  const replayed = await restartedClient.subscribeSession(pairing.hostPin, 'session-shared', 0);
  assert.equal(replayed.replayed.length, 1);
  assert.deepEqual(replayed.replayed[0]?.event, { kind: 'text', text: 'missed while offline' });

  // 4. Revoke Mac while a history read is IN FLIGHT -> aborted immediately, reconnect rejected!
  const gate = fake.blockNextHistory('session-shared');
  const inFlight = restartedClient.loadHistory(pairing.hostPin, 'session-shared');
  const inFlightRejected = assert.rejects(() => inFlight);
  await gate.started;

  const deviceId = restartedHost.snapshot().devices[0]?.id;
  assert.ok(deviceId);
  await restartedHost.revokeDevice(deviceId);

  await inFlightRejected;
  assert.equal(gate.wasAborted(), true);
  gate.release();

  // Reconnect with the revoked key must fail!
  await assert.rejects(() => restartedClient.connectHost(pairing.hostPin), /revoked|not paired/i);
  assert.equal(restartedClient.snapshot().pairedHosts[0]?.status, 'revoked');
});

test('negative security cases: expired invite, reused invite, wrong host identity, tampered ciphertext, unshared session, forged ID, non-loopback/non-tailscale/funnel', async (t) => {
  // Network & transport boundary checks
  assert.equal(validateLoopbackListenHost('127.0.0.1'), '127.0.0.1');
  assert.equal(validateLoopbackListenHost('::1'), '::1');
  for (const badHost of ['0.0.0.0', '::', '192.168.1.5', '10.0.0.2', 'localhost']) {
    assert.throws(() => validateLoopbackListenHost(badHost), /loopback/i);
  }
  assert.equal(
    validateComputerRemoteEndpoint('https://win-workstation.tailnet-abc.ts.net'),
    'https://win-workstation.tailnet-abc.ts.net',
  );
  assert.equal(
    validateComputerRemoteEndpoint('http://win-workstation.tailnet-abc.ts.net:8080'),
    'http://win-workstation.tailnet-abc.ts.net:8080',
  );
  assert.equal(
    validateComputerRemoteEndpoint('http://100.80.12.34:4201'),
    'http://100.80.12.34:4201',
  );
  assert.equal(validateComputerRemoteEndpoint('http://127.0.0.1:4201'), 'http://127.0.0.1:4201');
  assert.equal(validateComputerRemoteEndpoint('http://[::1]:4201'), 'http://[::1]:4201');
  for (const forbidden of [
    'http://192.168.1.25:4201',
    'http://10.0.0.10:4201',
    'http://172.16.0.5:4201',
    'http://mybox.local:4201',
    'https://example.com',
    'wss://droidex-relay.mdanas7869292.workers.dev',
    'https://droidex.vercel.app',
  ]) {
    assert.throws(() => validateComputerRemoteEndpoint(forbidden), /Tailscale Serve|loopback/i);
  }

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-neg-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let now = 1_700_000_000_000;
  const hostVault = createMemoryVault();
  const fake = createFakeBackend([
    {
      appSessionId: 'shared-1',
      title: 'Shared',
      cwd: '/repo',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
    {
      appSessionId: 'unshared-1',
      title: 'Unshared',
      cwd: '/repo',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
  ]);
  fake.transcripts.set('unshared-1', [{ id: 'secret-row', text: 'do not expose' }]);

  const policy = createComputerSessionPolicy({ filePath: path.join(dir, 'policy.json') });
  const signal = createSignal();
  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy,
    backend: fake.backend,
    changed: () => signal.notify(),
    now: () => now,
  });
  t.after(() => host.close());

  await host.setEnabled(true);
  await policy.setSessionShared('shared-1', true);
  const listenUrl = host.getListenUrl();
  assert.ok(listenUrl);

  // Funnel header must be rejected with 403 at HTTP upgrade!
  const funnelStatus = await new Promise<number>((resolve, reject) => {
    const parsed = new URL(listenUrl);
    const req = http.request({
      host: parsed.hostname,
      port: Number(parsed.port),
      path: COMPUTER_REMOTE_PATH,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'),
        'Sec-WebSocket-Version': '13',
        'Tailscale-Funnel-Request': '?1',
      },
    });
    req.on('response', (res) => {
      resolve(res.statusCode ?? 0);
      res.resume();
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(funnelStatus, 403);

  // 1. Expired invite (client clock AND spoofed client bypassing client check -> server rejects!)
  const expiring = await host.createInvite();
  now += COMPUTER_INVITE_TTL_MS + 1;
  const expiredClient = await createComputerRemoteClient({
    load: async () => null,
    save: async () => undefined,
    now: () => now,
  });
  t.after(() => expiredClient.close());
  await assert.rejects(() => expiredClient.pairWithInvite(expiring.invite), /expired/i);
  assert.equal(expiredClient.snapshot().outgoingPairing?.errorCode, 'invite_expired');

  // Spoof client clock back before expiry so the expired invite actually reaches the server.
  const spoofedClient = await createComputerRemoteClient({
    load: async () => null,
    save: async () => undefined,
    now: () => now - COMPUTER_INVITE_TTL_MS,
  });
  t.after(() => spoofedClient.close());
  await assert.rejects(() => spoofedClient.pairWithInvite(expiring.invite), /expired/i);
  assert.equal(spoofedClient.snapshot().outgoingPairing?.errorCode, 'invite_expired');

  // 2. Reused invite -> second use fails immediately!
  const singleUse = await host.createInvite();
  const legitVault = createMemoryVault();
  const legitClient = await createComputerRemoteClient({
    load: legitVault.load,
    save: legitVault.save,
    now: () => now,
  });
  t.after(() => legitClient.close());
  const firstPair = await legitClient.pairWithInvite(singleUse.invite, 'Legit Mac');
  await signal.wait(() => host.snapshot().pending.length === 1);

  const replayClient = await createComputerRemoteClient({
    load: async () => null,
    save: async () => undefined,
    now: () => now,
  });
  t.after(() => replayClient.close());
  await assert.rejects(
    () => replayClient.pairWithInvite(singleUse.invite, 'Attacker Mac'),
    /already been used/i,
  );

  // Approve legit client for unshared/forged checks below.
  await host.decidePairing(host.snapshot().pending[0]!.id, true);
  await firstPair.approved;

  // 3. Wrong host identity pin -> handshake rejected before sending auth!
  const decoded = decodeComputerInvite(singleUse.invite);
  const wrongPin = await fingerprint({
    kty: 'EC',
    crv: 'P-256',
    x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    y: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  });
  const wrongPinInvite = encodeComputerInvite({
    ...decoded,
    hostPin: wrongPin,
    expiresAt: now + COMPUTER_INVITE_TTL_MS,
  });
  const wrongHostClient = await createComputerRemoteClient({
    load: async () => null,
    save: async () => undefined,
    now: () => now,
  });
  t.after(() => wrongHostClient.close());
  await assert.rejects(
    () => wrongHostClient.pairWithInvite(wrongPinInvite, 'Mac'),
    /identity changed/i,
  );
  assert.equal(wrongHostClient.snapshot().outgoingPairing?.errorCode, 'identity_mismatch');

  // 4. Tampered encrypted frame -> server rejects and closes socket immediately!
  const ws = new WebSocket(endpointToWebSocketUrl(listenUrl));
  const tamperedClosed = await new Promise<boolean>((resolve, reject) => {
    let channelReady = false;
    ws.on('message', async (raw) => {
      if (channelReady) return;
      channelReady = true;
      try {
        const hostHello: unknown = JSON.parse(raw.toString('utf8'));
        const { clientHello, channel } = await acceptHostHello(
          COMPUTER_REMOTE_HANDLE,
          host.snapshot().hostPin,
          hostHello,
        );
        ws.send(JSON.stringify(clientHello));
        const keyPair = await crypto.subtle.generateKey(
          { name: 'ECDSA', namedCurve: 'P-256' },
          true,
          ['sign', 'verify'],
        );
        const pub = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
        const sig = await signIdentity(keyPair.privateKey, channel.challenge);
        const validEncrypted = await channel.encrypt({
          type: 'chunk',
          seq: 1,
          end: true,
          zip: false,
          data: JSON.stringify([
            { type: 'auth.connect', publicKey: pub, signature: sig, deviceName: 'Tamper' },
          ]),
        });
        // Flip characters in the AES-GCM ciphertext!
        const flipped =
          validEncrypted.ciphertext.slice(0, -4) +
          (validEncrypted.ciphertext.endsWith('AAAA') ? 'BBBB' : 'AAAA');
        ws.send(JSON.stringify({ ...validEncrypted, ciphertext: flipped }));
      } catch (error) {
        reject(error);
      }
    });
    ws.on('close', () => resolve(true));
    ws.on('error', () => resolve(true));
  });
  assert.equal(tamperedClosed, true);

  // 5. Unshared session -> list omits it; history, subscribe, replay, send ALL fail!
  const listed = await legitClient.listSessions(firstPair.hostPin);
  assert.deepEqual(
    listed.map((s) => s.appSessionId),
    ['shared-1'],
  );
  await assert.rejects(
    () => legitClient.loadHistory(firstPair.hostPin, 'unshared-1'),
    /not shared/i,
  );
  await assert.rejects(
    () => legitClient.subscribeSession(firstPair.hostPin, 'unshared-1', 0),
    /not shared/i,
  );
  await assert.rejects(
    () => legitClient.sendMessage(firstPair.hostPin, 'unshared-1', 'sneaky send'),
    /not shared/i,
  );

  // 6. Forged session ID -> history, subscribe, replay, send ALL fail!
  await assert.rejects(
    () => legitClient.loadHistory(firstPair.hostPin, 'forged-session-999'),
    /not found/i,
  );
  await assert.rejects(
    () => legitClient.subscribeSession(firstPair.hostPin, 'forged-session-999', 0),
    /not found/i,
  );
  await assert.rejects(
    () => legitClient.sendMessage(firstPair.hostPin, 'forged-session-999', 'forged send'),
    /not found/i,
  );
  assert.deepEqual(fake.sentMessages, []);
});

test('master switch & per-session switch combinations persist across restart and unsharing aborts active reads immediately', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-policy-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const policyFile = path.join(dir, 'policy.json');
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const now = 1_700_000_000_000;

  const fake = createFakeBackend([
    {
      appSessionId: 's-before',
      title: 'Before Master On',
      cwd: '/repo',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
    {
      appSessionId: 's-after',
      title: 'After Master On',
      cwd: '/repo',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
    {
      appSessionId: 's-keep',
      title: 'Stays Shared',
      cwd: '/repo',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
    {
      appSessionId: 's-while-off',
      title: 'Created While Off',
      cwd: '/repo',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
  ]);

  const signal = createSignal();
  const revokeRef: { current: ((id: string) => void) | null } = { current: null };
  const policy = createComputerSessionPolicy({
    filePath: policyFile,
    onSessionRevoked: (id) => revokeRef.current?.(id),
  });
  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy,
    backend: fake.backend,
    changed: () => signal.notify(),
    now: () => now,
  });
  revokeRef.current = (id) => host.revokeSessionImmediately(id);
  t.after(() => host.close());

  // Master starts OFF: s-before created before master ON -> default OFF, cannot enable.
  await policy.onSessionCreated('s-before');
  assert.equal(policy.isSessionShared('s-before'), false);
  await assert.rejects(() => policy.setSessionShared('s-before', true), /Turn on Remote/i);

  // Turn master ON: s-before stays OFF; new sessions s-after and s-keep default ON!
  await host.setEnabled(true);
  assert.equal(policy.isSessionShared('s-before'), false);
  await policy.onSessionCreated('s-after');
  await policy.onSessionCreated('s-keep');
  assert.equal(policy.isSessionShared('s-after'), true);
  assert.equal(policy.isSessionShared('s-keep'), true);

  // Override defaults individually: s-before -> ON, s-after -> OFF!
  await policy.setSessionShared('s-before', true);
  await policy.setSessionShared('s-after', false);
  assert.equal(policy.isSessionShared('s-before'), true);
  assert.equal(policy.isSessionShared('s-after'), false);
  assert.equal(policy.isSessionShared('s-keep'), true);

  // Pair a Mac client.
  const revokedNotices: { appSessionId: string; reason: string }[] = [];
  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    onSessionRevoked: (_hostPin, appSessionId, reason) => {
      revokedNotices.push({ appSessionId, reason });
      signal.notify();
    },
    now: () => now,
  });
  t.after(() => client.close());

  const inv = await host.createInvite();
  const pair = await client.pairWithInvite(inv.invite, 'Mac');
  await signal.wait(() => host.snapshot().pending.length === 1);
  await host.decidePairing(host.snapshot().pending[0]!.id, true);
  await pair.approved;

  assert.deepEqual((await client.listSessions(pair.hostPin)).map((s) => s.appSessionId).sort(), [
    's-before',
    's-keep',
  ]);

  // Subscribe + start an in-flight read on s-before, then turn OFF s-before's switch!
  await client.subscribeSession(pair.hostPin, 's-before');
  const gate = fake.blockNextHistory('s-before');
  const pendingRead = client.loadHistory(pair.hostPin, 's-before');
  const pendingReadRejected = assert.rejects(() => pendingRead, /revoked|not shared/i);
  await gate.started;

  await policy.setSessionShared('s-before', false);

  await pendingReadRejected;
  assert.equal(gate.wasAborted(), true);
  gate.release();
  await signal.wait(() => revokedNotices.some((item) => item.appSessionId === 's-before'));
  // Replay on s-before must also fail now, while s-keep continues working!
  await assert.rejects(() => client.subscribeSession(pair.hostPin, 's-before', 0), /not shared/i);
  assert.deepEqual(
    (await client.listSessions(pair.hostPin)).map((s) => s.appSessionId),
    ['s-keep'],
  );

  // Turn master OFF while an in-flight read on s-keep is running -> immediate abort & disconnect!
  const keepGate = fake.blockNextHistory('s-keep');
  const keepRead = client.loadHistory(pair.hostPin, 's-keep');
  const keepReadRejected = assert.rejects(() => keepRead);
  await keepGate.started;

  await host.setEnabled(false);
  await keepReadRejected;
  assert.equal(keepGate.wasAborted(), true);
  keepGate.release();
  assert.equal(host.getListenUrl(), null);

  // Creating s-while-off while master is OFF -> stays OFF even after master turns back ON.
  await policy.onSessionCreated('s-while-off');
  await assert.rejects(() => policy.setSessionShared('s-while-off', true), /Turn on Remote/i);

  // Restart with master OFF -> stays OFF, then turn master ON -> all explicit choices preserved!
  await client.close();
  await host.close();

  const reloadedPolicy = createComputerSessionPolicy({ filePath: policyFile });
  await reloadedPolicy.load();
  assert.equal(reloadedPolicy.isMasterEnabled(), false);
  assert.equal(reloadedPolicy.isSessionShared('s-keep'), false);
  await assert.rejects(() => reloadedPolicy.setSessionShared('s-keep', true), /Turn on Remote/i);

  await reloadedPolicy.setMasterEnabled(true);
  assert.equal(reloadedPolicy.isSessionShared('s-keep'), true);
  assert.equal(reloadedPolicy.isSessionShared('s-before'), false);
  assert.equal(reloadedPolicy.isSessionShared('s-after'), false);
  assert.equal(reloadedPolicy.isSessionShared('s-while-off'), false);
});

test('host broadcasts structured offline reasons (sleeping, signed_out, app_exited) and client clears them on host.online or reconnect', async (t) => {
  assert.throws(
    () => parseComputerHostMessage({ type: 'host.offline', reason: 'unknown', at: 1 }),
    /Unsupported host message/i,
  );
  assert.throws(
    () => parseComputerHostMessage({ type: 'host.offline', reason: 'sleeping', at: 'now' }),
    /Unsupported host message/i,
  );
  assert.throws(
    () => parseComputerHostMessage({ type: 'host.online', at: 1.5 }),
    /Unsupported host message/i,
  );

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-offline-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let now = 1_700_000_000_000;
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const policyFile = path.join(dir, 'policy.json');
  const signal = createSignal();
  const offlineCallbacks: { hostPin: string; reason: ComputerHostOfflineReason; at: number }[] = [];

  const fake = createFakeBackend([
    {
      appSessionId: 'session-live',
      title: 'Live Task',
      cwd: '/repo/live',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
  ]);

  const policy = createComputerSessionPolicy({ filePath: policyFile });
  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy,
    backend: fake.backend,
    changed: () => signal.notify(),
    now: () => now,
  });
  t.after(() => host.close());

  await host.setEnabled(true);
  await policy.setSessionShared('session-live', true);

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    changed: () => signal.notify(),
    onHostOffline: (hostPin, reason, at) => {
      offlineCallbacks.push({ hostPin, reason, at });
      signal.notify();
    },
    now: () => now,
  });
  t.after(() => client.close());

  const invite = await host.createInvite();
  const pair = await client.pairWithInvite(invite.invite, 'MacBook');
  await signal.wait(() => host.snapshot().pending.length === 1);
  await host.decidePairing(host.snapshot().pending[0]!.id, true);
  await pair.approved;
  assert.equal(client.snapshot().pairedHosts[0]?.offlineReason, undefined);

  // 1. Sleep (disconnect: false) -> host.online clears offlineReason in place.
  now += 1_000;
  await host.notifyOffline('sleeping', { disconnect: false });
  await signal.wait(() => client.snapshot().pairedHosts[0]?.offlineReason === 'sleeping');
  assert.equal(client.snapshot().pairedHosts[0]?.status, 'disconnected');
  assert.equal(client.snapshot().pairedHosts[0]?.offlineAt, now);

  now += 1_000;
  await host.notifyOnline();
  await signal.wait(() => client.snapshot().pairedHosts[0]?.offlineReason === undefined);
  assert.equal(client.snapshot().pairedHosts[0]?.status, 'connected');
  assert.equal(client.snapshot().pairedHosts[0]?.offlineAt, undefined);

  // 2. Sleep with disconnect -> preserved across socket close, cleared upon reconnect (auth.ok).
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await host.notifyOffline('sleeping', { disconnect: true });
  await signal.wait(() => client.snapshot().pairedHosts[0]?.reconnecting === true);
  // The host still answers until it is asleep; reconnecting to it would lose the reason.
  t.mock.timers.tick(5_000);
  assert.equal(client.snapshot().pairedHosts[0]?.status, 'disconnected');
  assert.equal(client.snapshot().pairedHosts[0]?.offlineReason, 'sleeping');
  t.mock.timers.reset();
  // Listener stayed up for wake-up reconnect.
  await host.notifyOnline();
  await client.connectHost(pair.hostPin);
  assert.equal(client.snapshot().pairedHosts[0]?.status, 'connected');
  assert.equal(client.snapshot().pairedHosts[0]?.offlineReason, undefined);
  assert.equal(client.snapshot().pairedHosts[0]?.offlineAt, undefined);

  // 3. Signed out -> client receives signed_out and preserves it after disconnect.
  now += 1_000;
  await host.notifyOffline('signed_out', { disconnect: true });
  await signal.wait(
    () =>
      client.snapshot().pairedHosts[0]?.offlineReason === 'signed_out' &&
      client.snapshot().pairedHosts[0]?.status === 'disconnected',
  );
  await client.connectHost(pair.hostPin);
  assert.equal(client.snapshot().pairedHosts[0]?.offlineReason, undefined);

  // 4. Explicit app exit via host.close({ offlineReason: 'app_exited' }) -> client receives app_exited
  // and keeps it even if a reconnect attempt fails while the host is exited.
  now += 1_000;
  await host.close({ offlineReason: 'app_exited' });
  await signal.wait(
    () =>
      client.snapshot().pairedHosts[0]?.offlineReason === 'app_exited' &&
      client.snapshot().pairedHosts[0]?.status === 'disconnected',
  );
  await assert.rejects(() => client.connectHost(pair.hostPin));
  assert.equal(client.snapshot().pairedHosts[0]?.offlineReason, 'app_exited');
  assert.equal(client.snapshot().pairedHosts[0]?.offlineAt, now);
  // Second close is idempotent.
  await host.close({ offlineReason: 'app_exited' });

  // Restarting host and reconnecting clears app_exited.
  const restartedHost = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: createComputerSessionPolicy({ filePath: policyFile }),
    backend: fake.backend,
    now: () => now,
  });
  t.after(() => restartedHost.close());
  await restartedHost.resume();
  await client.connectHost(pair.hostPin);
  assert.equal(client.snapshot().pairedHosts[0]?.status, 'connected');
  assert.equal(client.snapshot().pairedHosts[0]?.offlineReason, undefined);
  assert.equal(client.snapshot().pairedHosts[0]?.offlineAt, undefined);

  assert.deepEqual(
    offlineCallbacks.map((entry) => entry.reason),
    ['sleeping', 'sleeping', 'signed_out', 'app_exited'],
  );
});
