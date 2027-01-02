import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import type { ClientCommand } from '@droidex/protocol';
import {
  COMPUTER_REMOTE_PATH,
  hashComputerMessageContent,
  type ComputerReplayGapReason,
  type ComputerSessionEvent,
} from '../../../packages/remote/src/index.js';
import { createComputerRemoteClient } from './computerClient.js';
import {
  createComputerRemoteHost,
  createSidecarSessionBackend,
  type ComputerSessionBackend,
} from './computerHost.js';
import { createComputerSessionPolicy } from './computerSessionPolicy.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import {
  createSessionManagerTestContext,
  historicalSummary,
} from '../testing/sessionManagerTestContext.js';

function createMemoryVault() {
  let stored: string | null = null;
  return {
    load: async () => stored,
    save: async (value: string) => {
      stored = value;
    },
  };
}

test('local bridge waits for a correlated Windows receipt, including a late rejection', async (t) => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 4130 });
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  const backend = createSidecarSessionBackend({
    bridgeInfo: async () => ({ port: 4130, token: 'isolated-test' }),
  });
  t.after(async () => {
    backend.close?.();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });
  wss.on('connection', (socket) => {
    socket.on('message', (payload) => {
      const command = JSON.parse(payload.toString()) as {
        type: string;
        text: string;
        appSessionId: string;
        requestId: string;
      };
      if (command.type !== 'session.send') return;
      const { appSessionId, requestId } = command;
      socket.send(
        JSON.stringify({ type: 'session.sendAccepted', appSessionId, requestId: 'unrelated' }),
      );
      const reply =
        command.text === 'rejected'
          ? { type: 'error', requestId, message: 'Windows rejected the message.' }
          : { type: 'session.sendAccepted', appSessionId, requestId };
      setTimeout(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(reply));
      }, 350);
    });
  });
  await assert.rejects(
    backend.sendMessage('synthetic-session', 'rejected'),
    /Windows rejected the message/,
  );
  await backend.sendMessage('synthetic-session', 'accepted');
});

test('a shared chat in a folder reaches the host without changing the sidebar list', async (t) => {
  const h = createSessionManagerTestContext();
  const folder = path.resolve('/synthetic/Fieldnotes');
  writeProviderConversation(h.home, 'provider-1', 'Shared chat');
  h.fixture.seedHistorySummaries([
    { ...historicalSummary('in-folder', 'provider-1'), cwd: folder },
  ]);
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 4130 });
  await once(wss, 'listening');
  const backend = createSidecarSessionBackend({
    bridgeInfo: async () => ({ port: 4130, token: 'isolated-test' }),
  });
  t.after(async () => {
    backend.close?.();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await h.dispose();
  });
  wss.on('connection', (socket) => {
    socket.on('message', (payload) => {
      void (async () => {
        const command = JSON.parse(payload.toString()) as ClientCommand;
        if (command.type === 'session.summaries') {
          const { type, requestId, appSessionIds } = command;
          const sessions = await h.manager.sessionFiles.summariesOf(appSessionIds);
          socket.send(JSON.stringify({ type, requestId, sessions }));
          return;
        }
        await h.handle(command);
        for (const event of h.events) socket.send(JSON.stringify(event));
      })();
    });
  });
  const listed = await backend.listSessions(['in-folder', 'deleted-since']);
  assert.deepEqual(
    listed.map(({ appSessionId, cwd }) => ({ appSessionId, cwd })),
    [{ appSessionId: 'in-folder', cwd: folder }],
  );
  assert.equal(
    h.events.some((event) => event.type === 'sessions.list'),
    false,
  );
});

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

