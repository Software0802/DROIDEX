import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createComputerAuthority, registerComputerAuthority } from './computerAuthority.js';
import {
  createInteractionsHarness,
  latestApprovalRequest,
  permissionInput,
} from '../testing/sessionInteractionsSupport.js';
import { ToolConfirmationType, ToolUseBlockSchema } from '@factory/droid-sdk';

test('a host run starts closed and each explicit grant has its own generation', () => {
  const authority = createComputerAuthority();
  assert.throws(() => authority.requireCurrent('device', 'session', 'old'));
  const first = authority.grant('device', 'session');
  authority.requireCurrent('device', 'session', first);
  assert.throws(() => authority.requireCurrent('other', 'session', first));
  assert.throws(() => authority.requireCurrent('device', 'other', first));
  const next = authority.grant('device', 'session');
  assert.notEqual(next, first);
  assert.throws(() => authority.requireCurrent('device', 'session', first));
  authority.requireCurrent('device', 'session', next);
  authority.revoke('device', 'session');
  assert.throws(() => authority.requireCurrent('device', 'session', next));
});

test('a revocation before the final authorization check rejects an in-flight decision', async () => {
  class Channel extends EventEmitter {
    connected = true;
    send(message: unknown) {
      this.emit('reply', message);
      return true;
    }
  }
  const channel = new Channel();
  let proceed!: () => void;
  const wait = new Promise<void>((resolve) => {
    proceed = resolve;
  });
  let applications = 0;
  registerComputerAuthority(async (_command, remote) => {
    await wait;
    await remote.decide({ getLive: () => ({ summary: { cwd: '/synthetic' } }) }, () => {
      applications++;
      return 'applied';
    });
  }, channel);
  function request(message: {
    id: string;
    [key: string]: unknown;
  }): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const listener = (reply: Record<string, unknown>) => {
        if (reply.id !== message.id) return;
        channel.off('reply', listener);
        resolve(reply);
      };
      channel.on('reply', listener);
      channel.emit('message', message);
    });
  }
  const grant = await request({
    type: 'computer.grant',
    id: 'grant',
    deviceId: 'device',
    appSessionId: 'session',
  });
  const decision = request({
    type: 'computer.resolve',
    id: 'decision',
    deviceId: 'device',
    appSessionId: 'session',
    generation: grant.generation,
    cwd: '/synthetic',
    command: {
      type: 'approval.respond',
      appSessionId: 'session',
      requestId: 'request',
      outcome: 'proceed_once',
    },
  });
  // The pending decision and revoke may reply in either order, so observe both by ID.
  const revoked = new Promise<Record<string, unknown>>((resolve) => {
    const listener = (reply: Record<string, unknown>) => {
      if (reply.id === 'revoke') {
        channel.off('reply', listener);
        resolve(reply);
      }
    };
    channel.on('reply', listener);
  });
  channel.emit('message', {
    type: 'computer.revoke',
    id: 'revoke',
    deviceId: 'device',
    appSessionId: 'session',
  });
  assert.equal((await revoked).ok, true);
  proceed();
  assert.equal((await decision).error, 'Decision unavailable.');
  assert.equal(applications, 0);
});

test('disconnect and host restart never restore old grants', () => {
  const firstRun = createComputerAuthority();
  const old = firstRun.grant('device', 'session');
  firstRun.disconnect();
  assert.throws(() => firstRun.requireCurrent('device', 'session', old));
  assert.throws(() => firstRun.grant('device', 'session'));
  const secondRun = createComputerAuthority();
  assert.throws(() => secondRun.requireCurrent('device', 'session', old));
});

test('private parent channel grants and revokes decisions without a bridge credential', async () => {
  class End extends EventEmitter {
    connected = true;
    peer?: End;
    send(message: unknown, callback?: (error?: Error) => void) {
      queueMicrotask(() => {
        this.peer?.emit('message', message);
        callback?.();
      });
      return true;
    }
  }
  const parent = new End();
  const child = new End();
  parent.peer = child;
  child.peer = parent;
  let decisions = 0;
  registerComputerAuthority(
    (_command, remote) =>
      remote.decide({ getLive: () => ({ summary: { cwd: '/synthetic' } }) }, () => {
        decisions++;
        return 'applied';
      }),
    child,
  );
  const require = createRequire(import.meta.url);
  const { createComputerAuthorityChannel } = require('../../../electron/computerAuthority.cjs');
  const host = createComputerAuthorityChannel(parent, () => true);
  const command = {
    type: 'approval.respond',
    appSessionId: 'session',
    requestId: 'request',
    outcome: 'proceed_once',
  };
  await assert.rejects(host.resolve('device', 'session', command, '/synthetic'));
  await host.grant('device', 'session');
  assert.equal(await host.resolve('device', 'session', command, '/synthetic'), 'applied');
  await host.revoke('device', 'session');
  await assert.rejects(host.resolve('device', 'session', command, '/synthetic'));
  assert.equal(decisions, 1);
  await host.grant('device', 'session');
  parent.connected = false;
  child.connected = false;
  parent.emit('disconnect');
  child.emit('disconnect');
  await assert.rejects(host.resolve('device', 'session', command, '/synthetic'));
});

