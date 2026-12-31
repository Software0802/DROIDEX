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

test('disabled Remote keeps a published profile current but a pairing link alone stays idle', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-remote-access-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hostModule = path.join(dir, 'host.mjs');
  await fs.writeFile(
    hostModule,
    `
    let published = null;
    let late = null;
    export async function createRemoteHost({ load, save, changed }) {
      let state = JSON.parse(await load());
      let offline = false;
      return {
        snapshot: () => state,
        async getPublishedProfile() {
          if (offline) throw new Error('offline');
          const seen = published;
          if (late) [published, late] = [late, null];
          return seen;
        },
        async publishPublicProfile(_, payload) {
          if (payload === 'late') {
            late = { payload };
            throw new Error('timed out');
          }
          published = { payload };
          if (payload === 'no reply') return new Promise(() => {});
          if (payload === 'lost reply') {
            offline = true;
            throw new Error('reply lost');
          }
          return published;
        },
        revokePublicProfile: async () => { published = null; },
        resume() { if (state.enabled) changed(state); },
        async configure(next) {
          state = { ...state, ...next };
          await save(JSON.stringify(state));
          return state;
        },
        reset() { return this.configure({ enabled: false }); },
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
  const pairingUrl = 'https://remote.example/alice#key=pin';
  const enabled = safeStorage.encryptString(JSON.stringify({ enabled: true, pairingUrl }));
  await fs.writeFile(filename, enabled);
  await start();
  assert.equal(changed.mock.callCount(), 1);
  assert.equal(await handlers.get('profile-public-get')(), null);
  await handlers.get('remote-configure')({ enabled: false });
  await start();
  const get = handlers.get('remote-state');
  assert.equal(await get('background'), null);
  assert.equal(await get('publication'), null);
  assert.equal(safeStorage.decryptString.mock.callCount(), 1);
  assert.deepEqual(await get(), { enabled: false, pairingUrl });
  assert.equal(safeStorage.decryptString.mock.callCount(), 2);
  await handlers.get('profile-public-publish')({ currentPayload: null, payload: 'public' });
  await handlers.get('remote-reset')();
  await start();
  assert.equal(await handlers.get('remote-state')('background'), null);
  assert.equal((await handlers.get('remote-state')('publication')).pairingUrl, pairingUrl);
  assert.deepEqual(await handlers.get('profile-public-get')(), { payload: 'public' });
  assert.equal(safeStorage.decryptString.mock.callCount(), 3);
  await handlers.get('profile-public-revoke')('public');
  await start();
  assert.equal(await handlers.get('remote-state')('publication'), null);
  assert.equal(safeStorage.decryptString.mock.callCount(), 3);
  await fs.writeFile(filename, enabled);
  await start();
  assert.deepEqual(
    changed.mock.calls.map((call) => call.arguments[0].enabled),
    [true, false, false, true],
  );

  await handlers.get('remote-reset')();
  assert.equal(await handlers.get('profile-public-get')(), null);
  await assert.rejects(
    handlers.get('profile-public-publish')({ currentPayload: null, payload: 'lost reply' }),
    /reply lost/,
  );
  await assert.rejects(handlers.get('profile-public-get')(), /offline/);
  await start();
  assert.equal(await handlers.get('remote-state')('background'), null);
  assert.deepEqual(await handlers.get('remote-state')('publication'), {
    enabled: false,
    pairingUrl,
  });
  assert.deepEqual(await handlers.get('profile-public-get')(), { payload: 'lost reply' });

  // An earlier "no profile" hint must not outlive a first publication, even if
  // it lands after an empty lookup, or the disk is full and the app exits first.
  const expectCheckAfterRestart = async (payload) => {
    await start();
    assert.ok(await handlers.get('remote-state')('publication'));
    assert.deepEqual(await handlers.get('profile-public-get')(), { payload });
    await handlers.get('profile-public-revoke')(payload);
    await start();
    assert.equal(await handlers.get('remote-state')('publication'), null);
  };
  await expectCheckAfterRestart('lost reply');
  const first = (payload) =>
    handlers.get('profile-public-publish')({ currentPayload: null, payload });
  await assert.rejects(first('late'), /timed out/);
  assert.equal(await handlers.get('profile-public-get')(), null);
  await expectCheckAfterRestart('late');
  await new Promise((resolve) => {
    t.mock.method(fs, 'writeFile', async () => {
      resolve();
      throw new Error('disk full');
    });
    void first('no reply');
  });
  fs.writeFile.mock.restore();
  await expectCheckAfterRestart('no reply');
});
