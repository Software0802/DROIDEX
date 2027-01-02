import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  COMPUTER_REMOTE_HANDLE,
  COMPUTER_REMOTE_PATH,
  COMPUTER_REMOTE_TERMINAL_RISK_COPY,
  COMPUTER_REMOTE_TERMINAL_RISK_NOTICE,
  acceptHostHello,
  fingerprint,
  signIdentity,
  type ComputerRemoteTerminalExitEnvelope,
  type ComputerRemoteTerminalOutputEnvelope,
  type ComputerRemoteTerminalRevokedEnvelope,
} from '../../../packages/remote/src/index.js';
import { createComputerRemoteClient } from './computerClient.js';
import { createComputerRemoteHost, type ComputerSessionBackend } from './computerHost.js';
import { createComputerSessionPolicy } from './computerSessionPolicy.js';
import type {
  ComputerTerminalBackend,
  ComputerTerminalPtyEvent,
  ComputerTerminalPtySummary,
} from './computerTerminalHost.js';

function createMemoryVault() {
  let stored: string | null = null;
  return {
    load: async () => stored,
    save: async (value: string) => {
      stored = value;
    },
  };
}

function createNoopSessionBackend(): ComputerSessionBackend {
  return {
    listSessions: async () => [],
    hasKnownSession: async () => false,
    loadHistory: async () => ({ transcripts: [] }),
    sendMessage: async () => undefined,
  };
}