async function createFaultProxy(targetUrl: string) {
  let rejectConnections = false;
  let dropNextHostFrames = 0;
  let closeAfterDrop = false;
  let connectAttempts = 0;
  const activePairs = new Set<{ client: WebSocket; upstream: WebSocket }>();

  const server = http.createServer((_req, res) => {
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket: net.Socket, head) => {
    connectAttempts++;
    if (rejectConnections) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (clientWs) => {
      const upstream = new WebSocket(`${targetUrl}${COMPUTER_REMOTE_PATH}`);
      const pair = { client: clientWs, upstream };
      activePairs.add(pair);
      const pendingFromClient: { data: RawData; isBinary: boolean }[] = [];

      const teardown = () => {
        activePairs.delete(pair);
        if (
          clientWs.readyState === WebSocket.OPEN ||
          clientWs.readyState === WebSocket.CONNECTING
        ) {
          clientWs.terminate();
        }
        if (
          upstream.readyState === WebSocket.OPEN ||
          upstream.readyState === WebSocket.CONNECTING
        ) {
          upstream.terminate();
        }
      };

      upstream.on('open', () => {
        for (const frame of pendingFromClient.splice(0)) {
          if (upstream.readyState === WebSocket.OPEN) {
            upstream.send(frame.data, { binary: frame.isBinary });
          }
        }
      });
      clientWs.on('message', (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(data, { binary: isBinary });
        } else if (upstream.readyState === WebSocket.CONNECTING) {
          pendingFromClient.push({ data, isBinary });
        }
      });
      upstream.on('message', (data, isBinary) => {
        if (dropNextHostFrames > 0) {
          dropNextHostFrames--;
          if (closeAfterDrop) {
            closeAfterDrop = false;
            teardown();
          }
          return;
        }
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });
      clientWs.on('close', teardown);
      clientWs.on('error', teardown);
      upstream.on('close', teardown);
      upstream.on('error', teardown);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = `http://127.0.0.1:${String(addr.port)}`;

  return {
    url,
    connectAttempts: () => connectAttempts,
    setRejectConnections(value: boolean) {
      rejectConnections = value;
    },
    severAll() {
      for (const pair of [...activePairs]) {
        pair.client.terminate();
        pair.upstream.terminate();
      }
      activePairs.clear();
    },
    dropNextHostFrameAndClose() {
      dropNextHostFrames = 1;
      closeAfterDrop = true;
    },
    async close() {
      this.severAll();
      await new Promise<void>((resolve) => {
        wss.close(() => {
          resolve();
        });
      });
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

function makeTranscriptEvent(appSessionId: string, id: string, text: string) {
  return {
    id,
    appSessionId,
    sourceSessionId: appSessionId,
    role: 'primary',
    ts: Date.now(),
    kind: 'text',
    text,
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

async function createHostWithSession(options: {
  dir: string;
  sessionId: string;
  backend: ComputerSessionBackend;
  hostVault: ReturnType<typeof createMemoryVault>;
  signal: ReturnType<typeof createSignal>;
}) {
  const policy = createComputerSessionPolicy({ filePath: path.join(options.dir, 'policy.json') });
  const host = await createComputerRemoteHost({
    load: options.hostVault.load,
    save: options.hostVault.save,
    policy,
    backend: options.backend,
    ledgerPath: path.join(options.dir, 'ledger.sqlite'),
    changed: () => options.signal.notify(),
  });
  await host.setEnabled(true);
  await policy.setSessionShared(options.sessionId, true);
  return host;
}

async function pairClientToHost(
  host: Awaited<ReturnType<typeof createComputerRemoteHost>>,
  client: Awaited<ReturnType<typeof createComputerRemoteClient>>,
  signal: ReturnType<typeof createSignal>,
  endpointUrl?: string,
) {
  const invite = await host.createInvite(endpointUrl ? { endpointUrl } : undefined);
  const pair = await client.pairWithInvite(invite.invite, 'Mac');
  await signal.wait(() => host.snapshot().pending.length === 1);
  await host.decidePairing(host.snapshot().pending[0]!.id, true);
  await pair.approved;
  return pair;
}

test('network drop mid-stream triggers exponential backoff reconnect and exact seq replay with no duplicates or gaps', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a3-netdrop-'));

  const signal = createSignal();
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const listeners = new Set<(appSessionId: string, event: unknown) => void>();
  const historyRows: unknown[] = [];

  const backend = singleSessionBackend('stream-1', {
    async loadHistory() {
      return { transcripts: [...historyRows] };
    },
    subscribeEvents(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });

  const emitText = (index: number) => {
    const row = makeTranscriptEvent('stream-1', `evt-${String(index)}`, `chunk-${String(index)}`);
    historyRows.push(row);
    for (const listener of listeners) {
      listener('stream-1', { type: 'event.appended', event: row });
    }
  };

  const host = await createHostWithSession({
    dir,
    sessionId: 'stream-1',
    backend,
    hostVault,
    signal,
  });
  t.after(() => host.close());

  const proxy = await createFaultProxy(host.getListenUrl()!);
  t.after(() => proxy.close());

  const appliedSeqs: number[] = [];
  const appliedTexts: string[] = [];
  let cursor: { generation: string; seq: number } | null = null;
  let reconnectCount = 0;
  let lastStatus = '';

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    reconnectBaseDelayMs: 40,
    reconnectMaxDelayMs: 200,
    changed: (snap) => {
      const status = snap.pairedHosts[0]?.status ?? '';
      if (lastStatus && lastStatus !== 'connected' && status === 'connected') {
        reconnectCount++;
      }
      lastStatus = status;
      signal.notify();
    },
    onSessionEvent: (_hostPin, _appSessionId, entry) => {
      if (cursor && entry.generation === cursor.generation && entry.seq <= cursor.seq) return;
      cursor = { generation: entry.generation, seq: entry.seq };
      appliedSeqs.push(entry.seq);
      const evt = (entry.event as { event?: { text?: string } }).event;
      if (evt?.text) appliedTexts.push(evt.text);
      signal.notify();
    },
  });
  t.after(() => client.close());
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const pair = await pairClientToHost(host, client, signal, proxy.url);
  const sub1 = await client.subscribeSession(pair.hostPin, 'stream-1');
  cursor = { generation: sub1.generation, seq: sub1.seq };

  emitText(1);
  emitText(2);
  emitText(3);
  await signal.wait(() => appliedSeqs.length === 3);
  assert.deepEqual(appliedSeqs, [1, 2, 3]);

  const attemptsBeforeCut = proxy.connectAttempts();
  proxy.setRejectConnections(true);
  proxy.severAll();

  await signal.wait(() => client.snapshot().pairedHosts[0]?.reconnecting === true);
  await signal.wait(() => proxy.connectAttempts() >= attemptsBeforeCut + 2);
  assert.ok((client.snapshot().pairedHosts[0]?.reconnectAttempt ?? 0) >= 2);

  emitText(4);
  emitText(5);
  emitText(6);
  emitText(7);

  proxy.setRejectConnections(false);
  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'connected');
  assert.equal(reconnectCount, 1);

  const sub2 = await client.subscribeSession(pair.hostPin, 'stream-1', {
    afterSeq: cursor.seq,
    generation: cursor.generation,
  });
  assert.equal(sub2.needsSnapshot, false);
  assert.deepEqual(
    sub2.replayed.map((e) => e.seq),
    [4, 5, 6, 7],
  );
  for (const entry of sub2.replayed) {
    if (entry.seq <= cursor.seq) continue;
    cursor = { generation: entry.generation, seq: entry.seq };
    appliedSeqs.push(entry.seq);
    const evt = (entry.event as { event?: { text?: string } }).event;
    if (evt?.text) appliedTexts.push(evt.text);
  }

  emitText(8);
  emitText(9);
  await signal.wait(() => appliedSeqs.length === 9);
  assert.deepEqual(appliedSeqs, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(appliedTexts, [
    'chunk-1',
    'chunk-2',
    'chunk-3',
    'chunk-4',
    'chunk-5',
    'chunk-6',
    'chunk-7',
    'chunk-8',
    'chunk-9',
  ]);
});

test('lost ACK after host commit reconciles via status check with execution count strictly 1, and same ID with different content is rejected', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a3-ackloss-'));

  const signal = createSignal();
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const executed: { appSessionId: string; text: string }[] = [];
  let proxyRef: Awaited<ReturnType<typeof createFaultProxy>> | null = null;
  let dropOnFirstSend = true;

  const backend = singleSessionBackend('ack-sess', {
    async sendMessage(appSessionId, text) {
      executed.push({ appSessionId, text });
      if (dropOnFirstSend) {
        dropOnFirstSend = false;
        proxyRef?.dropNextHostFrameAndClose();
      }
    },
  });

  const host = await createHostWithSession({
    dir,
    sessionId: 'ack-sess',
    backend,
    hostVault,
    signal,
  });
  t.after(() => host.close());

  const proxy = await createFaultProxy(host.getListenUrl()!);
  proxyRef = proxy;
  t.after(() => proxy.close());

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    reconnectBaseDelayMs: 40,
    reconnectMaxDelayMs: 120,
    changed: () => signal.notify(),
  });
  t.after(() => client.close());
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const pair = await pairClientToHost(host, client, signal, proxy.url);
  const fixedId = 'client-msg-fixed-001';
  const originalText = 'run deployment verification';
  const originalHash = await hashComputerMessageContent(originalText);

  const firstOutcome = await client.sendMessageSafe(
    pair.hostPin,
    'ack-sess',
    originalText,
    fixedId,
    originalHash,
  );
  assert.equal(firstOutcome.outcome, 'unconfirmed');
  assert.equal(firstOutcome.clientMessageId, fixedId);
  assert.equal(firstOutcome.contentHash, originalHash);
  assert.equal(executed.length, 1);

  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'connected');
  const receipt = await client.queryMessageStatus(pair.hostPin, 'ack-sess', fixedId, originalHash);
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.queueSeq, 1);
  assert.equal(receipt.conflict, undefined);
  assert.equal(executed.length, 1);

  const dupOutcome = await client.sendMessageSafe(
    pair.hostPin,
    'ack-sess',
    originalText,
    fixedId,
    originalHash,
  );
  assert.equal(dupOutcome.outcome, 'confirmed');
  assert.equal(dupOutcome.duplicate, true);
  assert.equal(executed.length, 1);

  const tamperedText = 'run rm -rf /tmp/different';
  const tamperedHash = await hashComputerMessageContent(tamperedText);
  const conflictOutcome = await client.sendMessageSafe(
    pair.hostPin,
    'ack-sess',
    tamperedText,
    fixedId,
    tamperedHash,
  );
  assert.equal(conflictOutcome.outcome, 'rejected');
  assert.equal(conflictOutcome.code, 'message_id_conflict');
  assert.equal(executed.length, 1);

  const conflictStatus = await client.queryMessageStatus(
    pair.hostPin,
    'ack-sess',
    fixedId,
    tamperedHash,
  );
  assert.equal(conflictStatus.conflict, true);

  const badHashOutcome = await client.sendMessageSafe(
    pair.hostPin,
    'ack-sess',
    'legit text',
    'client-msg-bad-hash',
    tamperedHash,
  );
  assert.equal(badHashOutcome.outcome, 'rejected');
  assert.equal(badHashOutcome.code, 'invalid_request');
  assert.equal(executed.length, 1);
});

