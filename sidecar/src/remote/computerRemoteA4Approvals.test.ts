import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {
  RemoteApprovalEvent,
  RemoteQuestionAnswer,
  RemoteQuestionEvent,
  SharedSessionSummary,
} from '../../../packages/remote/src/index.js';
import { classifyRemoteApproval } from './computerApprovalHost.js';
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

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

function createApprovalFakeBackend(initial: SharedSessionSummary[]) {
  const sessions = new Map<string, SharedSessionSummary>(
    initial.map((item) => [item.appSessionId, item]),
  );
  const listeners = new Set<(appSessionId: string, event: unknown) => void>();
  const approvalCalls: { appSessionId: string; requestId: string; outcome: string }[] = [];
  const questionCalls: {
    appSessionId: string;
    requestId: string;
    cancelled: boolean;
    answers: RemoteQuestionAnswer[];
  }[] = [];
  const stoppedSessions: string[] = [];
  let nextApprovalGate: {
    started: ReturnType<typeof createDeferred>;
    release: ReturnType<typeof createDeferred>;
  } | null = null;
  let nextQuestionGate: {
    started: ReturnType<typeof createDeferred>;
    release: ReturnType<typeof createDeferred>;
  } | null = null;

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
    async sendMessage() {},
    async stopSession(appSessionId) {
      stoppedSessions.push(appSessionId);
    },
    async respondToApproval(appSessionId, requestId, outcome) {
      const gate = nextApprovalGate;
      if (gate) {
        nextApprovalGate = null;
        gate.started.resolve();
        await gate.release.promise;
      }
      approvalCalls.push({ appSessionId, requestId, outcome });
      return 'applied';
    },
    async respondToQuestion(appSessionId, requestId, cancelled, answers) {
      const gate = nextQuestionGate;
      if (gate) {
        nextQuestionGate = null;
        gate.started.resolve();
        await gate.release.promise;
      }
      questionCalls.push({ appSessionId, requestId, cancelled, answers });
      return 'applied';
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
    approvalCalls,
    questionCalls,
    stoppedSessions,
    emit(appSessionId: string, event: unknown) {
      for (const listener of listeners) listener(appSessionId, event);
    },
    holdNextApproval() {
      const gate = { started: createDeferred(), release: createDeferred() };
      nextApprovalGate = gate;
      return gate;
    },
    holdNextQuestion() {
      const gate = { started: createDeferred(), release: createDeferred() };
      nextQuestionGate = gate;
      return gate;
    },
  };
}

async function pairHostAndClient(
  host: Awaited<ReturnType<typeof createComputerRemoteHost>>,
  client: Awaited<ReturnType<typeof createComputerRemoteClient>>,
  signal: ReturnType<typeof createSignal>,
  deviceName = 'Mac Client',
): Promise<{ hostPin: string; deviceId: string }> {
  const created = await host.createInvite();
  const pairing = await client.pairWithInvite(created.invite, deviceName);
  await signal.wait(() => host.snapshot().pending.length > 0);
  const pendingItem = host.snapshot().pending.find((item) => item.deviceName === deviceName);
  assert.ok(pendingItem);
  await host.decidePairing(pendingItem.id, true);
  await pairing.approved;
  return { hostPin: pairing.hostPin, deviceId: pendingItem.deviceId };
}

test('a second authenticated connection replaces the old connection for the same device', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-reconnect-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const signal = createSignal();
  const fake = createApprovalFakeBackend([]);
  const policy = createComputerSessionPolicy({ filePath: path.join(root, 'policy.json') });
  const connections: string[] = [];
  const vault = createMemoryVault();
  const hostVault = createMemoryVault();
  const host = await createComputerRemoteHost({ load: hostVault.load, save: hostVault.save, policy, backend: fake.backend, defaultListenPort: 4167, changed: () => signal.notify(), connectRemoteDevice: async (_device, connection) => { connections.push(connection); } });
  t.after(() => host.close());
  await host.setEnabled(true);
  const first = await createComputerRemoteClient({ load: vault.load, save: vault.save, reconnectBaseDelayMs: 60_000, changed: () => signal.notify() });
  t.after(() => first.close());
  const { hostPin, deviceId } = await pairHostAndClient(host, first, signal, 'Synthetic Mac');
  const oldConnection = host.getDeviceConnectionId(deviceId);
  assert.ok(oldConnection);
  const second = await createComputerRemoteClient({ load: vault.load, save: vault.save, reconnectBaseDelayMs: 60_000, changed: () => signal.notify() });
  t.after(() => second.close());
  await second.connectHost(hostPin);
  assert.notEqual(host.getDeviceConnectionId(deviceId), oldConnection);
  assert.equal(connections.length, 2);
  await assert.rejects(first.listSessions(hostPin));
  assert.deepEqual(await second.listSessions(hostPin), []);
});

