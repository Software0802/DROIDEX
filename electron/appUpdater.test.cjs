const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const { createAppUpdater, compareSemverParts, readBoundedText } = require('./appUpdater.cjs');
const { feedUrl, readRelease } = require('./updateChannel.cjs');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const key = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
const notes = '启动更快 & better keyboard support';

function signedFeed(version, arch = 'arm64', description = notes) {
  const url = `https://github.com/Software0802/DROIDEX/releases/download/v${version}/droidex-${arch}.zip`;
  const archive = sign(null, Buffer.from('archive'), privateKey).toString('base64');
  const xml = `<rss><channel><item>
    <sparkle:version>${version}</sparkle:version>
    <sparkle:shortVersionString>${version}</sparkle:shortVersionString>
    <description sparkle:format="plain-text">${description.replaceAll('&', '&amp;')}</description>
    <enclosure url="${url}" sparkle:edSignature="${archive}"/>
  </item></channel></rss>`;
  const signature = sign(null, Buffer.from(xml), privateKey).toString('base64');
  return `${xml}<!-- sparkle-signatures:
edSignature: ${signature}
length: ${Buffer.byteLength(xml)}
-->`;
}

function harness({
  latest = '1.3.0',
  packaged = true,
  sparkleFeedUrl = feedUrl('arm64'),
  sparklePublicKey = key,
  ask = async () => false,
  confirms = true,
  isPrivacyModeEnabled = () => false,
} = {}) {
  const calls = [];
  const feed = { latest };
  const sparkle = {
    download: (version, url, listener) => {
      assert.equal(version, feed.latest);
      assert.equal(
        url,
        `https://github.com/Software0802/DROIDEX/releases/download/v${version}/droidex-arm64.zip`,
      );
      calls.push('download');
      sparkle.report = listener;
    },
    install: () => calls.push('install'),
  };
  const updater = createAppUpdater({
    app: { getVersion: () => '1.2.3', getName: () => 'DROIDEX', isPackaged: packaged },
    isPrivacyModeEnabled,
    platform: 'darwin',
    arch: 'arm64',
    sparkleFeedUrl,
    sparklePublicKey,
    ask,
    fetchText: async () => {
      calls.push('fetch');
      if (feed.latest === undefined) return null;
      if (!feed.latest) throw new Error('offline');
      return feed.text ?? signedFeed(feed.latest);
    },
    sparkleUpdater: () => sparkle,
    onState: () => {},
    confirmRestart: async () => confirms,
    logError: () => {},
  });
  return { updater, sparkle, feed, calls, status: () => updater.state().status };
}

async function readyHarness(options) {
  const app = harness(options);
  await app.updater.check();
  await app.updater.download();
  app.sparkle.report('ready');
  app.calls.length = 0;
  return app;
}

test('a release goes from found to downloaded to a restart', async () => {
  const { updater, sparkle, calls, status } = harness();

  assert.equal(await updater.check(), 'found');
  assert.deepEqual(updater.state(), {
    status: 'available',
    current: '1.2.3',
    version: '1.3.0',
    notes,
  });

  await updater.download();
  sparkle.report('downloading', 42);
  assert.deepEqual(updater.state(), {
    status: 'downloading',
    current: '1.2.3',
    version: '1.3.0',
    notes,
    percent: 42,
  });
  sparkle.report('preparing');
  sparkle.report('ready');
  assert.equal(status(), 'ready');

  await Promise.all([updater.restart(), updater.restart()]);
  assert.equal(status(), 'restarting');
  assert.deepEqual(calls, ['fetch', 'fetch', 'download', 'install']);
});

test('a different release before download or at Sparkle selection needs fresh consent', async () => {
  for (const changedAt of ['confirmation', 'selection']) {
    const { updater, feed, sparkle, calls } = harness({ latest: '1.9.0' });
    await updater.check();
    if (changedAt === 'selection') await updater.download();
    feed.latest = '1.9.1';
    feed.text = signedFeed(feed.latest, 'arm64', 'New notes');
    if (changedAt === 'selection') {
      await sparkle.report('changed');
      sparkle.report('dismissed');
      sparkle.report('ready');
    } else {
      await updater.download();
    }
    await updater.restart();
    assert.deepEqual(updater.state(), {
      status: 'available',
      current: '1.2.3',
      version: '1.9.1',
      notes: 'New notes',
    });
    assert.deepEqual(
      calls,
      changedAt === 'selection' ? ['fetch', 'fetch', 'download', 'fetch'] : ['fetch', 'fetch'],
    );
    await Promise.all([updater.download(), updater.download()]);
    assert.deepEqual(calls.slice(-2), ['fetch', 'download']);
  }
});

