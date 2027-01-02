import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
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
  };
}

function createSignal() {
  const listeners = new Set<() => void>();
  return {
    notify() {
      for (const listener of [...listeners]) listener();
    },
    wait(check: () => boolean, timeoutMs = 6_000): Promise<void> {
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

function makeTranscriptEvent(appSessionId: string, id: string, text: string, author?: 'user') {
  return {
    id,
    appSessionId,
    sourceSessionId: author === 'user' ? 'user' : appSessionId,
    role: 'primary',
    ts: Date.now(),
    kind: 'text',
    text,
    ...(author ? { author } : {}),
  };
}

function singleSessionBackend(
  appSessionId: string,
  overrides: Partial<ComputerSessionBackend> = {},
): ComputerSessionBackend {
  return {
    async listSessions() {
      return [
        {
          appSessionId,
          title: `Session ${appSessionId}`,
          cwd: `/repo/${appSessionId}`,
          provider: 'codex',
          phase: 'running',
          createdAt: 1,
          updatedAt: 2,
        },
      ];
    },
    async hasKnownSession(id) {
      return id === appSessionId;
    },
    async loadHistory() {
      return { transcripts: [] };
    },
    async sendMessage() {},
    ...overrides,
  };
}

async function pairClientToHost(
  host: Awaited<ReturnType<typeof createComputerRemoteHost>>,
  client: Awaited<ReturnType<typeof createComputerRemoteClient>>,
  signal: ReturnType<typeof createSignal>,
) {
  const invite = await host.createInvite();
  const pair = await client.pairWithInvite(invite.invite, 'Mac');
  await signal.wait(() => host.snapshot().pending.length === 1);
  await host.decidePairing(host.snapshot().pending[0]!.id, true);
  await pair.approved;
  return pair;
}

test('concurrent Mac and Windows inputs serialize strictly by Windows persistent queue order with identical transcripts on both ends', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a3-concurrent-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const signal = createSignal();
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const listeners = new Set<(appSessionId: string, event: unknown) => void>();
  const hostTranscript: { author?: string; text: string }[] = [];
  const executionOrder: string[] = [];
  const executionIds: string[] = [];
  let inFlightTurns = 0;
  let maxConcurrentTurns = 0;
  let seqCounter = 0;
  let releaseFirstTurn: () => void = () => undefined;
  let firstTurnStartedResolve!: () => void;
  const firstTurnStarted = new Promise<void>((resolve) => {
    firstTurnStartedResolve = resolve;
  });

  const backend = singleSessionBackend('shared-concurrent', {
    async loadHistory() {
      return {
        transcripts: hostTranscript.map((row, idx) =>
          makeTranscriptEvent(
            'shared-concurrent',
            `hist-${String(idx)}`,
            row.text,
            row.author === 'user' ? 'user' : undefined,
          ),
        ),
      };
    },
    async sendMessage(appSessionId, text, _signal, meta) {
      inFlightTurns++;
      maxConcurrentTurns = Math.max(maxConcurrentTurns, inFlightTurns);
      try {
        executionOrder.push(text);
        assert.ok(meta?.clientMessageId);
        executionIds.push(meta.clientMessageId);
        const userRow = makeTranscriptEvent(
          appSessionId,
          `u-${String(++seqCounter)}`,
          text,
          'user',
        );
        hostTranscript.push({ author: 'user', text });
        for (const listener of listeners) {
          listener(appSessionId, { type: 'event.appended', event: userRow });
        }
        if (executionOrder.length === 1) {
          firstTurnStartedResolve();
          await new Promise<void>((resolve) => {
            releaseFirstTurn = resolve;
          });
        }
        const replyText = `reply:${text}`;
        const replyRow = makeTranscriptEvent(appSessionId, `a-${String(++seqCounter)}`, replyText);
        hostTranscript.push({ text: replyText });
        for (const listener of listeners) {
          listener(appSessionId, { type: 'event.appended', event: replyRow });
        }
      } finally {
        inFlightTurns--;
      }
    },
    subscribeEvents(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });

  const policy = createComputerSessionPolicy({ filePath: path.join(dir, 'policy.json') });
  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy,
    backend,
    ledgerPath: path.join(dir, 'ledger.sqlite'),
    changed: () => signal.notify(),
  });
  t.after(() => host.close());
  await host.setEnabled(true);
  await policy.setSessionShared('shared-concurrent', true);

  const macTranscript: { author?: string; text: string }[] = [];
  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    changed: () => signal.notify(),
    onSessionEvent: (_hostPin, _appSessionId, entry) => {
      const payload = entry.event as { type?: string; event?: { author?: string; text?: string } };
      if (payload.type === 'event.appended' && payload.event?.text) {
        macTranscript.push({
          ...(payload.event.author ? { author: payload.event.author } : {}),
          text: payload.event.text,
        });
        signal.notify();
      }
    },
  });
  t.after(() => client.close());

  const pair = await pairClientToHost(host, client, signal);
  await client.subscribeSession(pair.hostPin, 'shared-concurrent');

  const firstMac = client.sendMessage(pair.hostPin, 'shared-concurrent', 'Mac-1', 'mac-1');
  await firstTurnStarted;
  await Promise.all([
    Promise.resolve(host.enqueueHostMessage('shared-concurrent', 'Win-1', 'win-1')),
    client.sendMessage(pair.hostPin, 'shared-concurrent', 'Mac-2', 'mac-2'),
    Promise.resolve(host.enqueueHostMessage('shared-concurrent', 'Win-2', 'win-2')),
    client.sendMessage(pair.hostPin, 'shared-concurrent', 'Mac-3', 'mac-3'),
    Promise.resolve(host.enqueueHostMessage('shared-concurrent', 'Win-3', 'win-3')),
  ]);

  assert.equal(host.listSessionQueue('shared-concurrent').length, 6);
  releaseFirstTurn();
  assert.equal((await firstMac).status, 'completed');

  await signal.wait(() => macTranscript.length === 12);
  assert.equal(maxConcurrentTurns, 1, 'turns must execute strictly serially on the Windows host');

  const persistedQueue = host.listSessionQueue('shared-concurrent');
  assert.equal(persistedQueue.length, 6);
  assert.equal(
    persistedQueue.every((row) => row.status === 'completed'),
    true,
  );
  assert.deepEqual(
    executionIds,
    persistedQueue.map((row) => row.clientMessageId),
    'execution order must strictly match persistent queue_seq order',
  );
  assert.deepEqual(executionOrder, hostTranscript.filter((row) => row.author === 'user').map((row) => row.text));
  assert.ok(persistedQueue.every((row) => row.text === ''));
  assert.deepEqual(
    macTranscript,
    hostTranscript,
    'Mac and Windows transcripts must end in the exact same order',
  );
});

