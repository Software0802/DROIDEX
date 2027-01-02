import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { SharedSessionSummary } from '../../../packages/remote/src/index.js';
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

function createFakeBackend(initial: SharedSessionSummary[]) {
  const sessions = new Map<string, SharedSessionSummary>(
    initial.map((item) => [item.appSessionId, item]),
  );
  const sentMessages: { appSessionId: string; text: string }[] = [];
  const listeners = new Set<(appSessionId: string, event: unknown) => void>();

  const backend: ComputerSessionBackend = {
    async listSessions() {
      return [...sessions.values()];
    },
    async hasKnownSession(appSessionId: string) {
      return sessions.has(appSessionId);
    },
    async loadHistory() {
      return { transcripts: [] };
    },
    async sendMessage(appSessionId, text) {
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
    sentMessages,
    emit(appSessionId: string, event: unknown) {
      for (const listener of listeners) listener(appSessionId, event);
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

test('remote continuation strips raw approval command args on wire, notifies unsubscribed revocations, handles Chinese paths, and cleanly switches hosts', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-comp-a2-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const now = 1_700_000_000_000;
  const hostVaultA = createMemoryVault();
  const hostVaultB = createMemoryVault();
  const clientVault = createMemoryVault();
  const signal = createSignal();

  const fakeA = createFakeBackend([
    {
      appSessionId: 'win-cn-1',
      title: '中文续聊任务',
      cwd: 'C:\\Users\\dev\\我的 项目\\测试 目录',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now,
    },
    {
      appSessionId: 'win-cn-2',
      title: '另一个共享会话',
      cwd: 'C:\\Users\\dev\\我的 项目\\测试 目录',
      provider: 'codex',
      phase: 'intake',
      createdAt: now,
      updatedAt: now + 1,
    },
  ]);
  const fakeB = createFakeBackend([
    {
      appSessionId: 'win-cn-1',
      title: '中文续聊任务',
      cwd: 'D:\\work\\我的 项目\\测试 目录',
      provider: 'claude',
      phase: 'intake',
      createdAt: now,
      updatedAt: now + 2,
    },
  ]);

  let hostA: Awaited<ReturnType<typeof createComputerRemoteHost>> | null = null;
  const policyA = createComputerSessionPolicy({
    filePath: path.join(dir, 'policy-a.json'),
    onSessionRevoked: (id) => hostA?.revokeSessionImmediately(id),
    onChanged: () => hostA?.notifySessionsChanged(),
  });
  hostA = await createComputerRemoteHost({
    load: hostVaultA.load,
    save: hostVaultA.save,
    policy: policyA,
    backend: fakeA.backend,
    changed: () => signal.notify(),
    now: () => now,
  });
  t.after(() => hostA.close());
  await hostA.configure({ hostName: 'Windows-A' });
  await hostA.setEnabled(true);
  await policyA.setSessionShared('win-cn-1', true);
  await policyA.setSessionShared('win-cn-2', true);

  let hostB: Awaited<ReturnType<typeof createComputerRemoteHost>> | null = null;
  const policyB = createComputerSessionPolicy({
    filePath: path.join(dir, 'policy-b.json'),
    onSessionRevoked: (id) => hostB?.revokeSessionImmediately(id),
  });
  hostB = await createComputerRemoteHost({
    load: hostVaultB.load,
    save: hostVaultB.save,
    policy: policyB,
    backend: fakeB.backend,
    changed: () => signal.notify(),
    now: () => now,
  });
  t.after(() => hostB.close());
  await hostB.configure({ hostName: 'Windows-B' });
  await hostB.setEnabled(true);
  await policyB.setSessionShared('win-cn-1', true);

  const receivedFrames: { hostPin: string; appSessionId: string; event: unknown }[] = [];
  const sessionsSnapshots = new Map<string, SharedSessionSummary[]>();
  const clearedHosts: { hostPin: string; reason: string }[] = [];
  const revokedList: { hostPin: string; appSessionId: string; reason: string }[] = [];

  const client = await createComputerRemoteClient({
    load: clientVault.load,
    save: clientVault.save,
    onSessionsChanged: (hostPin, _hostName, sessions) => {
      sessionsSnapshots.set(hostPin, sessions);
      signal.notify();
    },
    onHostCleared: (hostPin, reason) => {
      clearedHosts.push({ hostPin, reason });
      sessionsSnapshots.delete(hostPin);
      signal.notify();
    },
    onSessionEvent: (hostPin, appSessionId, entry) => {
      receivedFrames.push({ hostPin, appSessionId, event: entry.event });
      signal.notify();
    },
    onSessionRevoked: (hostPin, appSessionId, reason) => {
      revokedList.push({ hostPin, appSessionId, reason });
      signal.notify();
    },
    now: () => now,
  });
  t.after(() => client.close());

  // Pair with host A and host B.
  const invA = await hostA.createInvite();
  const pairA = await client.pairWithInvite(invA.invite, 'Mac');
  await signal.wait(() => hostA.snapshot().pending.length === 1);
  await hostA.decidePairing(hostA.snapshot().pending[0]!.id, true);
  await pairA.approved;
  await signal.wait(() => (sessionsSnapshots.get(pairA.hostPin)?.length ?? 0) === 2);

  const invB = await hostB.createInvite();
  const pairB = await client.pairWithInvite(invB.invite, 'Mac');
  await signal.wait(() => hostB.snapshot().pending.length === 1);
  await hostB.decidePairing(hostB.snapshot().pending[0]!.id, true);
  await pairB.approved;
  await signal.wait(() => (sessionsSnapshots.get(pairB.hostPin)?.length ?? 0) === 1);

  // Send Chinese text to host A -> executed exactly once on host A, zero on host B.
  await client.sendMessage(pairA.hostPin, 'win-cn-1', '请检查中文路径下的测试', 'msg-cn-1');
  assert.deepEqual(fakeA.sentMessages, [
    { appSessionId: 'win-cn-1', text: '请检查中文路径下的测试' },
  ]);
  assert.deepEqual(fakeB.sentMessages, []);

  // Subscribe to win-cn-1 and emit an approval with sensitive raw command arguments.
  await client.subscribeSession(pairA.hostPin, 'win-cn-1');
  const secretArg = 'TOP_SECRET_API_TOKEN_987654';
  fakeA.emit('win-cn-1', {
    type: 'approval.requested',
    request: {
      appSessionId: 'win-cn-1',
      requestId: 'req-secret-1',
      kind: 'exec',
      title: 'Run shell command',
      detail: `deploy --token=${secretArg} --env=prod`,
      diff: `+++ ${secretArg}`,
      canAlwaysAllow: false,
      raw: { argv: ['deploy', `--token=${secretArg}`] },
    },
  });
  // Transient tool_call emitted while approval is pending must also strip toolArgs.
  fakeA.emit('win-cn-1', {
    type: 'event.appended',
    event: {
      id: 'tc-transient-1',
      appSessionId: 'win-cn-1',
      sourceSessionId: 'win-cn-1',
      role: 'primary',
      ts: now + 10,
      kind: 'tool_call',
      toolName: 'exec',
      toolArgs: { command: `deploy --token=${secretArg}` },
      transient: true,
    },
  });

  await signal.wait(() => receivedFrames.length >= 2);
  const serializedFrames = JSON.stringify(receivedFrames);
  assert.equal(serializedFrames.includes(secretArg), false);
  assert.equal(serializedFrames.includes('--token='), false);
  assert.deepEqual(receivedFrames[0]?.event, { type: 'host.approval', pendingCount: 1 });
  const toolFrame = receivedFrames[1]?.event as {
    type: string;
    event: Record<string, unknown>;
  };
  assert.equal(toolFrame.type, 'event.appended');
  assert.equal('toolArgs' in toolFrame.event, false);

  const listedDuringApproval = await client.listSessions(pairA.hostPin);
  assert.equal(
    listedDuringApproval.find((s) => s.appSessionId === 'win-cn-1')?.awaitingHostApproval,
    true,
  );
  assert.equal(JSON.stringify(listedDuringApproval).includes(secretArg), false);

  // Settle approval on Windows -> pendingCount drops to 0.
  fakeA.emit('win-cn-1', {
    type: 'interaction.cancelled',
    appSessionId: 'win-cn-1',
    requestId: 'req-secret-1',
  });
  await signal.wait(() => receivedFrames.length >= 3);
  assert.deepEqual(receivedFrames[2]?.event, { type: 'host.approval', pendingCount: 0 });

  // Unshare win-cn-2 even though client is NOT subscribed to win-cn-2 -> still notified immediately.
  await policyA.setSessionShared('win-cn-2', false);
  await signal.wait(() =>
    revokedList.some((item) => item.hostPin === pairA.hostPin && item.appSessionId === 'win-cn-2'),
  );

  // Disconnect host A (switch hosts) -> host A cleared cleanly, host B remains connected & isolated.
  client.disconnectHost(pairA.hostPin);
  await signal.wait(() =>
    clearedHosts.some((item) => item.hostPin === pairA.hostPin && item.reason === 'disconnected'),
  );
  assert.equal(sessionsSnapshots.has(pairA.hostPin), false);
  assert.equal(sessionsSnapshots.get(pairB.hostPin)?.[0]?.appSessionId, 'win-cn-1');

  // Reconnect host A, then turn OFF master switch on host A -> immediate revocation notice & clear.
  await client.connectHost(pairA.hostPin);
  await signal.wait(() => (sessionsSnapshots.get(pairA.hostPin)?.length ?? 0) === 1);
  await hostA.setEnabled(false);
  await signal.wait(() =>
    clearedHosts.some((item) => item.hostPin === pairA.hostPin && item.reason === 'revoked'),
  );
  assert.equal(sessionsSnapshots.has(pairA.hostPin), false);
  assert.equal(sessionsSnapshots.get(pairB.hostPin)?.length, 1);
});
