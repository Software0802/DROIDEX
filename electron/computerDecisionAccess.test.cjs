const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createComputerDecisionAccess,
  resolveDecisionWorkspace,
} = require('./computerDecisionAccess.cjs');

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('explicit workspace grant lasts for this run and reconnect rejects old connection', async () => {
  const calls = [];
  const authority = async (...args) => {
    calls.push(args);
    return args[0] === 'resolve' ? 'applied' : undefined;
  };
  const make = () =>
    createComputerDecisionAccess({
      authority,
      resolveScope: async () => ({
        workspace: '/synthetic/workspace',
        cwd: '/synthetic/workspace/project',
      }),
    });
  const access = make();
  await access.connect('device', 'connection-1');
  await assert.rejects(access.resolve('device', 'connection-1', 'session', {}));
  await access.setWorkspace('device', '/synthetic/workspace', true);
  assert.equal(await access.resolve('device', 'connection-1', 'session', {}), 'applied');
  await access.connect('device', 'connection-2');
  await assert.rejects(access.resolve('device', 'connection-1', 'session', {}));
  assert.equal(await access.resolve('device', 'connection-2', 'session', {}), 'applied');
  await assert.rejects(access.resolve('other', 'connection-2', 'session', {}));
  const restarted = make();
  await restarted.connect('device', 'connection-3');
  await assert.rejects(restarted.resolve('device', 'connection-3', 'session', {}));
  assert.ok(calls.filter(([name]) => name === 'revokeDevice').length >= 3);
});

test('revocation reaches the child while a decision waits and blocks later requests', async () => {
  const wait = deferred();
  const started = deferred();
  const calls = [];
  const authority = async (name) => {
    calls.push(name);
    if (name === 'resolve') {
      started.resolve();
      return wait.promise;
    }
  };
  const access = createComputerDecisionAccess({
    authority,
    resolveScope: async () => ({ workspace: '/workspace', cwd: '/workspace/project' }),
  });
  await access.connect('device', 'connection');
  await access.setWorkspace('device', '/workspace', true);
  const pending = access.resolve('device', 'connection', 'session', {});
  await started.promise;
  await access.setWorkspace('device', '/workspace', false);
  assert.equal(calls.at(-1), 'revokeDevice');
  await assert.rejects(access.resolve('device', 'connection', 'session', {}));
  wait.resolve('unavailable');
  assert.equal(await pending, 'unavailable');
});

test('revoking or replacing a connection while workspace verification waits cannot regrant', async () => {
  const checking = deferred();
  const release = deferred();
  const calls = [];
  const authority = async (name) => {
    calls.push(name);
  };
  const access = createComputerDecisionAccess({
    authority,
    resolveScope: async () => {
      checking.resolve();
      await release.promise;
      return { workspace: '/workspace', cwd: '/workspace/project' };
    },
  });
  await access.connect('device', 'old');
  await access.setWorkspace('device', '/workspace', true);
  const pending = access.resolve('device', 'old', 'session', {});
  await checking.promise;
  const revoke = access.setWorkspace('device', '/workspace', false);
  release.resolve();
  await assert.rejects(pending);
  await revoke;
  assert.equal(calls.includes('grant'), false);
});

test('authority restart and failed revocation never restore a prior workspace grant', async () => {
  let run = {};
  let fail = false;
  const authority = async (name) => {
    if (fail && name === 'revokeSession') throw new Error('synthetic storage or channel failure');
    return name === 'resolve' ? 'applied' : undefined;
  };
  const make = () =>
    createComputerDecisionAccess({
      authority,
      runIdentity: () => run,
      resolveScope: async () => ({ workspace: '/workspace', cwd: '/workspace/project' }),
    });
  const access = make();
  await access.connect('device', 'connection');
  await access.setWorkspace('device', '/workspace', true);
  fail = true;
  await assert.rejects(access.revokeSession('session'));
  await assert.rejects(access.resolve('device', 'connection', 'session', {}));
  fail = false;
  run = {};
  assert.deepEqual(access.snapshot(), []);
  await access.connect('device', 'new');
  await assert.rejects(access.resolve('device', 'new', 'session', {}));
  const restarted = make();
  await restarted.connect('device', 'restart');
  await assert.rejects(restarted.resolve('device', 'restart', 'session', {}));
});

test('a workspace grant waiting for validation cannot overtake a later revoke', async () => {
  const access = createComputerDecisionAccess({
    authority: async () => {},
    resolveScope: async () => ({ workspace: '/workspace', cwd: '/workspace' }),
  });
  await access.connect('device', 'connection');
  const ticket = access.beginWorkspaceChange('device');
  await access.setWorkspace('device', '/workspace', false);
  await assert.rejects(access.setWorkspace('device', '/workspace', true, ticket));
  assert.deepEqual(access.snapshot(), []);
});

test('workspace grants do not authorize another device or workspace', async () => {
  const access = createComputerDecisionAccess({
    authority: async (name) => (name === 'resolve' ? 'applied' : undefined),
    resolveScope: async (_device, session) => ({
      workspace: session === 'a' ? '/workspace-a' : '/workspace-b',
      cwd: session === 'a' ? '/workspace-a/project' : '/workspace-b/project',
    }),
  });
  await access.connect('device-a', 'connection-a');
  await access.connect('device-b', 'connection-b');
  await access.setWorkspace('device-a', '/workspace-a', true);
  assert.equal(await access.resolve('device-a', 'connection-a', 'a', {}), 'applied');
  await assert.rejects(access.resolve('device-a', 'connection-a', 'b', {}));
  await assert.rejects(access.resolve('device-b', 'connection-b', 'a', {}));
  await access.setWorkspace('device-b', '/workspace-b', true);
  assert.equal(await access.resolve('device-b', 'connection-b', 'b', {}), 'applied');
});

test('scope binds the granted folder and its linked worktrees, not sibling paths', async () => {
  const links = { '/isolated/projects/link': '/outside/secret' };
  const scope = {
    deviceId: 'device-a',
    grants: [
      { deviceId: 'device-a', workspace: '/isolated/projects/a', root: '/isolated/projects/a' },
    ],
    realpath: async (value) => links[value] ?? value,
    worktrees: async () => [
      { path: '/isolated/projects/a', isMain: true },
      { path: '/isolated/trees/a', isMain: false },
    ],
  };
  const resolve = (override) => resolveDecisionWorkspace({ ...scope, ...override });
  for (const cwd of ['/isolated/projects/a/src', '/isolated/trees/a/src'])
    assert.equal((await resolve({ cwd })).workspace, '/isolated/projects/a');
  await assert.rejects(resolve({ cwd: '/isolated/projects/ab' }));
  await assert.rejects(resolve({ cwd: '/isolated/projects/link' }));
  await assert.rejects(resolve({ deviceId: 'device-b', cwd: '/isolated/projects/a' }));

  // Granting a linked worktree does not reach the main checkout.
  const linked = [
    { deviceId: 'device-a', workspace: '/isolated/trees/a', root: '/isolated/trees/a' },
  ];
  await assert.rejects(resolve({ grants: linked, cwd: '/isolated/projects/a' }));

  // A granted folder later replaced by a link grants nothing.
  links['/isolated/projects/a'] = '/outside/secret';
  await assert.rejects(resolve({ cwd: '/outside/secret' }));
});