test('crash before registration commit and crash after enqueue before completion recover without loss or duplicate execution', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a3-crash-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const policyFile = path.join(dir, 'policy.json');
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const signal = createSignal();

  const executedPhase1: string[] = [];
  let releaseInFlight!: () => void;
  let inFlightStartedResolve!: () => void;
  const inFlightStarted = new Promise<void>((resolve) => {
    inFlightStartedResolve = resolve;
  });

  const makeBackend = (executedLog: string[], blockFirst: boolean): ComputerSessionBackend =>
    singleSessionBackend('crash-sess', {
      async sendMessage(_appSessionId, text, abortSignal) {
        executedLog.push(text);
        if (blockFirst && executedLog.length === 1) {
          inFlightStartedResolve();
          await new Promise<void>((resolve, reject) => {
            releaseInFlight = resolve;
            abortSignal?.addEventListener(
              'abort',
              () => {
                reject(new Error('Aborted'));
              },
              { once: true },
            );
          });
        }
        signal.notify();
      },
    });

  let failBeforeCommitId: string | null = 'msg-before-commit';
  const policy1 = createComputerSessionPolicy({ filePath: policyFile });
  const host1 = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: policy1,
    backend: makeBackend(executedPhase1, true),
    ledgerPath,
    beforeRegisterCommit: ({ clientMessageId }) => {
      if (clientMessageId === failBeforeCommitId) {
        throw new Error('SIMULATED_CRASH_BEFORE_COMMIT');
      }
    },
    changed: () => signal.notify(),
  });
  await host1.setEnabled(true);
  await policy1.setSessionShared('crash-sess', true);

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    reconnectBaseDelayMs: 40,
    reconnectMaxDelayMs: 120,
    changed: () => signal.notify(),
  });
  t.after(() => client.close());

  const pair = await pairClientToHost(host1, client, signal);

  // Phase 1: Crash BEFORE SQLite commit rolls back atomically.
  const crashedBeforeCommit = await client.sendMessageSafe(
    pair.hostPin,
    'crash-sess',
    'never committed',
    'msg-before-commit',
  );
  assert.equal(crashedBeforeCommit.outcome, 'rejected');
  assert.equal(executedPhase1.length, 0);
  const unknownStatus = await client.queryMessageStatus(
    pair.hostPin,
    'crash-sess',
    'msg-before-commit',
  );
  assert.equal(unknownStatus.status, 'unknown');

  // Phase 2: Crash AFTER enqueue while msg-running is in-flight and msg-q1/msg-q2 are queued.
  failBeforeCommitId = null;
  const r1 = client.sendMessageSafe(
    pair.hostPin,
    'crash-sess',
    'In-flight turn',
    'msg-running',
  );
  await inFlightStarted;

  const r2 = await client.sendMessageSafe(pair.hostPin, 'crash-sess', 'Queued turn 1', 'msg-q1');
  const r3 = await client.sendMessageSafe(pair.hostPin, 'crash-sess', 'Queued turn 2', 'msg-q2');
  assert.equal(r2.outcome, 'unconfirmed');
  assert.equal(r2.reason, 'queued');
  assert.equal(r3.outcome, 'unconfirmed');
  assert.equal(r3.reason, 'queued');
  assert.deepEqual(executedPhase1, ['In-flight turn']);

  await host1.close();
  assert.equal((await r1).outcome, 'unconfirmed');
  releaseInFlight();

  // Restart host2 on the same durable SQLite ledger file.
  const executedPhase2: string[] = [];
  const policy2 = createComputerSessionPolicy({ filePath: policyFile });
  const host2 = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: policy2,
    backend: makeBackend(executedPhase2, false),
    ledgerPath,
    changed: () => signal.notify(),
  });
  t.after(() => host2.close());
  await host2.resume();

  await signal.wait(() => executedPhase2.length === 2);
  assert.deepEqual(executedPhase2, ['Queued turn 1', 'Queued turn 2']);

  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'connected');
  assert.equal(
    (await client.queryMessageStatus(pair.hostPin, 'crash-sess', 'msg-running')).status,
    'unconfirmed',
  );
  assert.equal(
    (await client.queryMessageStatus(pair.hostPin, 'crash-sess', 'msg-q1')).status,
    'completed',
  );
  assert.equal(
    (await client.queryMessageStatus(pair.hostPin, 'crash-sess', 'msg-q2')).status,
    'completed',
  );
  assert.equal(
    (await client.queryMessageStatus(pair.hostPin, 'crash-sess', 'msg-before-commit')).status,
    'unknown',
  );
  assert.deepEqual(executedPhase2, ['Queued turn 1', 'Queued turn 2']);
});

