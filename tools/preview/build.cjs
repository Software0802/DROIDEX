'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { build, Platform, Arch } = require('electron-builder');
const { signAsync } = require('@electron/osx-sign');
const asar = require('@electron/asar');
const { allocateCleanupResource } = require('../project-cleanup-resources.cjs');

async function stage() {
  const sha = process.argv[2];
  for (const file of [
    'node_modules/node-pty/build/Release/pty.node',
    'native/sparkle-updater/build/Release/sparkle_updater.node',
    'electron/dist/simulator-engine/engine.mjs',
    'sidecar/dist/sidecar.mjs',
    'sidecar/canvas-runtime/arm64/manifest.json',
  ])
    fs.accessSync(file);
  assert.match(sha, /^[0-9a-f]{40}$/);
  const number = process.argv[3];
  assert.match(number, /^\d+$/);
  const probe = process.argv[4] === '--probe';
  const productName = 'DROIDEX Dev';
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', sha + '^{commit}'), sha);
  git('diff', '--exit-code', sha, '--', '.', ':!tools/preview', ':!sidecar/regression');
  assert.equal(git('ls-files', '--others', '--exclude-standard', '--', '.', ':!tools/preview', ':!sidecar/regression'), '');
  const config = require('../../electron-builder.config.cjs');
  const mac = config.mac;
  fs.mkdirSync('release', { recursive: true });
  const prefix = (probe ? 'test-' : 'stage-') + sha.slice(0, 9) + '-';
  const output =
    (probe ? allocateCleanupResource('build', prefix) : undefined) ??
    fs.mkdtempSync(path.join('release', prefix));
  const input = path.join(output, 'launcher');
  fs.mkdirSync(input);
  const source = fs.readFileSync('electron/main.cjs', 'utf8');
  const original = "const APP_NAME = 'DROIDEX';";
  assert.equal(source.split(original).length, 2);
  const main = source.replace(original, 'const APP_NAME = app.getName();');
  fs.writeFileSync(path.join(input, 'main.cjs'), main);
  const html = fs.readFileSync('dist/index.html', 'utf8');
  const title = '<title>DROIDEX</title>';
  assert(html.includes(title));
  fs.writeFileSync(
    path.join(input, 'index.html'),
    html.replace(title, '<title>' + productName + '</title>'),
  );
  config.files.push(
    '!electron/main.cjs',
    '!dist/index.html',
    { from: input, to: 'dist', filter: ['index.html'] },
    { from: input, to: 'electron', filter: ['main.cjs'] },
    {
      from: 'tools/preview',
      to: '.',
      filter: probe ? ['preview.cjs', 'probe.cjs', 'walk.cjs'] : ['preview.cjs'],
    },
  );
  config.appId = 'app.software0802.droidex.dev';
  config.productName = productName;
  config.directories.output = output;
  config.electronDist = path.resolve('node_modules/electron/dist');
  config.afterExtract = async ({ appOutDir }) => {
    fs.rmSync(path.join(appOutDir, 'Electron.app/Contents/Resources/default_app.asar'), {
      force: true,
    });
  };
  config.npmRebuild = false;
  config.publish = null;
  Object.assign(config.extraMetadata, {
    main: probe ? 'probe.cjs' : 'preview.cjs',
    productName,
    version: `${require('../../package.json').version}-preview.${number}`,
    previewSource: sha,
    sparkleFeedUrl: '',
    sentryDsn: '',
    posthog: {},
    isSignedRelease: false,
    updateInstallMode: 'sparkle',
  });
  delete mac.extendInfo.SUFeedURL;
  delete mac.extendInfo.SUPublicEDKey;
  mac.extendInfo.SUEnableAutomaticChecks = false;
  if (probe) mac.extendInfo.LSUIElement = true;
  mac.identity = null;
  mac.notarize = false;
  await build({ targets: Platform.MAC.createTarget('dir', Arch.arm64), publish: 'never', config });
  const app = path.resolve(output, 'mac-arm64', productName + '.app');
  const resources = path.join(app, 'Contents', 'Resources');
  const archive = path.join(resources, 'app.asar');
  const plist = path.join(app, 'Contents/Info.plist');
  const integrity = JSON.parse(
    execFileSync('plutil', ['-extract', 'ElectronAsarIntegrity', 'json', '-o', '-', plist]),
  );
  const stale = 'Resources/default_app.asar' in integrity;
  delete integrity['Resources/default_app.asar'];
  assert.deepEqual(integrity, {
    'Resources/app.asar': {
      algorithm: 'SHA256',
      hash: createHash('sha256').update(asar.getRawHeader(archive).headerString).digest('hex'),
    },
  });
  if (stale)
    execFileSync('plutil', [
      '-replace',
      'ElectronAsarIntegrity',
      '-json',
      JSON.stringify(integrity),
      plist,
    ]);
  execFileSync('clang', [
    '-arch',
    'arm64',
    '-mmacosx-version-min=13.0',
    ...(probe ? ['-DPREVIEW_PROBE'] : []),
    'tools/preview/entry.c',
    '-F',
    path.join(app, 'Contents/Frameworks'),
    '-framework',
    'Electron Framework',
    '-Wl,-rpath,@executable_path/../Frameworks',
    '-o',
    path.join(app, 'Contents/MacOS', productName),
  ]);
  assert.equal(asar.extractFile(archive, 'electron/main.cjs').toString(), main);
  assert(
    asar.extractFile(archive, 'preview.cjs').equals(fs.readFileSync('tools/preview/preview.cjs')),
  );
  assert.equal(asar.listPackage(archive).includes('/probe.cjs'), probe);
  assert(!fs.existsSync(path.join(resources, 'app-update.yml')));
  assert(!fs.existsSync(path.join(resources, 'default_app.asar')));
  await signAsync({
    app,
    platform: 'darwin',
    type: 'distribution',
    identity: '-',
    identityValidation: false,
    preEmbedProvisioningProfile: false,
    preAutoEntitlements: false,
    ignore: (file) => mac.signIgnore.some((r) => new RegExp(r).test(file)),
    optionsForFile: () => ({
      hardenedRuntime: true,
      entitlements: path.resolve(mac.entitlements),
      timestamp: 'none',
    }),
  });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
  console.log(app);
}
stage().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