test('local and private-channel decisions share the real pending approval', async () => {
  class End extends EventEmitter {
    connected = true;
    peer?: End;
    send(message: unknown, callback?: (error?: Error) => void) {
      queueMicrotask(() => {
        this.peer?.emit('message', message);
        callback?.();
      });
      return true;
    }
  }
  const parent = new End();
  const child = new End();
  parent.peer = child;
  child.peer = parent;
  const h = createInteractionsHarness();
  h.addLiveSession('session');
  let settlements = 0;
  const pending = Promise.resolve(
    h.permissionHandler({ id: 'session' })(permissionInput('tool')),
  ).then((result) => {
    settlements++;
    return result;
  });
  const requestId = latestApprovalRequest(h.emitted).requestId;
  registerComputerAuthority(
    (command, remote) =>
      remote.decide({ getLive: () => ({ summary: { cwd: '/synthetic' } }) }, () =>
        h.interactions.handle(command),
      ),
    child,
  );
  const require = createRequire(import.meta.url);
  const { createComputerAuthorityChannel } = require('../../../electron/computerAuthority.cjs');
  const host = createComputerAuthorityChannel(parent, () => true);
  await host.grant('device', 'session');
  const remote = host.resolve(
    'device',
    'session',
    {
      type: 'approval.respond',
      appSessionId: 'session',
      requestId,
      outcome: 'proceed_once',
    },
    '/synthetic',
  );
  const local = h.interactions.handle({
    type: 'approval.respond',
    appSessionId: 'session',
    requestId,
    outcome: 'cancel',
  });
  assert.equal(await local, 'applied');
  assert.equal(await remote, 'unavailable');
  await pending;
  assert.equal(settlements, 1);
});

test('a spec approval cannot start its provider transition without a current grant', async () => {
  const h = createInteractionsHarness();
  h.addLiveSession('session');
  const pending = Promise.resolve(
    h.permissionHandler({ id: 'session' })({
      sessionId: 'session',
      toolUses: [
        {
          toolUse: ToolUseBlockSchema.parse({
            type: 'tool_use',
            id: 'plan',
            name: 'ExitSpecMode',
            input: {},
          }),
          confirmationType: ToolConfirmationType.ExitSpecMode,
          details: { type: ToolConfirmationType.ExitSpecMode, plan: 'Synthetic plan.' },
        },
      ],
      options: [],
    }),
  );
  const requestId = latestApprovalRequest(h.emitted).requestId;
  const authority = createComputerAuthority();
  const old = authority.grant('device', 'session');
  authority.revoke('device', 'session');
  assert.throws(() => authority.requireCurrent('device', 'session', old));
  assert.equal(
    h.trace.some((entry) => entry.startsWith('provider:')),
    false,
  );
  const current = authority.grant('device', 'session');
  authority.requireCurrent('device', 'session', current);
  const result = await h.interactions.handle({
    type: 'approval.respond',
    appSessionId: 'session',
    requestId,
    outcome: 'proceed_once',
  });
  assert.equal(result, 'applied');
  assert.ok(h.trace.includes('provider:auto'));
  await pending;
});