test('a device revoked while a local send is running cannot execute its queued message', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-revoked-'));
  const signal = createSignal();
  const policy = createComputerSessionPolicy({ filePath: path.join(dir, 'policy.json') });
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const executed: string[] = [];
  let releaseLocal = () => {};
  const localRunning = new Promise<void>((resolve) => {
    releaseLocal = resolve;
  });
  const host = await createComputerRemoteHost({
    ...createMemoryVault(),
    ledgerPath,
    policy,
    changed: () => signal.notify(),
    backend: singleSessionBackend('revoked', {
      async sendMessage(_id, text) {
        executed.push(text);
        signal.notify();
        if (text === 'local message') await localRunning;
      },
    }),
  });
  const client = await createComputerRemoteClient({
    ...createMemoryVault(),
    changed: () => signal.notify(),
  });
  t.after(async () => {
    releaseLocal();
    await client.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await host.setEnabled(true);
  await policy.setSessionShared('revoked', true);
  const pair = await pairClientToHost(host, client, signal);
  await host.enqueueHostMessage('revoked', 'local message', 'local');
  await signal.wait(() => executed.length === 1);

  const staleText = 'queued-private-message-fixture';
  const queued = await client.sendMessageSafe(pair.hostPin, 'revoked', staleText, 'remote');
  assert.equal(queued.outcome, 'unconfirmed');
  assert.equal(queued.reason, 'queued');
  const device = host.snapshot().devices[0];
  assert.ok(device);
  await host.revokeDevice(device.id);
  assert.equal(host.queryMessageStatus('revoked', 'remote').status, 'failed');
  assert.equal(host.listSessionQueue('revoked').find((row) => row.clientMessageId === 'remote')?.text, '');
  assert.equal((await fs.readFile(ledgerPath)).includes(staleText), false);

  await host.enqueueHostMessage('revoked', 'next local message', 'next');
  releaseLocal();
  await signal.wait(() => executed.length === 2);
  assert.deepEqual(executed, ['local message', 'next local message']);
});