function createSignal() {
  const listeners = new Set<() => void>();
  return {
    notify() {
      for (const listener of [...listeners]) listener();
    },
    wait(check: () => boolean, timeoutMs = 5_000): Promise<void> {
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

interface FakePtyInstance {
  summary: ComputerTerminalPtySummary;
  writes: string[];
  resizes: [number, number][];
  killed: boolean;
  sequence: number;
  byteOffset: number;
  subscribers: Set<(event: ComputerTerminalPtyEvent) => void>;
  emitData(data: string): void;
  emitExit(exitCode: number | null, signal?: number | null): void;
}

function createControllableTerminalBackend() {
  let nextId = 0;
  const instances = new Map<string, FakePtyInstance>();

  const backend: ComputerTerminalBackend = {
    async create(options) {
      const id = `pty-${String(++nextId)}`;
      const summary: ComputerTerminalPtySummary = {
        id,
        cwd: options.cwd ?? '/workspace',
        shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/zsh',
        cols: options.cols ?? 80,
        rows: options.rows ?? 24,
        exited: false,
        exitCode: null,
        signal: null,
      };
      const instance: FakePtyInstance = {
        summary,
        writes: [],
        resizes: [],
        killed: false,
        sequence: 0,
        byteOffset: 0,
        subscribers: new Set(),
        emitData(data: string) {
          if (summary.exited || instance.killed) return;
          instance.sequence += 1;
          instance.byteOffset += Buffer.byteLength(data, 'utf8');
          const event: ComputerTerminalPtyEvent = {
            kind: 'data',
            data,
            sequence: instance.sequence,
            byteOffset: instance.byteOffset,
          };
          for (const cb of instance.subscribers) cb(event);
        },
        emitExit(exitCode: number | null, signal: number | null = null) {
          if (summary.exited) return;
          summary.exited = true;
          summary.exitCode = exitCode;
          summary.signal = signal;
          instance.sequence += 1;
          const event: ComputerTerminalPtyEvent = {
            kind: 'exit',
            exitCode,
            signal,
            sequence: instance.sequence,
          };
          for (const cb of instance.subscribers) cb(event);
        },
      };
      instances.set(id, instance);
      return { ...summary };
    },
    write(id, data) {
      const instance = instances.get(id);
      if (!instance || instance.killed || instance.summary.exited) {
        throw new Error(`Terminal ${id} is not writable`);
      }
      instance.writes.push(data);
      if (data === '\x03') {
        instance.emitData('^C\r\nINTERRUPTED_BY_CTRL_C\r\n');
      } else if (data.includes('check-size')) {
        instance.emitData(
          `SIZE=${String(instance.summary.cols)}x${String(instance.summary.rows)}\r\n`,
        );
      } else {
        instance.emitData(`ECHO:${data}`);
      }
    },
    resize(id, cols, rows) {
      const instance = instances.get(id);
      if (!instance || instance.killed) throw new Error(`Terminal ${id} not found`);
      instance.summary.cols = cols;
      instance.summary.rows = rows;
      instance.resizes.push([cols, rows]);
    },
    subscribe(id, callback) {
      const instance = instances.get(id);
      if (!instance) throw new Error(`Terminal ${id} not found`);
      instance.subscribers.add(callback);
      callback({
        kind: 'replay',
        data: '',
        sequence: instance.sequence,
        byteOffset: instance.byteOffset,
      });
      return () => {
        instance.subscribers.delete(callback);
      };
    },
    kill(id) {
      const instance = instances.get(id);
      if (!instance) return;
      instance.killed = true;
      instance.subscribers.clear();
    },
    summary(id) {
      const instance = instances.get(id);
      return instance ? { ...instance.summary } : null;
    },
    closeAll() {
      for (const instance of instances.values()) {
        instance.killed = true;
        instance.subscribers.clear();
      }
      instances.clear();
    },
  };

  return { backend, instances };
}

async function pairHostAndClient(
  host: Awaited<ReturnType<typeof createComputerRemoteHost>>,
  client: Awaited<ReturnType<typeof createComputerRemoteClient>>,
  signal: ReturnType<typeof createSignal>,
): Promise<{ hostPin: string; deviceId: string }> {
  const { invite } = await host.createInvite();
  const pairing = await client.pairWithInvite(invite, 'Mac Pair Fixture');
  await signal.wait(() => host.snapshot().pending.length === 1);
  const pending = host.snapshot().pending[0];
  assert.ok(pending);
  assert.equal(pending.verificationCode, pairing.verificationCode);
  await host.decidePairing(pending.id, true);
  await pairing.approved;
  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'connected');
  const device = host.snapshot().devices[0];
  assert.ok(device);
  return { hostPin: pairing.hostPin, deviceId: device.id };
}

test('remote terminal defaults off, requires explicit local host confirmation with risk notice, persists across restart, and blocks remote self-enable', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a6-term-auth-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const policyFile = path.join(dir, 'policy.json');
  const terminalPolicyFile = path.join(dir, 'remote-terminal-policy.json');
  const signal = createSignal();
  const fakePty = createControllableTerminalBackend();

  assert.match(COMPUTER_REMOTE_TERMINAL_RISK_COPY, /Windows/i);
  assert.match(COMPUTER_REMOTE_TERMINAL_RISK_COPY, /anything this Windows account can do/i);
  assert.match(COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.messageZh, /Windows 账户能做的一切/);

  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: createComputerSessionPolicy({ filePath: policyFile }),
    backend: createNoopSessionBackend(),
    terminalBackend: fakePty.backend,
    terminalPolicyPath: terminalPolicyFile,
    changed: () => signal.notify(),
  });
  t.after(() => host.close());
  await host.setEnabled(true);

  assert.equal(host.getRemoteTerminalState().enabled, false);
  assert.equal(
    host.getRemoteTerminalState().riskNotice.code,
    COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code,
  );

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    changed: () => signal.notify(),
  });
  t.after(() => client.close());

  const { hostPin } = await pairHostAndClient(host, client, signal);

  // Default OFF: remote cannot list live terminals or open/write one.
  const listedWhileOff = await client.listRemoteTerminals(hostPin);
  assert.equal(listedWhileOff.enabled, false);
  assert.deepEqual(listedWhileOff.terminals, []);
  await assert.rejects(() => client.openRemoteTerminal(hostPin), /turned off/i);
  await assert.rejects(
    () => client.sendRemoteTerminalInput(hostPin, 'pty-1', 'whoami\r'),
    /turned off/i,
  );

  // Missing confirmation or wrong risk code MUST fail on host.
  await assert.rejects(() => host.setRemoteTerminalEnabled({ enabled: true }), /confirmation/i);
  await assert.rejects(
    () =>
      host.setRemoteTerminalEnabled({
        enabled: true,
        confirmed: true,
        acknowledgedRiskCode: 'wrong_code',
      }),
    /confirmation/i,
  );
  assert.equal(host.getRemoteTerminalState().enabled, false);

  // A remote peer sending a forged terminal.setEnabled command over the encrypted channel is rejected.
  const listenUrl = host.getListenUrl();
  assert.ok(listenUrl);
  const attackerKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const attackerPub = await crypto.subtle.exportKey('jwk', attackerKeyPair.publicKey);
  const attackerId = await fingerprint(attackerPub);
  assert.ok(attackerId);
  const ws = new WebSocket(`${listenUrl.replace(/^http:/, 'ws:')}${COMPUTER_REMOTE_PATH}`);
  const closedByHost = new Promise<void>((resolve) => {
    ws.once('close', () => resolve());
  });
  ws.once('message', (raw) => {
    void (async () => {
      const hello: unknown = JSON.parse(String(raw));
      const { clientHello, channel } = await acceptHostHello(
        COMPUTER_REMOTE_HANDLE,
        hostPin,
        hello,
      );
      ws.send(JSON.stringify(clientHello));
      const sig = await signIdentity(attackerKeyPair.privateKey, channel.challenge);
      const forged = await channel.encrypt({
        type: 'chunk',
        seq: 1,
        end: true,
        zip: false,
        data: JSON.stringify([
          { type: 'terminal.setEnabled', enabled: true, confirmed: true, signature: sig },
        ]),
      });
      ws.send(JSON.stringify(forged));
    })();
  });
  await closedByHost;
  assert.equal(host.getRemoteTerminalState().enabled, false);

  // Explicit local confirmation on host enables Remote Terminal and persists across restart.
  const enabledState = await host.setRemoteTerminalEnabled({
    enabled: true,
    confirmed: true,
    acknowledgedRiskCode: COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code,
  });
  assert.equal(enabledState.enabled, true);
  assert.ok(typeof enabledState.enabledAt === 'number');

  await client.close();
  await host.close();

  const restartedHost = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: createComputerSessionPolicy({ filePath: policyFile }),
    backend: createNoopSessionBackend(),
    terminalBackend: fakePty.backend,
    terminalPolicyPath: terminalPolicyFile,
  });
  t.after(() => restartedHost.close());
  assert.equal(restartedHost.getRemoteTerminalState().enabled, true);
  await restartedHost.close();

  // Tampered policy file with invalid risk code fails closed to OFF on restart.
  await fs.writeFile(
    terminalPolicyFile,
    JSON.stringify({ version: 1, enabled: true, enabledAt: 1, acknowledgedRiskCode: 'tampered' }),
    'utf8',
  );
  const tamperedHost = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: createComputerSessionPolicy({ filePath: policyFile }),
    backend: createNoopSessionBackend(),
    terminalBackend: fakePty.backend,
    terminalPolicyPath: terminalPolicyFile,
  });
  t.after(() => tamperedHost.close());
  assert.equal(tamperedHost.getRemoteTerminalState().enabled, false);
});