test('remote question answers share the local question and cannot run twice', async () => {
  class Channel extends EventEmitter {
    connected = true;
    send(message: unknown) {
      this.emit('reply', message);
      return true;
    }
  }
  const channel = new Channel();
  const h = createInteractionsHarness();
  h.addLiveSession('session');
  const question = Promise.resolve(
    h.askUserHandler({ id: 'session' })({ sessionId: 'session', toolCallId: 'q', questions: [] }),
  );
  const event = h.emitted.find((item) => item.type === 'question.requested');
  assert.ok(event && event.type === 'question.requested');
  registerComputerAuthority(
    (command, remote) =>
      remote.decide({ getLive: () => ({ summary: { cwd: '/synthetic' } }) }, () =>
        h.interactions.handle(command),
      ),
    channel,
  );
  function request(message: {
    id: string;
    [key: string]: unknown;
  }): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const listener = (reply: Record<string, unknown>) => {
        if (reply.id !== message.id) return;
        channel.off('reply', listener);
        resolve(reply);
      };
      channel.on('reply', listener);
      channel.emit('message', message);
    });
  }
  const grant = await request({
    type: 'computer.grant',
    id: 'grant',
    deviceId: 'device',
    appSessionId: 'session',
  });
  const command = {
    type: 'question.respond',
    appSessionId: 'session',
    requestId: event.question.requestId,
    cancelled: false,
    answers: [],
  };
  const response = await request({
    type: 'computer.resolve',
    id: 'first',
    deviceId: 'device',
    appSessionId: 'session',
    generation: grant.generation,
    cwd: '/synthetic',
    command,
  });
  assert.equal(response.outcome, 'applied');
  const duplicate = await request({
    type: 'computer.resolve',
    id: 'second',
    deviceId: 'device',
    appSessionId: 'session',
    generation: grant.generation,
    cwd: '/synthetic',
    command,
  });
  assert.equal(duplicate.outcome, 'unavailable');
  assert.equal((await question).cancelled, false);
});

test('authority replies over the real parent and child IPC channel', async (t) => {
  const child = fork(fileURLToPath(new URL('./computerAuthorityFixture.ts', import.meta.url)), [], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  t.after(() => {
    if (child.connected) child.disconnect();
  });
  const require = createRequire(import.meta.url);
  const { createComputerAuthorityChannel } = require('../../../electron/computerAuthority.cjs');
  const authority = createComputerAuthorityChannel(child, () => child.connected);
  const command = {
    type: 'approval.respond',
    appSessionId: 'session',
    requestId: 'request',
    outcome: 'proceed_once',
  };
  await authority.grant('device', 'session');
  assert.equal(await authority.resolve('device', 'session', command, '/synthetic'), 'applied');
  assert.equal(await authority.resolve('device', 'session', command, '/synthetic'), 'unavailable');
  await authority.revokeDevice('device');
  await assert.rejects(authority.resolve('device', 'session', command, '/synthetic'));
});

test('workspace access and private IPC share the pending request with local approval', async () => {
  class End extends EventEmitter {
    connected = true;
    peer?: End;
    send(message: unknown, callback?: (error?: Error) => void) {
      queueMicrotask(() => {
        this.peer?.emit('message', message);
        callback?.();
      });
      return true;
    }
  }
  const parent = new End();
  const child = new End();
  parent.peer = child;
  child.peer = parent;
  const h = createInteractionsHarness();
  h.addLiveSession('session');
  const pending = Promise.resolve(h.permissionHandler({ id: 'session' })(permissionInput('tool')));
  const requestId = latestApprovalRequest(h.emitted).requestId;
  registerComputerAuthority(
    (command, remote) =>
      remote.decide({ getLive: () => ({ summary: { cwd: '/workspace/project' } }) }, () =>
        h.interactions.handle(command),
      ),
    child,
  );
  const require = createRequire(import.meta.url);
  const { createComputerAuthorityChannel } = require('../../../electron/computerAuthority.cjs');
  const { createComputerDecisionAccess } = require('../../../electron/computerDecisionAccess.cjs');
  const channel = createComputerAuthorityChannel(parent, () => true);
  const access = createComputerDecisionAccess({
    authority: (action: string, ...args: unknown[]) => channel[action](...args),
    resolveScope: async () => ({ workspace: '/workspace', cwd: '/workspace/project' }),
  });
  await access.connect('device', 'connection');
  await access.setWorkspace('device', '/workspace', true);
  const command = {
    type: 'approval.respond',
    appSessionId: 'session',
    requestId,
    outcome: 'proceed_once',
  } as const;
  const remote = access.resolve('device', 'connection', 'session', command);
  const local = h.interactions.handle({ ...command, outcome: 'cancel' });
  assert.equal(await local, 'applied');
  assert.equal(await remote, 'unavailable');
  assert.equal(await pending, 'cancel');
  await access.connect('device', 'new-connection');
  await assert.rejects(access.resolve('device', 'connection', 'session', command));
});
