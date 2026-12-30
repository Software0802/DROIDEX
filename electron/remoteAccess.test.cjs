const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createRemoteAccess } = require('./remoteAccess.cjs');

test('failed host start is retried on the next call and close copes with it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-access-'));
  const hostModule = path.join(dir, 'host.mjs');
  const stateFile = path.join(dir, 'remote-access.bin');
  await fs.writeFile(stateFile, Buffer.from('sealed'));
  await fs.writeFile(
    hostModule,
    `let starts = 0;
export async function createRemoteHost({ load }) {
  starts++;
  const value = await load();
  return {
    snapshot: () => ({ starts, value }),
    resume: () => {},
    close: async () => {},
  };
}
`,
  );

  let unlocked = false;
  const handlers = new Map();
  const remote = createRemoteAccess({
    app: { getPath: () => dir },
    isPrivacyModeEnabled: () => true,
    safeStorage: {
      isEncryptionAvailable: () => unlocked,
      decryptString: (bytes) => bytes.toString('utf8'),
      encryptString: (value) => Buffer.from(value, 'utf8'),
    },
    powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => false },
    hostModule,
    bridgeInfo: async () => ({ port: 0, token: '' }),
    desktop: {},
    changed: () => {},
  });
  remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
  const getState = handlers.get('remote-state');

  try {
    await assert.rejects(() => remote.resume(), /keychain/i);
    await remote.close();
    await remote.resume();
    assert.equal(await getState('background'), null);
    assert.equal(await getState('publication'), null);

    unlocked = true;
    const [first, second] = await Promise.all([getState(), getState()]);
    assert.deepEqual(first, { starts: 2, value: 'sealed' });
    assert.deepEqual(second, { starts: 2, value: 'sealed' });
    await remote.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('disabled Remote waits for settings and a newer enabled file still resumes', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-access-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hostModule = path.join(dir, 'host.mjs');
  await fs.writeFile(
    hostModule,
    `
    export async function createRemoteHost({ load, save, changed }) {
      let state = JSON.parse(await load());
      return {
        snapshot: () => state,
        resume() { if (state.enabled) changed(state); },
        async configure(next) {
          state = next;
          await save(JSON.stringify(next));
          return state;
        }
      };
    }
  `,
  );
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value).reverse(),
    decryptString: t.mock.fn((bytes) => Buffer.from(bytes).reverse().toString()),
  };
  const changed = t.mock.fn();
  const handlers = new Map();
  const start = () => {
    const remote = createRemoteAccess({
      app: { getPath: () => dir },
      hostModule,
      changed,
      safeStorage,
      isPrivacyModeEnabled: () => true,
    });
    remote.registerIpc({ handle: (name, fn) => handlers.set(name, fn) });
    return remote.resume();
  };
  const filename = path.join(dir, 'remote-access.bin');
  const enabled = safeStorage.encryptString(JSON.stringify({ enabled: true }));
  await fs.writeFile(filename, enabled);
  await start();
  assert.equal(changed.mock.callCount(), 1);
  await handlers.get('remote-configure')({ enabled: false });
  await start();
  const get = handlers.get('remote-state');
  assert.equal(await get('background'), null);
  assert.equal(await get('publication'), null);
  assert.equal(safeStorage.decryptString.mock.callCount(), 1);
  assert.deepEqual(await get(), { enabled: false });
  assert.equal(safeStorage.decryptString.mock.callCount(), 2);
  await fs.writeFile(filename, enabled);
  await start();
  assert.deepEqual(
    changed.mock.calls.map((call) => call.arguments[0].enabled),
    [true, false, true],
  );
});
