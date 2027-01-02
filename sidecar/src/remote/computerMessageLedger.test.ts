import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

function ledgerRows(filePath: string) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    return db
      .prepare('SELECT origin, status, text FROM remote_message_queue ORDER BY queue_seq')
      .all();
  } finally {
    db.close();
  }
}

async function waitForRows(filePath: string, count: number): Promise<void> {
  while (ledgerRows(filePath).length < count) {
    await new Promise((resolve) => setImmediate(resolve));
  }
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
    async sendMessage(appSessionId, text) {
      inFlightTurns++;
      maxConcurrentTurns = Math.max(maxConcurrentTurns, inFlightTurns);
      try {
        executionOrder.push(text);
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

  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const policy = createComputerSessionPolicy({ filePath: path.join(dir, 'policy.json') });
  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy,
    backend,
    ledgerPath,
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
  assert.equal(
    (await host.sendHostMessage('shared-concurrent', 'Not queued')).status,
    'direct',
    'with nothing waiting, this computer keeps its own send',
  );
  await client.sendMessage(pair.hostPin, 'shared-concurrent', 'Mac-2', 'mac-2');
  const firstWindows = host.sendHostMessage('shared-concurrent', 'Win-1');
  await client.sendMessage(pair.hostPin, 'shared-concurrent', 'Mac-3', 'mac-3');
  const secondWindows = host.sendHostMessage('shared-concurrent', 'Win-2');

  releaseFirstTurn();
  assert.equal((await firstMac).status, 'completed');

  await signal.wait(() => macTranscript.length === 10);
  assert.equal(maxConcurrentTurns, 1, 'turns must execute strictly serially on the Windows host');

  assert.equal((await firstWindows).status, 'completed');
  assert.equal((await secondWindows).status, 'completed');
  assert.deepEqual(executionOrder, ['Mac-1', 'Mac-2', 'Win-1', 'Mac-3', 'Win-2']);
  assert.ok(
    ledgerRows(ledgerPath).every((row) => row.status === 'completed' && row.text === ''),
    'a sent message leaves no text behind',
  );
  assert.deepEqual(
    macTranscript,
    hostTranscript,
    'Mac and Windows transcripts must end in the exact same order',
  );
});

test('a host restart before completion recovers without loss or duplicate execution', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a3-crash-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const policyFile = path.join(dir, 'policy.json');
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const signal = createSignal();

  const executedBefore: string[] = [];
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

  const policy1 = createComputerSessionPolicy({ filePath: policyFile });
  const host1 = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: policy1,
    backend: makeBackend(executedBefore, true),
    ledgerPath,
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

  const r1 = client.sendMessageSafe(pair.hostPin, 'crash-sess', 'In-flight turn', 'msg-running');
  await inFlightStarted;

  const r2 = await client.sendMessageSafe(pair.hostPin, 'crash-sess', 'Queued turn 1', 'msg-q1');
  const r3 = await client.sendMessageSafe(pair.hostPin, 'crash-sess', 'Queued turn 2', 'msg-q2');
  assert.equal(r2.outcome, 'unconfirmed');
  assert.equal(r2.reason, 'queued');
  assert.equal(r3.outcome, 'unconfirmed');
  assert.equal(r3.reason, 'queued');
  assert.deepEqual(executedBefore, ['In-flight turn']);

  const typedOnWindows = host1.sendHostMessage('crash-sess', 'Typed on Windows');
  await waitForRows(ledgerPath, 4);
  await host1.close();
  assert.equal((await typedOnWindows).status, 'unconfirmed');
  assert.equal((await r1).outcome, 'unconfirmed');
  releaseInFlight();

  // Restart host2 on the same durable SQLite ledger file.
  const executedAfter: string[] = [];
  const policy2 = createComputerSessionPolicy({ filePath: policyFile });
  const host2 = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: policy2,
    backend: makeBackend(executedAfter, false),
    ledgerPath,
    changed: () => signal.notify(),
  });
  t.after(() => host2.close());
  await host2.resume();

  await signal.wait(() => executedAfter.length === 2);
  assert.deepEqual(executedAfter, ['Queued turn 1', 'Queued turn 2']);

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
  assert.deepEqual(executedAfter, ['Queued turn 1', 'Queued turn 2']);
});

test('a revoked device’s waiting message never runs and its text is erased', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-revoked-'));
  const signal = createSignal();
  const policy = createComputerSessionPolicy({ filePath: path.join(dir, 'policy.json') });
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const executed: string[] = [];
  let finishTurn = () => {};
  const turnRunning = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  const host = await createComputerRemoteHost({
    ...createMemoryVault(),
    ledgerPath,
    policy,
    changed: () => signal.notify(),
    backend: singleSessionBackend('revoked', {
      waitForIdle: () => turnRunning,
      async sendMessage(_id, text) {
        executed.push(text);
      },
    }),
  });
  const client = await createComputerRemoteClient({
    ...createMemoryVault(),
    changed: () => signal.notify(),
  });
  t.after(async () => {
    finishTurn();
    await client.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await host.setEnabled(true);
  await policy.setSessionShared('revoked', true);
  const pair = await pairClientToHost(host, client, signal);

  const staleText = 'queued-private-message-fixture';
  const queued = client.sendMessageSafe(pair.hostPin, 'revoked', staleText, 'remote');
  await waitForRows(ledgerPath, 1);
  const typedOnWindows = host.sendHostMessage('revoked', 'typed on Windows');
  await waitForRows(ledgerPath, 2);
  const device = host.snapshot().devices[0];
  assert.ok(device);
  await host.revokeDevice(device.id);
  assert.notEqual((await queued).outcome, 'confirmed');
  assert.deepEqual(
    ledgerRows(ledgerPath).map(({ origin, status }) => ({ origin, status })),
    [
      { origin: 'remote', status: 'failed' },
      { origin: 'host', status: 'queued' },
    ],
  );
  assert.equal((await fs.readFile(ledgerPath)).includes(staleText), false);

  finishTurn();
  assert.equal((await typedOnWindows).status, 'completed');
  assert.deepEqual(executed, ['typed on Windows']);
});

test('a prompt this computer queued first goes before another computer’s message', async (t) => {
  const signal = createSignal();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-composer-'));
  const policy = createComputerSessionPolicy({ filePath: path.join(dir, 'policy.json') });
  const ledgerPath = path.join(dir, 'ledger.sqlite');
  const executed: string[] = [];
  const host = await createComputerRemoteHost({
    ...createMemoryVault(),
    ledgerPath,
    policy,
    changed: () => signal.notify(),
    backend: singleSessionBackend('shared', {
      waitForIdle: () => Promise.resolve(),
      async sendMessage(_id, text) {
        executed.push(text);
      },
    }),
  });
  const client = await createComputerRemoteClient({
    ...createMemoryVault(),
    changed: () => signal.notify(),
  });
  t.after(async () => {
    await client.close();
    await host.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await host.setEnabled(true);
  await policy.setSessionShared('shared', true);
  const pair = await pairClientToHost(host, client, signal);

  host.setComposerQueues(['shared']);
  const fromMac = client.sendMessageSafe(pair.hostPin, 'shared', 'from Mac', 'mac-1');
  await waitForRows(ledgerPath, 1);
  await client.queryMessageStatus(pair.hostPin, 'shared', 'mac-1');
  assert.equal(executed.length, 0);
  executed.push('from Windows');
  host.setComposerQueues([]);
  assert.equal((await fromMac).outcome, 'confirmed');
  assert.deepEqual(executed, ['from Windows', 'from Mac']);
});