test('approval & question concurrency race, expiry/replacement/forgery rejection, host-only hard blocks, high-risk gate preservation, and stop', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a4-approval-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  let now = 1_700_000_000_000;
  const signal = createSignal();
  const fake = createApprovalFakeBackend([
    {
      appSessionId: 'sess-apr-1',
      title: 'Approval Chat',
      cwd: root,
      provider: 'codex',
      phase: 'running',
      streaming: true,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  const policy = createComputerSessionPolicy({ filePath: path.join(root, 'policy.json') });
  const host = await createComputerRemoteHost({
    load: createMemoryVault().load,
    save: createMemoryVault().save,
    policy,
    backend: fake.backend,
    interactionTtlMs: 60_000,
    defaultListenPort: 4165,
    changed: () => signal.notify(),
    now: () => now,
  });
  t.after(() => host.close());
  await host.configure({ hostName: 'Windows-Host-Main' });
  await host.setEnabled(true);
  await policy.setSessionShared('sess-apr-1', true);

  const receivedEvents: unknown[] = [];
  const client = await createComputerRemoteClient({
    load: createMemoryVault().load,
    save: createMemoryVault().save,
    onSessionEvent: (_hostPin, _appSessionId, entry) => {
      receivedEvents.push(entry.event);
      signal.notify();
    },
    now: () => now,
  });
  t.after(() => client.close());

  const { hostPin } = await pairHostAndClient(host, client, signal, 'MacBook-A4');
  const sub = await client.subscribeSession(hostPin, 'sess-apr-1');
  assert.ok(sub.hostGeneration);
  const hostGeneration = sub.hostGeneration;

  // 1. Ordinary approval: allow_once & deny work; always_allow & persistRule rejected!
  fake.emit('sess-apr-1', {
    type: 'approval.requested',
    request: {
      appSessionId: 'sess-apr-1',
      requestId: 'apr-ord-1',
      kind: 'edit',
      title: 'Edit src/app.ts',
      detail: 'src/app.ts',
      canAlwaysAllow: true,
      raw: { filePath: 'src/app.ts', internalSecret: 'NEVER_FORWARD_RAW' },
    },
  });
  await signal.wait(() =>
    receivedEvents.some(
      (e) =>
        typeof e === 'object' &&
        e !== null &&
        (e as RemoteApprovalEvent).type === 'remote.approval.requested' &&
        (e as RemoteApprovalEvent).requestId === 'apr-ord-1',
    ),
  );
  const forwardedOrd = receivedEvents.find(
    (e) =>
      typeof e === 'object' && e !== null && (e as RemoteApprovalEvent).requestId === 'apr-ord-1',
  ) as RemoteApprovalEvent;
  assert.equal(forwardedOrd.canAlwaysAllow, false);
  assert.equal(JSON.stringify(forwardedOrd).includes('NEVER_FORWARD_RAW'), false);

  for (const forbidden of [
    { decision: 'always_allow' },
    { decision: 'proceed_always' },
    { decision: 'proceed_auto_run_high' },
    { decision: 'allow_once', persistRule: true },
  ]) {
    await assert.rejects(
      () =>
        client.respondApproval(hostPin, {
          appSessionId: 'sess-apr-1',
          interactionRequestId: 'apr-ord-1',
          hostGeneration,
          ...forbidden,
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'host_only_action',
    );
  }
  assert.equal(fake.approvalCalls.length, 0);

  const allowRes = await client.respondApproval(hostPin, {
    appSessionId: 'sess-apr-1',
    interactionRequestId: 'apr-ord-1',
    hostGeneration,
    decision: 'allow_once',
  });
  assert.equal(allowRes.applied, true);
  assert.equal(allowRes.alreadySettled, false);
  assert.equal(allowRes.settlement.settledBy, 'remote');
  assert.equal(allowRes.settlement.decision, 'allow_once');
  assert.deepEqual(fake.approvalCalls, [
    { appSessionId: 'sess-apr-1', requestId: 'apr-ord-1', outcome: 'proceed_once' },
  ]);

  fake.emit('sess-apr-1', {
    type: 'approval.requested',
    request: {
      appSessionId: 'sess-apr-1',
      requestId: 'apr-ord-2',
      kind: 'exec',
      title: 'Run tests',
      detail: 'npm test',
      canAlwaysAllow: false,
      raw: { command: 'npm test' },
    },
  });
  const denyRes = await client.respondApproval(hostPin, {
    appSessionId: 'sess-apr-1',
    interactionRequestId: 'apr-ord-2',
    hostGeneration,
    decision: 'deny',
  });
  assert.equal(denyRes.applied, true);
  assert.equal(denyRes.settlement.decision, 'deny');
  assert.equal(fake.approvalCalls.at(-1)?.outcome, 'refuse');

  // 2. Concurrent race: Windows local vs Mac remote simultaneous Promise.all!
  const beforeRaceCalls = fake.approvalCalls.length;
  fake.emit('sess-apr-1', {
    type: 'approval.requested',
    request: {
      appSessionId: 'sess-apr-1',
      requestId: 'apr-race-1',
      kind: 'edit',
      title: 'Edit README.md',
      detail: 'README.md',
      canAlwaysAllow: false,
      raw: { filePath: 'README.md' },
    },
  });
  const raceGate = fake.holdNextApproval();
  const racePromise = Promise.all([
    host.resolveApprovalLocal({
      appSessionId: 'sess-apr-1',
      interactionRequestId: 'apr-race-1',
      decision: 'allow_once',
    }),
    client.respondApproval(hostPin, {
      appSessionId: 'sess-apr-1',
      interactionRequestId: 'apr-race-1',
      hostGeneration,
      decision: 'deny',
    }),
  ]);
  await raceGate.started.promise;
  raceGate.release.resolve();
  const [winRace, macRace] = await racePromise;

  assert.equal(fake.approvalCalls.length - beforeRaceCalls, 1);
  assert.equal([winRace.applied, macRace.applied].filter(Boolean).length, 1);
  assert.equal([winRace.alreadySettled, macRace.alreadySettled].filter(Boolean).length, 1);
  assert.deepEqual(winRace.settlement, macRace.settlement);

  // Dual-Mac remote race -> still strictly 1 backend execution!
  const client2 = await createComputerRemoteClient({
    load: createMemoryVault().load,
    save: createMemoryVault().save,
    now: () => now,
  });
  t.after(() => client2.close());
  const { hostPin: hostPin2 } = await pairHostAndClient(host, client2, signal, 'MacMini-A4');
  const beforeDualRemote = fake.approvalCalls.length;
  fake.emit('sess-apr-1', {
    type: 'approval.requested',
    request: {
      appSessionId: 'sess-apr-1',
      requestId: 'apr-race-2',
      kind: 'create',
      title: 'Create src/util.ts',
      detail: 'src/util.ts',
      canAlwaysAllow: false,
      raw: { filePath: 'src/util.ts' },
    },
  });
  const dualGate = fake.holdNextApproval();
  const dualPromise = Promise.all([
    client.respondApproval(hostPin, {
      appSessionId: 'sess-apr-1',
      interactionRequestId: 'apr-race-2',
      hostGeneration,
      decision: 'allow_once',
    }),
    client2.respondApproval(hostPin2, {
      appSessionId: 'sess-apr-1',
      interactionRequestId: 'apr-race-2',
      hostGeneration,
      decision: 'deny',
    }),
  ]);
  await dualGate.started.promise;
  dualGate.release.resolve();
  const [mac1Race, mac2Race] = await dualPromise;
  assert.equal(fake.approvalCalls.length - beforeDualRemote, 1);
  assert.equal([mac1Race.applied, mac2Race.applied].filter(Boolean).length, 1);
  assert.deepEqual(mac1Race.settlement, mac2Race.settlement);

  // 3. Forged, stale generation, replaced, and expired requestIds ALL rejected!
  await assert.rejects(
    () =>
      client.respondApproval(hostPin, {
        appSessionId: 'sess-apr-1',
        interactionRequestId: 'forged-req-999',
        hostGeneration,
        decision: 'allow_once',
      }),
    (err: unknown) =>
      err instanceof Error && (err as { code?: string }).code === 'interaction_not_found',
  );
  await assert.rejects(
    () =>
      client.respondApproval(hostPin, {
        appSessionId: 'sess-apr-1',
        interactionRequestId: 'apr-ord-1',
        hostGeneration: 'wrong-generation-xyz',
        decision: 'allow_once',
      }),
    (err: unknown) =>
      err instanceof Error && (err as { code?: string }).code === 'interaction_replaced',
  );

  fake.emit('sess-apr-1', {
    type: 'approval.requested',
    request: {
      appSessionId: 'sess-apr-1',
      requestId: 'apr-replaced-1',
      kind: 'edit',
      title: 'Edit foo.ts',
      detail: 'foo.ts',
      canAlwaysAllow: false,
      raw: { filePath: 'foo.ts' },
    },
  });
  host.markInteractionReplaced('sess-apr-1', 'apr-replaced-1');
  await assert.rejects(
    () =>
      client.respondApproval(hostPin, {
        appSessionId: 'sess-apr-1',
        interactionRequestId: 'apr-replaced-1',
        hostGeneration,
        decision: 'allow_once',
      }),
    (err: unknown) =>
      err instanceof Error && (err as { code?: string }).code === 'interaction_replaced',
  );

  fake.emit('sess-apr-1', {
    type: 'approval.requested',
    request: {
      appSessionId: 'sess-apr-1',
      requestId: 'apr-expiring-1',
      kind: 'edit',
      title: 'Edit bar.ts',
      detail: 'bar.ts',
      canAlwaysAllow: false,
      raw: { filePath: 'bar.ts' },
    },
  });
  now += 61_000;
  await assert.rejects(
    () =>
      client.respondApproval(hostPin, {
        appSessionId: 'sess-apr-1',
        interactionRequestId: 'apr-expiring-1',
        hostGeneration,
        decision: 'allow_once',
      }),
    (err: unknown) =>
      err instanceof Error && (err as { code?: string }).code === 'interaction_expired',
  );

  // 4. Host-only hard blocks: sign-in, credentials/secrets, privilege escalation ALL rejected!
  const hostOnlyCases: { id: string; event: Record<string, unknown> }[] = [
    {
      id: 'sec-signin-1',
      event: {
        type: 'secret.sign_in_requested',
        signIn: {
          appSessionId: 'sess-apr-1',
          requestId: 'sec-signin-1',
          origin: 'https://auth.example',
        },
      },
    },
    {
      id: 'sec-cred-1',
      event: {
        type: 'secret.requested',
        request: { appSessionId: 'sess-apr-1', requestId: 'sec-cred-1', name: 'OPENAI_API_KEY' },
      },
    },
    {
      id: 'apr-signin-cmd',
      event: {
        type: 'approval.requested',
        request: {
          appSessionId: 'sess-apr-1',
          requestId: 'apr-signin-cmd',
          kind: 'exec',
          title: 'Sign in',
          detail: 'gh auth login',
          canAlwaysAllow: false,
          raw: { command: 'gh auth login' },
        },
      },
    },
    {
      id: 'apr-keychain-cmd',
      event: {
        type: 'approval.requested',
        request: {
          appSessionId: 'sess-apr-1',
          requestId: 'apr-keychain-cmd',
          kind: 'exec',
          title: 'Read keychain',
          detail: 'security find-generic-password -s DROIDEX',
          canAlwaysAllow: false,
          raw: { command: 'security find-generic-password -s DROIDEX' },
        },
      },
    },
    {
      id: 'apr-sandbox-esc',
      event: {
        type: 'approval.requested',
        request: {
          appSessionId: 'sess-apr-1',
          requestId: 'apr-sandbox-esc',
          kind: 'other',
          title: 'Expand sandbox',
          detail: 'Grant writable root',
          canAlwaysAllow: false,
          raw: { grantRoot: '/etc', permissions: { write: true } },
        },
      },
    },
    {
      id: 'apr-sudo-esc',
      event: {
        type: 'approval.requested',
        request: {
          appSessionId: 'sess-apr-1',
          requestId: 'apr-sudo-esc',
          kind: 'exec',
          title: 'Run elevated',
          detail: 'sudo chmod +s /usr/local/bin/tool',
          canAlwaysAllow: false,
          raw: { command: 'sudo chmod +s /usr/local/bin/tool' },
        },
      },
    },
  ];
  for (const item of hostOnlyCases) {
    fake.emit('sess-apr-1', item.event);
    await assert.rejects(
      () =>
        client.respondApproval(hostPin, {
          appSessionId: 'sess-apr-1',
          interactionRequestId: item.id,
          hostGeneration,
          decision: 'allow_once',
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'host_only_action',
      `Host-only request must be rejected remotely: ${item.id}`,
    );
  }

  for (const type of ['auth.sign_in', 'secret.respond', 'session.escalate_permissions'] as const) {
    await assert.rejects(
      () =>
        client.sendRawRequestForTest(hostPin, {
          type,
          requestId: `forbid-${type}`,
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'host_only_action',
    );
  }

  // 5. High-risk operations (merge to main, deploy, delete, payment, external send) keep existing user gate!
  const highRiskCases = [
    { id: 'hr-merge', gate: 'merge-to-main', cmd: 'git push origin main' },
    { id: 'hr-pr-merge', gate: 'merge-to-main', cmd: 'gh pr merge 42 --squash' },
    { id: 'hr-deploy', gate: 'deploy', cmd: 'wrangler deploy' },
    { id: 'hr-delete', gate: 'delete', cmd: 'rm -rf ./dist' },
    { id: 'hr-spend', gate: 'spend', cmd: 'stripe charges create --amount=5000' },
    {
      id: 'hr-send',
      gate: 'send-outside',
      cmd: 'curl -X POST https://api.example.com/hook -d "{}"',
    },
  ];
  for (const hr of highRiskCases) {
    const classified = classifyRemoteApproval(
      { kind: 'exec', title: hr.id, detail: hr.cmd, raw: { command: hr.cmd } },
      root,
    );
    assert.equal(classified.tier, 'high_risk', `Expected high_risk for ${hr.cmd}`);
    assert.equal(classified.gateKind, hr.gate, `Expected gate ${hr.gate} for ${hr.cmd}`);

    fake.emit('sess-apr-1', {
      type: 'approval.requested',
      request: {
        appSessionId: 'sess-apr-1',
        requestId: hr.id,
        kind: 'exec',
        title: hr.id,
        detail: hr.cmd,
        canAlwaysAllow: false,
        raw: { command: hr.cmd },
      },
    });
    await assert.rejects(
      () =>
        client.respondApproval(hostPin, {
          appSessionId: 'sess-apr-1',
          interactionRequestId: hr.id,
          hostGeneration,
          decision: 'allow_once',
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'host_only_action',
    );
    const localApproved = await host.resolveApprovalLocal({
      appSessionId: 'sess-apr-1',
      interactionRequestId: hr.id,
      decision: 'allow_once',
    });
    assert.equal(localApproved.applied, true);
    assert.equal(localApproved.settlement.settledBy, 'host');
  }

  // 6. Ordinary question answered remotely + concurrent race + sensitive credential question blocked!
  fake.emit('sess-apr-1', {
    type: 'question.requested',
    question: {
      appSessionId: 'sess-apr-1',
      requestId: 'q-ord-1',
      questions: [
        {
          index: 0,
          header: 'Test runner',
          question: 'Which test runner should I use?',
          options: [{ label: 'node:test' }, { label: 'vitest' }],
        },
      ],
    },
  });
  await signal.wait(() =>
    receivedEvents.some(
      (e) =>
        typeof e === 'object' &&
        e !== null &&
        (e as RemoteQuestionEvent).type === 'remote.question.requested' &&
        (e as RemoteQuestionEvent).requestId === 'q-ord-1',
    ),
  );
  const qGate = fake.holdNextQuestion();
  const qPromise = Promise.all([
    client.respondQuestion(hostPin, {
      appSessionId: 'sess-apr-1',
      interactionRequestId: 'q-ord-1',
      hostGeneration,
      cancelled: false,
      answers: [{ index: 0, selected: ['node:test'] }],
    }),
    host.resolveQuestionLocal({
      appSessionId: 'sess-apr-1',
      interactionRequestId: 'q-ord-1',
      cancelled: false,
      answers: [{ index: 0, selected: ['vitest'] }],
    }),
  ]);
  await qGate.started.promise;
  qGate.release.resolve();
  const [qRemote, qLocal] = await qPromise;
  assert.equal(fake.questionCalls.length, 1);
  assert.equal([qRemote.applied, qLocal.applied].filter(Boolean).length, 1);
  assert.deepEqual(qRemote.settlement, qLocal.settlement);

  fake.emit('sess-apr-1', {
    type: 'question.requested',
    question: {
      appSessionId: 'sess-apr-1',
      requestId: 'q-secret-1',
      questions: [
        {
          index: 0,
          question: 'Please enter your production API key or password',
          options: [],
        },
      ],
    },
  });
  await assert.rejects(
    () =>
      client.respondQuestion(hostPin, {
        appSessionId: 'sess-apr-1',
        interactionRequestId: 'q-secret-1',
        hostGeneration,
        cancelled: false,
        answers: [{ index: 0, selected: [], custom: 'synthetic-test-value' }],
      }),
    (err: unknown) =>
      err instanceof Error && (err as { code?: string }).code === 'host_only_action',
  );
  assert.equal(
    receivedEvents.some(
      (e) =>
        typeof e === 'object' &&
        e !== null &&
        (e as RemoteQuestionEvent).requestId === 'q-secret-1',
    ),
    false,
  );

  // 7. Remote Stop running turn works!
  await client.stopSession(hostPin, 'sess-apr-1');
  assert.deepEqual(fake.stoppedSessions, ['sess-apr-1']);
});