test('sidecar restart changing generation and large history overflow (>500 events) both trigger snapshot resync with exact alignment', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a3-snapshot-'));

  const signal = createSignal();
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const eventListeners = new Set<(appSessionId: string, event: unknown) => void>();
  const resetListeners = new Set<(generation: string) => void>();
  const authoritativeHistory: { id: string; text: string }[] = [];

  const backend = singleSessionBackend('big-sess', {
    async loadHistory() {
      return {
        transcripts: authoritativeHistory.map((row) =>
          makeTranscriptEvent('big-sess', row.id, row.text),
        ),
      };
    },
    subscribeEvents(listener) {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    subscribeBackendReset(listener) {
      resetListeners.add(listener);
      return () => {
        resetListeners.delete(listener);
      };
    },
  });

  const emitRow = (id: string, text: string) => {
    authoritativeHistory.push({ id, text });
    const row = makeTranscriptEvent('big-sess', id, text);
    for (const listener of eventListeners) {
      listener('big-sess', { type: 'event.appended', event: row });
    }
  };

  const host = await createHostWithSession({
    dir,
    sessionId: 'big-sess',
    backend,
    hostVault,
    signal,
  });
  t.after(() => host.close());

  const proxy = await createFaultProxy(host.getListenUrl()!);
  t.after(() => proxy.close());

  const resyncEvents: { generation: string; seq: number; reason: ComputerReplayGapReason }[] = [];
  const liveEvents: ComputerSessionEvent[] = [];

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    reconnectBaseDelayMs: 40,
    reconnectMaxDelayMs: 120,
    changed: () => signal.notify(),
    onSessionEvent: (_hostPin, _appSessionId, entry) => {
      liveEvents.push(entry);
      signal.notify();
    },
    onSessionResync: (_hostPin, _appSessionId, resync) => {
      resyncEvents.push(resync);
      signal.notify();
    },
  });
  t.after(() => client.close());
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const pair = await pairClientToHost(host, client, signal, proxy.url);
  const sub1 = await client.subscribeSession(pair.hostPin, 'big-sess');
  for (let i = 1; i <= 5; i++) emitRow(`m-${String(i)}`, `msg-${String(i)}`);
  await signal.wait(() => liveEvents.length === 5);

  proxy.setRejectConnections(true);
  proxy.severAll();
  await signal.wait(() => client.snapshot().pairedHosts[0]?.status !== 'connected');

  for (let i = 6; i <= 605; i++) emitRow(`m-${String(i)}`, `msg-${String(i)}`);

  proxy.setRejectConnections(false);
  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'connected');

  const subOverflow = await client.subscribeSession(pair.hostPin, 'big-sess', {
    afterSeq: 5,
    generation: sub1.generation,
  });
  assert.equal(subOverflow.needsSnapshot, true);
  assert.equal(subOverflow.gapReason, 'buffer_overflow');
  assert.deepEqual(subOverflow.replayed, []);
  assert.equal(subOverflow.seq, 605);

  const snap1 = await client.loadHistory(pair.hostPin, 'big-sess', { limit: 1_600 });
  assert.equal(snap1.transcripts.length, 605);
  assert.equal((snap1.transcripts[0] as { text: string }).text, 'msg-1');
  assert.equal((snap1.transcripts[604] as { text: string }).text, 'msg-605');

  authoritativeHistory.push({ id: 'm-post-restart', text: 'post-sidecar-restart' });
  for (const listener of resetListeners) listener('sidecar-gen-2');
  await signal.wait(() => resyncEvents.length === 1);
  assert.equal(resyncEvents[0]?.reason, 'generation_changed');
  assert.notEqual(resyncEvents[0]?.generation, subOverflow.generation);

  const snap2 = await client.loadHistory(pair.hostPin, 'big-sess', { limit: 1_600 });
  assert.equal(snap2.transcripts.length, 606);
  assert.equal((snap2.transcripts[605] as { text: string }).text, 'post-sidecar-restart');

  const subStaleGen = await client.subscribeSession(pair.hostPin, 'big-sess', {
    afterSeq: 605,
    generation: sub1.generation,
  });
  assert.equal(subStaleGen.needsSnapshot, true);
  assert.equal(subStaleGen.gapReason, 'generation_changed');
  assert.deepEqual(subStaleGen.replayed, []);
});