test('remote terminal supports Ctrl+C, resize, strict monotonic seq ordering, disconnect replay, zero queued input on disconnect, and immediate disable/revoke cutoff', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a6-term-flow-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const policyFile = path.join(dir, 'policy.json');
  const terminalPolicyFile = path.join(dir, 'remote-terminal-policy.json');
  const signal = createSignal();
  const fakePty = createControllableTerminalBackend();

  const host = await createComputerRemoteHost({
    load: hostVault.load,
    save: hostVault.save,
    policy: createComputerSessionPolicy({ filePath: policyFile }),
    backend: createNoopSessionBackend(),
    terminalBackend: fakePty.backend,
    terminalPolicyPath: terminalPolicyFile,
    changed: () => signal.notify(),
  });
  t.after(() => host.close());
  await host.setEnabled(true);
  await host.setRemoteTerminalEnabled({
    enabled: true,
    confirmed: true,
    acknowledgedRiskCode: COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code,
  });

  const outputs: ComputerRemoteTerminalOutputEnvelope[] = [];
  const exits: ComputerRemoteTerminalExitEnvelope[] = [];
  const revocations: ComputerRemoteTerminalRevokedEnvelope[] = [];

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    changed: () => signal.notify(),
    onTerminalOutput: (env) => {
      outputs.push(env);
      signal.notify();
    },
    onTerminalExit: (env) => {
      exits.push(env);
      signal.notify();
    },
    onTerminalRevoked: (env) => {
      revocations.push(env);
      signal.notify();
    },
  });
  t.after(() => client.close());

  const { hostPin, deviceId } = await pairHostAndClient(host, client, signal);

  const opened = await client.openRemoteTerminal(hostPin, {
    cwd: '/workspace/demo',
    cols: 90,
    rows: 25,
  });
  const terminalId = opened.terminal.terminalId;
  const ptyInstance = fakePty.instances.get(terminalId);
  assert.ok(ptyInstance);

  // 1. Ctrl+C (\x03) interrupts cleanly and keeps terminal open.
  await client.sendRemoteTerminalInput(hostPin, terminalId, '\x03');
  await signal.wait(() => outputs.some((item) => item.data.includes('INTERRUPTED_BY_CTRL_C')));
  assert.equal(ptyInstance.writes[0], '\x03');

  // 2. Resize updates cols/rows on PTY and subsequent command observes new dimensions.
  const resized = await client.resizeRemoteTerminal(hostPin, terminalId, 132, 42);
  assert.deepEqual(resized, { cols: 132, rows: 42 });
  assert.deepEqual(ptyInstance.resizes, [[132, 42]]);
  await client.sendRemoteTerminalInput(hostPin, terminalId, 'check-size\r');
  await signal.wait(() => outputs.some((item) => item.data.includes('SIZE=132x42')));

  // 3. High-frequency output stays strictly ordered with monotonic seq (no reordering, no drops).
  const beforeBurstCount = outputs.length;
  for (let i = 0; i < 200; i += 1) {
    ptyInstance.emitData(`BURST-${String(i).padStart(3, '0')}\n`);
  }
  await signal.wait(() => outputs.length >= beforeBurstCount + 200);
  const burstOutputs = outputs.slice(beforeBurstCount, beforeBurstCount + 200);
  for (let i = 0; i < burstOutputs.length; i += 1) {
    assert.equal(burstOutputs[i].data, `BURST-${String(i).padStart(3, '0')}\n`);
    if (i > 0) {
      assert.equal(burstOutputs[i].seq, burstOutputs[i - 1].seq + 1);
    }
  }
  const lastSeqBeforeDisconnect = burstOutputs[burstOutputs.length - 1].seq;

  // 4. Disconnect: input sent while disconnected MUST reject immediately and NEVER replay after reconnect!
  client.disconnectHost(hostPin);
  await signal.wait(() => !client.isHostConnected(hostPin));

  const writesCountBeforeDisconnect = ptyInstance.writes.length;
  await assert.rejects(
    () => client.sendRemoteTerminalInput(hostPin, terminalId, 'rm -rf MUST_NEVER_RUN\r'),
    /disconnected/i,
  );
  await assert.rejects(
    () => client.sendRemoteTerminalInput(hostPin, terminalId, 'echo SECOND_DROPPED_INPUT\r'),
    /disconnected/i,
  );

  // While disconnected, host PTY keeps emitting output into the ring buffer.
  for (let i = 1; i <= 5; i += 1) {
    ptyInstance.emitData(`MISSED-WHILE-OFFLINE-${String(i)}\n`);
  }

  // Reconnect and subscribe from lastSeqBeforeDisconnect -> replay missed output in exact seq order.
  await client.connectHost(hostPin);
  await signal.wait(() => client.isHostConnected(hostPin));
  const resubscribed = await client.subscribeRemoteTerminal(
    hostPin,
    terminalId,
    lastSeqBeforeDisconnect,
  );
  assert.equal(resubscribed.replayed.length, 5);
  for (let i = 0; i < 5; i += 1) {
    assert.equal(resubscribed.replayed[i].seq, lastSeqBeforeDisconnect + i + 1);
    assert.equal(resubscribed.replayed[i].data, `MISSED-WHILE-OFFLINE-${String(i + 1)}\n`);
  }
  // Confirm ZERO disconnected inputs were replayed onto the host PTY after reconnect!
  assert.equal(ptyInstance.writes.length, writesCountBeforeDisconnect);
  assert.ok(!ptyInstance.writes.some((entry) => entry.includes('MUST_NEVER_RUN')));
  assert.ok(!ptyInstance.writes.some((entry) => entry.includes('SECOND_DROPPED_INPUT')));

  // 5. Disabling Remote Terminal switch immediately stops output, kills remote PTY, and rejects future commands.
  await host.setRemoteTerminalEnabled({ enabled: false });
  await signal.wait(() => revocations.some((item) => item.reason === 'terminal_disabled'));
  assert.equal(ptyInstance.killed, true);
  assert.equal(host.getRemoteTerminalState().activeTerminals.length, 0);

  const outputCountAfterDisable = outputs.length;
  ptyInstance.emitData('SHOULD_NOT_DELIVER');
  await assert.rejects(
    () => client.sendRemoteTerminalInput(hostPin, terminalId, 'nope\r'),
    /turned off/i,
  );
  await assert.rejects(() => client.openRemoteTerminal(hostPin), /turned off/i);
  assert.equal(outputs.length, outputCountAfterDisable);

  // 6. Re-enable, open a new terminal, then revoke device -> immediate disconnect + PTY killed.
  await host.setRemoteTerminalEnabled({
    enabled: true,
    confirmed: true,
    acknowledgedRiskCode: COMPUTER_REMOTE_TERMINAL_RISK_NOTICE.code,
  });
  const second = await client.openRemoteTerminal(hostPin, { cwd: '/workspace/demo' });
  const secondPty = fakePty.instances.get(second.terminal.terminalId);
  assert.ok(secondPty);
  assert.equal(secondPty.killed, false);

  await host.revokeDevice(deviceId);
  await signal.wait(() => client.snapshot().pairedHosts[0]?.status === 'revoked');
  assert.equal(secondPty.killed, true);
  assert.equal(host.getRemoteTerminalState().activeTerminals.length, 0);
  await assert.rejects(
    () => client.sendRemoteTerminalInput(hostPin, second.terminal.terminalId, 'after-revoke\r'),
    /disconnected/i,
  );
  assert.equal(exits.length, 0);
});