test('a withdrawn or unverifiable offer cannot start a download', async () => {
  const { updater, feed, calls, status } = harness();
  await updater.check();
  feed.text = signedFeed(feed.latest).replace('启动', '退出');
  await updater.download();
  assert.equal(status(), 'failed');
  feed.latest = undefined;
  await updater.download();
  assert.equal(status(), 'idle');
  assert.deepEqual(calls, ['fetch', 'fetch', 'fetch']);
});

test('a failed or dismissed download can refresh its notes or clear a withdrawn release in Privacy Mode', async () => {
  for (const event of ['failed', 'dismissed']) {
    const { updater, feed, sparkle, status } = harness({ isPrivacyModeEnabled: () => true });
    await updater.check();
    await updater.download();
    sparkle.report(event, 'interrupted');
    feed.text = signedFeed(feed.latest, 'arm64', 'Updated notes');
    assert.equal(await updater.check(), 'found');
    assert.equal(status(), 'available');
    assert.equal(updater.state().notes, 'Updated notes');
    await updater.download();
    sparkle.report('failed', 'interrupted');
    feed.latest = undefined;
    assert.equal(await updater.check(), 'unpublished');
    assert.equal(status(), 'idle');
  }
});

test('a check that fails keeps the release already found, and one that finds it withdrawn drops it', async () => {
  const { updater, feed, status } = harness();
  await updater.check();

  feed.latest = null;
  assert.equal(await updater.check(), 'failed');
  assert.equal(status(), 'available');

  feed.latest = '1.2.3';
  assert.equal(await updater.check(), 'current');
  assert.equal(status(), 'idle');
});

test('automatic checks only offer an update and a stale request cannot start a newer one', async () => {
  const { updater, feed, calls, status } = harness();
  const ipc = new Map();
  updater.registerIpc({ handle: (name, handler) => ipc.set(name, handler) });
  const check = ipc.get('app-update-check');
  await Promise.all([check(true), check(true)]);
  assert.equal(status(), 'available');
  assert.deepEqual(calls, ['fetch']);
  feed.latest = '1.3.1';
  await check(true);
  await ipc.get('app-update-download')('1.3.0');
  assert.deepEqual(calls, ['fetch', 'fetch']);
  await ipc.get('app-update-download')('1.3.1');
  assert.equal(status(), 'downloading');
});

test('Privacy Mode blocks automatic checks and late downloads but allows manual updates', async () => {
  let privacy = true;
  const { updater, calls } = harness({ isPrivacyModeEnabled: () => privacy });
  await updater.check(true);
  assert.deepEqual(calls, []);

  privacy = false;
  const pending = updater.check(true);
  privacy = true;
  await pending;
  assert.deepEqual(calls, ['fetch']);

  assert.equal(await updater.check(), 'found');
  await updater.download();
  assert.deepEqual(calls, ['fetch', 'fetch', 'fetch', 'download']);
});

test('checks asked for together share one answer', async () => {
  const { updater, calls } = harness();
  assert.deepEqual(await Promise.all([updater.check(), updater.check()]), ['found', 'found']);
  assert.deepEqual(calls, ['fetch']);
});

test('a check never disturbs an update that is downloading or ready', async () => {
  const { updater, status, calls } = await readyHarness();
  assert.equal(await updater.check(), 'found');
  assert.equal(status(), 'ready');
  assert.deepEqual(calls, []);
});

test('declining the restart keeps the downloaded update ready', async () => {
  const { updater, status, calls } = await readyHarness({ confirms: false });
  await updater.restart();
  assert.equal(status(), 'ready');
  assert.deepEqual(calls, []);
});

test('a failed download can be tried again', async () => {
  const { updater, sparkle, status, calls } = harness();
  await updater.check();
  await updater.download();
  sparkle.report('failed', 'The network connection was lost.');
  sparkle.report('dismissed');
  assert.equal(updater.state().error, 'The network connection was lost.');

  await updater.download();
  assert.equal(status(), 'downloading');
  assert.deepEqual(calls, ['fetch', 'fetch', 'download', 'fetch', 'download']);
});

test('a rejected archive cannot install or prompt a restart', async () => {
  const { updater, sparkle, calls, status } = harness();
  await updater.check();
  await updater.download();
  sparkle.report('failed', 'The signature does not match.');
  sparkle.report('dismissed');
  await updater.restart();
  assert.equal(status(), 'failed');
  assert.deepEqual(calls, ['fetch', 'fetch', 'download']);
});

test('an install that fails or is refused is no longer restarting', async () => {
  for (const [event, status] of [
    ['failed', 'failed'],
    ['dismissed', 'available'],
  ]) {
    const app = await readyHarness();
    await app.updater.restart();
    app.sparkle.report(event, 'Not installed.');
    assert.equal(app.status(), status);
  }
});

test('development, missing credentials and foreign feeds never contact an update service', async () => {
  for (const configuration of [
    { packaged: false },
    { sparkleFeedUrl: '' },
    { sparklePublicKey: '' },
    { sparkleFeedUrl: feedUrl('x64') },
    { sparkleFeedUrl: feedUrl('arm64').replace('software0802', 'droidex-anas') },
  ]) {
    const { updater, calls } = harness(configuration);
    assert.equal(await updater.check(), 'disabled');
    assert.equal(await updater.check(true), 'disabled');
    await updater.checkFromMenu();
    await updater.download();
    assert.deepEqual(calls, []);
  }
});

test('the menu shows authenticated notes and leaves a deferred release available', async () => {
  const { updater, calls, status } = harness({
    ask: async ({ detail }) => {
      assert.ok(detail.includes(notes));
      return false;
    },
  });
  await updater.checkFromMenu();
  assert.equal(status(), 'available');
  assert.deepEqual(calls, ['fetch']);
});

test('the menu asks again before downloading a changed release in Privacy Mode', async () => {
  for (const accept of [false, true]) {
    const prompts = [];
    const { updater, feed, calls } = harness({
      isPrivacyModeEnabled: () => true,
      ask: async (prompt) => {
        prompts.push(prompt);
        if (prompts.length > 1) return accept;
        feed.latest = '1.3.1';
        feed.text = signedFeed(feed.latest, 'arm64', 'New notes');
        return true;
      },
    });
    await updater.checkFromMenu();
    await updater.restart();
    assert.equal(prompts.length, 2);
    assert.match(prompts[1].message, /1\.3\.1/);
    assert.match(prompts[1].detail, /New notes/);
    assert.equal(prompts[1].action, 'Download update');
    assert.deepEqual(calls, accept ? ['fetch', 'fetch', 'fetch', 'download'] : ['fetch', 'fetch']);
  }
});

test('an unpublished feed, old version and offline check never start a download', async () => {
  const { updater, feed, calls } = harness({ latest: '1.2.2' });
  assert.equal(await updater.check(), 'current');
  feed.latest = undefined;
  assert.equal(await updater.check(), 'unpublished');
  feed.latest = null;
  assert.equal(await updater.check(), 'failed');
  await updater.download();
  assert.deepEqual(calls, ['fetch', 'fetch', 'fetch']);
});

test('altered notes, unsigned trailing content and a different architecture never become offers', async () => {
  const { updater, feed, calls } = harness();
  const signed = signedFeed('1.3.0');
  for (feed.text of [
    signed.replace('启动', '退出'),
    signed + '<item/>',
    signedFeed('1.3.0', 'x64'),
  ]) {
    assert.equal(await updater.check(), 'failed');
    await updater.download();
    assert.equal(updater.state().status, 'idle');
  }
  assert.deepEqual(calls, ['fetch', 'fetch', 'fetch']);
  feed.text = signed;
  assert.equal(await updater.check(), 'found');
});

test('versions compare numerically and Sparkle appcast versions are parsed explicitly', () => {
  assert.equal(compareSemverParts('1.10.0', '1.9.9') > 0, true);
  assert.equal(compareSemverParts('v2.0', '2.0.0'), 0);
  assert.equal(readRelease(signedFeed('1.0.1', 'x64'), key, 'x64').version, '1.0.1');
  assert.throws(() => readRelease('<rss />', key, 'arm64'), /signature/);
  assert.throws(
    () => readRelease(signedFeed('1.0.1-beta.1'), key, 'arm64'),
    /no valid release version/,
  );
});

test('Sparkle appcast reads are size bounded', async () => {
  const response = new Response('x'.repeat(9));
  await assert.rejects(() => readBoundedText(response, 8), /size limit/);
});
