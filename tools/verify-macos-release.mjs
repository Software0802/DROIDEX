import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { extractFile, listPackage } from '@electron/asar';
import { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses';
import { parse as parseYaml } from 'yaml';
import updateChannel from '../electron/updateChannel.cjs';
import { readBridgeProtocolVersion } from './readBridgeProtocolVersion.mjs';
import { probeCanvasCompiler, verifyCanvasRuntime } from './verifyCanvasRuntime.mjs';

const releaseDirectory = resolve(process.argv[2] || 'release');
const previousReleasesDirectory = process.env.SPARKLE_PREVIOUS_RELEASES_DIR;
const writeChecksums = process.argv.includes('--write-checksums');
const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const appName = 'DROIDEX.app';
const { feedUrl, bundleId, readRelease, validChannel } = updateChannel;
const sparklePublicKey = process.env.SPARKLE_PUBLIC_KEY;
assert(process.argv.includes('--signed'), 'only signed, notarized fork builds can be released');
assert(
  validChannel(feedUrl('arm64'), sparklePublicKey, 'arm64'),
  'invalid fork SPARKLE_PUBLIC_KEY',
);
assert(/^[A-Z0-9]{10}$/.test(process.env.APPLE_TEAM_ID ?? ''), 'invalid APPLE_TEAM_ID');
const packagedRuntimeStartupTimeoutMs = 120_000;
const bridgeProtocolVersion = readBridgeProtocolVersion();

// Saved secrets depend on no other program being able to run code as this
// app. The fuse wire stores each switch as the character '0' (off) or '1' (on).
const lockedFuses = [
  [FuseV1Options.RunAsNode, '0'],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, '0'],
  [FuseV1Options.EnableNodeCliInspectArguments, '0'],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, '1'],
  [FuseV1Options.OnlyLoadAppFromAsar, '1'],
  [FuseV1Options.EnableCookieEncryption, '1'],
];

const architectures = [
  { name: 'x64', appPath: join(releaseDirectory, 'mac', appName), executableArch: 'x86_64' },
  {
    name: 'arm64',
    appPath: join(releaseDirectory, 'mac-arm64', appName),
    executableArch: 'arm64',
  },
];

const releaseAssetNames = [
  'droidex-x64.dmg',
  'droidex-x64.zip',
  'droidex-arm64.dmg',
  'droidex-arm64.zip',
  'appcast-x64.xml',
  'appcast-arm64.xml',
];

function fail(message) {
  throw new Error(`Release verification failed: ${message}`);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}

function runWithDiagnostics(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) fail(`${command} ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return `${result.stdout}${result.stderr}`;
}

function listFiles(root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path));
    else files.push(path);
  }
  return files;
}

function assertNoPrivateBuildFiles(paths, label) {
  const forbidden = paths.filter((path) =>
    /(^|\/)(\.env(?:\.|$)|\.git(?:\/|$)|\.npmrc$)|\.(?:cer|key|map|mobileprovision|pem|p8|p12)$/i.test(
      path,
    ),
  );
  assert(forbidden.length === 0, `${label} contains private build files: ${forbidden.join(', ')}`);
}

function assertNoPrivateContent(content, label) {
  const text = content.toString('utf8');
  for (const forbidden of [
    'github.com/droidex-anas/droid-maxxing',
    '/Users/anas/',
    '.codex/worktrees/',
  ]) {
    assert(!text.includes(forbidden), `${label} contains private path or repository metadata`);
  }
}

function hashFile(path, algorithm, encoding) {
  return createHash(algorithm).update(readFileSync(path)).digest(encoding);
}

function enclosureAttribute(enclosure, name) {
  return enclosure.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
}

function verifySparkleAppcast(architecture) {
  const appcastName = `appcast-${architecture}.xml`;
  const appcastPath = join(releaseDirectory, appcastName);
  const text = readFileSync(appcastPath, 'utf8');
  run('/usr/bin/xmllint', ['--nonet', '--noout', appcastPath]);
  const release = readRelease(text, sparklePublicKey, architecture);
  assert(release.version === packageJson.version, `${appcastName} version is stale`);
  const notes = readFileSync(`docs/releases/v${packageJson.version}.md`, 'utf8').trim();
  assert(notes && release.notes === notes, `${appcastName} has stale release notes`);

  const enclosures = text.match(/<enclosure\b[^>]*>/g) ?? [];
  assert(enclosures.length === 1, `${appcastName} needs one archive`);
  const [enclosure] = enclosures;
  const declaredLength = enclosureAttribute(enclosure, 'length');
  const archiveSignature = enclosureAttribute(enclosure, 'sparkle:edSignature');
  assert(
    archiveSignature && /^\d+$/.test(declaredLength ?? ''),
    `${appcastName} is missing its signed enclosure`,
  );
  const archiveName = `droidex-${architecture}.zip`;
  const archivePath = join(releaseDirectory, archiveName);
  assert(Number(declaredLength) === statSync(archivePath).size, `${appcastName} size is stale`);
  const rawPublicKey = Buffer.from(sparklePublicKey, 'base64');
  const publicKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawPublicKey]),
    format: 'der',
    type: 'spki',
  });
  assert(
    verify(null, readFileSync(archivePath), publicKey, Buffer.from(archiveSignature, 'base64')),
    `${archiveName} has an invalid EdDSA signature`,
  );

  assertNoPrivateContent(text, appcastName);
}

function verifyDeveloperIdApp(appPath, label) {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
  const assessment = runWithDiagnostics('/usr/sbin/spctl', [
    '--assess',
    '--type',
    'execute',
    '--verbose=2',
    appPath,
  ]);
  assert(assessment.includes('source=Notarized Developer ID'), `${label} is not notarized`);
  run('/usr/bin/xcrun', ['stapler', 'validate', appPath]);

  const expectedTeamId = process.env.APPLE_TEAM_ID;
  assert(expectedTeamId, 'APPLE_TEAM_ID is required for signed verification');
  const signature = runWithDiagnostics('/usr/bin/codesign', ['-dvv', appPath]);
  assert(
    signature.split('\n').includes(`TeamIdentifier=${expectedTeamId}`),
    `${label} uses the wrong Apple team`,
  );
  assert(
    signature.includes('Authority=Developer ID Application:'),
    `${label} is not signed for direct Developer ID distribution`,
  );
}

function verifyForkMetadata(appPath, architecture, label) {
  const plist = JSON.parse(
    run('/usr/bin/plutil', [
      '-convert',
      'json',
      '-o',
      '-',
      join(appPath, 'Contents', 'Info.plist'),
    ]),
  );
  const expected = {
    CFBundleIdentifier: bundleId,
    CFBundleVersion: packageJson.version,
    CFBundleShortVersionString: packageJson.version,
    SUFeedURL: feedUrl(architecture),
    SUPublicEDKey: sparklePublicKey,
    SUEnableAutomaticChecks: false,
    SUAllowsAutomaticUpdates: false,
    SUAutomaticallyUpdate: false,
    SUEnableSystemProfiling: false,
    SUVerifyUpdateBeforeExtraction: true,
    SURequireSignedFeed: true,
    SUSignedFeedFailureExpirationInterval: 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    assert(plist[key] === value, `${label} has the wrong ${key}`);
  }
}

// codesign puts a # before a requirement it derived itself, as for ad-hoc builds.
function designatedRequirement(signature) {
  return signature.match(/^(?:# )?designated => (.+)$/m)?.[1];
}

// macOS saves an app's designated requirement with each permission the user
// grants and checks every later build against it, so an update keeps the
// grants only while the requirement stays the same.
function verifyPermissionsCarryOver(appPath, architecture) {
  const readRequirement = (path) =>
    designatedRequirement(runWithDiagnostics('/usr/bin/codesign', ['-d', '-r-', path]));
  const requirement = readRequirement(appPath);
  assert(requirement, 'missing designated requirement');
  assert(
    previousReleasesDirectory,
    'SPARKLE_PREVIOUS_RELEASES_DIR is needed to compare the signature with earlier releases',
  );
  const tags = readdirSync(previousReleasesDirectory);
  for (const tag of tags) {
    const archive = join(previousReleasesDirectory, tag, `droidex-${architecture}.zip`);
    assert(existsSync(archive), `missing previous archive ${tag} (${architecture})`);
    const directory = mkdtempSync(join(tmpdir(), 'droidex-previous-'));
    try {
      run('/usr/bin/ditto', ['-x', '-k', archive, directory]);
      assert(
        readRequirement(join(directory, appName)) === requirement,
        `updating from ${tag} (${architecture}) would lose the user's macOS permissions: the designated requirement changed`,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    process.stdout.write(`${architecture}: macOS permissions carry over from ${tag}.\n`);
  }
}

async function verifyLockedRuntime(appPath, label) {
  const wire = await getCurrentFuseWire(appPath);
  for (const [option, state] of lockedFuses) {
    assert(
      String.fromCharCode(wire[option]) === state,
      `${label} leaves the Electron ${FuseV1Options[option]} switch in the wrong state`,
    );
  }
  assert(
    /[(,]runtime\)/.test(runWithDiagnostics('/usr/bin/codesign', ['-dv', appPath])),
    `${label} is not signed with the hardened runtime`,
  );
}

// Releases turn off ELECTRON_RUN_AS_NODE, which the runtime smokes need. They
// run on a copy of the app with only that switch turned back on: the same
// asar, sidecar, Canvas runtime and native modules, started as plain Node.
async function nodeRunnableCopy(appPath, name) {
  const folder = mkdtempSync(join(tmpdir(), `droidex-${name}-node-`));
  const copyPath = join(folder, appName);
  try {
    run('/usr/bin/ditto', [appPath, copyPath]);
    await flipFuses(copyPath, {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: true,
      [FuseV1Options.RunAsNode]: true,
    });
    // Rosetta translates an Intel app the first time it runs, which takes
    // GitHub's Mac about a minute. Done here, so the smokes time only the app.
    run(join(copyPath, 'Contents', 'MacOS', 'DROIDEX'), ['-e', '0'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  return copyPath;
}

async function verifyDistributedApp(appPath, architecture, label) {
  const executablePath = join(appPath, 'Contents', 'MacOS', 'DROIDEX');
  const asarPath = join(appPath, 'Contents', 'Resources', 'app.asar');
  const stagedAsarPath = join(architecture.appPath, 'Contents', 'Resources', 'app.asar');

  verifyDeveloperIdApp(appPath, label);
  verifyForkMetadata(appPath, architecture.name, label);
  await verifyLockedRuntime(appPath, label);
  assert(
    isBuiltFor(architecture.executableArch, executablePath),
    `${label} has the wrong executable architecture`,
  );
  assert(
    hashFile(asarPath, 'sha256', 'hex') === hashFile(stagedAsarPath, 'sha256', 'hex'),
    `${label} does not contain the verified staged application`,
  );
}

// Without -b, file also prints the path, and that can name an architecture itself.
function isBuiltFor(architecture, path) {
  return statSync(path).isFile() && run('/usr/bin/file', ['-b', path]).includes(architecture);
}

function verifySimulatorTracer(resourcesPath) {
  const folder = join(resourcesPath, 'app.asar.unpacked/electron/dist/simulator-trace');
  const tracer = join(folder, 'simulator-trace');
  const listener = join(folder, 'listener.dylib');
  assert(isBuiltFor('arm64', tracer), 'the simulator tracer has the wrong architecture');
  for (const architecture of ['arm64', 'x86_64'])
    assert(
      run('/usr/bin/xcrun', ['vtool', '-arch', architecture, '-show-build', listener]).includes(
        'IOSSIMULATOR',
      ),
      `the simulator listener is not built for ${architecture} simulators`,
    );
  for (const path of [tracer, listener])
    run('/usr/bin/codesign', ['--verify', '--strict', path]);
}

async function smokePackagedRuntime(architecture) {
  const { appPath, name } = architecture;
  const executablePath = join(appPath, 'Contents', 'MacOS', 'DROIDEX');
  const resourcesPath = join(appPath, 'Contents', 'Resources');
  const asarPath = join(resourcesPath, 'app.asar');
  const sidecarPath = join(resourcesPath, 'sidecar', 'dist', 'sidecar.mjs');
  const temporaryHome = mkdtempSync(join(tmpdir(), `droidex-${name}-runtime-`));
  const databasePath = join(temporaryHome, '.factory', 'droidex', 'session-index.sqlite');
  const bridgeToken = 'release-verifier-bridge-token';
  // Rosetta runs the Intel app so slowly on GitHub's Mac that closing can pass the
  // sidecar's own eight second limit. The native app proves a clean shutdown.
  const needsCleanExit = name === process.arch;
  const child = spawn(executablePath, [sidecarPath], {
    env: {
      ...process.env,
      HOME: temporaryHome,
      DROIDEX_USER_DATA_DIR: join(temporaryHome, 'Library', 'Application Support', 'DROIDEX'),
      DROIDEX_HISTORY_DIR: join(temporaryHome, '.factory', 'droidex'),
      DROID_PATH: '/usr/bin/false',
      CLAUDE_PATH: '/usr/bin/false',
      CODEX_PATH: '/usr/bin/false',
      CLAUDE_CONFIG_DIR: join(temporaryHome, '.claude'),
      CODEX_HOME: join(temporaryHome, '.codex'),
      FACTORY_API_KEY: '',
      ELECTRON_RUN_AS_NODE: '1',
      BRIDGE_PORT: '0',
      BRIDGE_TOKEN: bridgeToken,
      CANVAS_ASSET_SECRET: 'release-verifier-canvas-asset-secret',
      BRIDGE_EXIT_ON_STDIN_CLOSE: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let bridge;

  try {
    await new Promise((resolveReady, rejectReady) => {
      let output = '';
      let errorOutput = '';
      let isReady = false;
      let didTimeout = false;
      const timeout = setTimeout(() => {
        didTimeout = true;
        child.kill('SIGKILL');
      }, packagedRuntimeStartupTimeoutMs);
      const rejectStartup = (error) => {
        clearTimeout(timeout);
        rejectReady(error);
      };

      child.stdout.on('data', (chunk) => {
        output += chunk.toString('utf8');
        const port = output.match(/(?:^|\n)SIDECAR_READY (\d+)(?:\n|$)/)?.[1];
        if (bridge || !port) return;
        bridge = new globalThis.WebSocket(
          `ws://127.0.0.1:${port}/?token=${bridgeToken}&bridgeProtocol=${bridgeProtocolVersion}`,
        );
        bridge.addEventListener('open', () => {
          bridge.send(JSON.stringify({ type: 'sessions.list' }));
        });
        bridge.addEventListener('message', ({ data }) => {
          let message;
          try {
            message = JSON.parse(data);
          } catch {
            rejectStartup(new Error(`${name} packaged bridge sent invalid JSON`));
            return;
          }
          if (message?.type === 'error') {
            rejectStartup(new Error(`${name} packaged bridge error: ${message.message}`));
            return;
          }
          if (
            isReady ||
            message?.type !== 'events.batch' ||
            !Array.isArray(message.events) ||
            !message.events.some((entry) => entry?.event?.type === 'sessions.list')
          )
            return;
          // The list is emitted only after session history boot reconciliation.
          isReady = true;
          bridge.close();
          child.stdin.end();
        });
        bridge.addEventListener('error', () => {
          rejectStartup(new Error(`${name} packaged bridge connection failed`));
        });
        bridge.addEventListener('close', () => {
          if (!isReady)
            rejectStartup(new Error(`${name} packaged bridge closed before sessions.list`));
        });
      });
      child.stderr.on('data', (chunk) => {
        errorOutput += chunk.toString('utf8');
      });
      child.once('error', rejectStartup);
      child.once('exit', (code, signal) => {
        clearTimeout(timeout);
        if (didTimeout) {
          rejectReady(
            new Error(
              `${name} packaged sidecar timed out after ${String(packagedRuntimeStartupTimeoutMs)}ms: ${errorOutput}`,
            ),
          );
          return;
        }
        if (!isReady || (needsCleanExit && code !== 0)) {
          rejectReady(
            new Error(
              `${name} packaged sidecar exited before a clean shutdown (code=${String(code)}, signal=${String(signal)}): ${errorOutput}`,
            ),
          );
          return;
        }
        resolveReady();
      });
    });

    assert(statSync(databasePath).isFile(), `${name} sidecar did not create the canonical SQLite index`);
    const sqliteResult = run(
      executablePath,
      [
        '-e',
        `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(databasePath)}, { readOnly: true }); const version = db.prepare('PRAGMA user_version').get().user_version; const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map((row) => row.name); console.log(JSON.stringify({ version, tables })); db.close();`,
      ],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
    ).trim();
    const sqliteState = JSON.parse(sqliteResult);
    assert(sqliteState.version === 5, `${name} SQLite schema version is not canonical`);
    assert(sqliteState.tables.includes('app_sessions'), `${name} SQLite app_sessions table is missing`);
    assert(sqliteState.tables.includes('child_sessions'), `${name} SQLite child_sessions table is missing`);

    const nativeDependencyResult = run(
      executablePath,
      [
        '-e',
        `const { createRequire } = require('node:module'); const appRequire = createRequire(${JSON.stringify(join(asarPath, 'package.json'))}); const pty = appRequire('node-pty'); const child = pty.spawn('/usr/bin/true', [], { name: 'xterm-color', cols: 80, rows: 24, cwd: '/tmp', env: { PATH: '/usr/bin:/bin' } }); const timeout = setTimeout(() => process.exit(2), 5000); child.onExit(({ exitCode }) => { clearTimeout(timeout); console.log(exitCode); });`,
      ],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
    ).trim();
    assert(nativeDependencyResult === '0', `${name} packaged node-pty failed to spawn`);
  } finally {
    bridge?.close();
    if (!child.killed && child.exitCode === null) child.kill('SIGKILL');
    rmSync(temporaryHome, { recursive: true, force: true });
  }
}

for (const assetName of releaseAssetNames) {
  assert(statSync(join(releaseDirectory, assetName)).isFile(), `missing ${assetName}`);
}
assertNoPrivateBuildFiles(releaseAssetNames, 'release assets');
for (const { name } of architectures) verifySparkleAppcast(name);

for (const architecture of architectures) {
  const { appPath, executableArch, name } = architecture;
  assert(statSync(appPath).isDirectory(), `missing ${name} app bundle`);

  const resourcesPath = join(appPath, 'Contents', 'Resources');
  const asarPath = join(resourcesPath, 'app.asar');
  const sidecarPath = join(resourcesPath, 'sidecar', 'dist', 'sidecar.mjs');
  const executablePath = join(appPath, 'Contents', 'MacOS', 'DROIDEX');
  const sparkleFrameworkPath = join(appPath, 'Contents', 'Frameworks', 'Sparkle.framework');
  const sparkleAddonPath = join(
    resourcesPath,
    'app.asar.unpacked',
    'node_modules',
    '@droidex',
    'sparkle-updater',
    'build',
    'Release',
    'sparkle_updater.node',
  );
  const updateConfig = join(resourcesPath, 'app-update.yml');
  if (existsSync(updateConfig)) {
    const config = parseYaml(readFileSync(updateConfig, 'utf8'));
    assert(
      config.provider === 'github' && config.owner === 'Software0802' && config.repo === 'DROIDEX',
      `${name} updater repository is wrong`,
    );
  }
  assert(statSync(sidecarPath).isFile(), `${name} sidecar bundle is missing`);
  assert(
    isBuiltFor(executableArch, join(resourcesPath, 'agent-desktop', 'agent-desktop')),
    `${name} computer use binary has the wrong architecture`,
  );
  for (const file of ['native/serve-sim-native.node', 'simduo/serve-sim-duo-hid'])
    assert(
      isBuiltFor(executableArch, join(resourcesPath, 'simulator-engine', file)),
      `${name} simulator engine has the wrong architecture: ${file}`,
    );
  verifyCanvasRuntime(join(resourcesPath, 'sidecar', 'canvas-runtime'), name);
  assert(statSync(sparkleFrameworkPath).isDirectory(), `${name} Sparkle framework is missing`);
  assert(statSync(sparkleAddonPath).isFile(), `${name} Sparkle native bridge is missing`);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', sparkleFrameworkPath]);
  // Simulators need Apple silicon.
  if (name === 'arm64') verifySimulatorTracer(resourcesPath);

  const asarEntries = listPackage(asarPath);
  assertNoPrivateBuildFiles(asarEntries, `${name} app.asar`);
  assertNoPrivateContent(readFileSync(asarPath), `${name} app.asar`);
  assertNoPrivateContent(readFileSync(sidecarPath), `${name} sidecar`);
  const packagedMetadata = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'));
  assert(packagedMetadata.name === 'droidex', `${name} package identity is stale`);
  assert(packagedMetadata.version === packageJson.version, `${name} package version is stale`);
  assert(packagedMetadata.updateInstallMode === 'sparkle', `${name} must use Sparkle`);
  assert(packagedMetadata.sparklePublicKey === sparklePublicKey, `${name} has a stale update key`);
  assert(packagedMetadata.sparkleFeedUrl === feedUrl(name), `${name} has a stale feed`);
  assert(
    !packagedMetadata.sentryDsn && !packagedMetadata.posthog?.projectKey,
    `${name} contains unexpected telemetry configuration`,
  );

  assert(
    isBuiltFor(executableArch, executablePath),
    `${name} app has the wrong executable architecture`,
  );
  assert(
    isBuiltFor(executableArch, sparkleAddonPath),
    `${name} Sparkle bridge has the wrong architecture`,
  );

  const infoPlist = join(appPath, 'Contents', 'Info.plist');
  for (const key of [
    'NSDesktopFolderUsageDescription',
    'NSDocumentsFolderUsageDescription',
    'NSDownloadsFolderUsageDescription',
  ]) {
    assert(
      run('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, infoPlist]).includes('choose'),
      `${name} is missing ${key}`,
    );
  }
  verifyForkMetadata(appPath, name, `${name} staged app`);
  verifyDeveloperIdApp(appPath, `${name} staged app`);
  await verifyLockedRuntime(appPath, `${name} staged app`);
  verifyPermissionsCarryOver(appPath, name);
}

for (const architecture of architectures) {
  const copyPath = await nodeRunnableCopy(architecture.appPath, architecture.name);
  try {
    await smokePackagedRuntime({ ...architecture, appPath: copyPath });
    process.stdout.write(probeCanvasCompiler(copyPath, architecture.name));
  } finally {
    rmSync(dirname(copyPath), { recursive: true, force: true });
  }
}

for (const architecture of architectures) {
  const dmgPath = join(releaseDirectory, `droidex-${architecture.name}.dmg`);
  run('/usr/bin/hdiutil', ['verify', dmgPath]);

  const extractionDirectory = mkdtempSync(join(tmpdir(), `droidex-${architecture.name}-`));
  const mountDirectory = mkdtempSync(join(tmpdir(), `droidex-${architecture.name}-mount-`));
  try {
    run('/usr/bin/ditto', [
      '-x',
      '-k',
      join(releaseDirectory, `droidex-${architecture.name}.zip`),
      extractionDirectory,
    ]);
    await verifyDistributedApp(
      join(extractionDirectory, appName),
      architecture,
      `${architecture.name} updater ZIP app`,
    );

    run('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-mountpoint',
      mountDirectory,
      dmgPath,
    ]);
    try {
      await verifyDistributedApp(
        join(mountDirectory, appName),
        architecture,
        `${architecture.name} DMG app`,
      );
      assert(
        statSync(join(mountDirectory, '.background.tiff')).isFile(),
        `${architecture.name} DMG installer background is missing`,
      );
      assert(
        run('/usr/bin/readlink', [join(mountDirectory, 'Applications')]).trim() === '/Applications',
        `${architecture.name} DMG Applications link is wrong`,
      );
      assert(
        run('/usr/bin/readlink', [join(mountDirectory, 'Open Privacy & Security')]).trim() ===
          '/System/Library/PreferencePanes/Security.prefPane',
        `${architecture.name} DMG Privacy & Security shortcut is wrong`,
      );
    } finally {
      run('/usr/bin/hdiutil', ['detach', mountDirectory]);
    }
  } finally {
    rmSync(extractionDirectory, { recursive: true, force: true });
    rmSync(mountDirectory, { recursive: true, force: true });
  }
}

const appFiles = architectures.flatMap(({ appPath }) =>
  listFiles(appPath).map((path) => relative(releaseDirectory, path)),
);
assertNoPrivateBuildFiles(appFiles, 'app bundles');

if (writeChecksums) {
  const { GITHUB_SHA, GITHUB_RUN_ID } = process.env;
  assert(
    /^[0-9a-f]{40}$/.test(GITHUB_SHA ?? '') &&
      run('git', ['rev-parse', 'HEAD']).trim() === GITHUB_SHA,
    'wrong build SHA',
  );
  assert(/^[1-9][0-9]*$/.test(GITHUB_RUN_ID ?? ''), 'missing candidate run ID');
  const source = `Software0802/DROIDEX ${GITHUB_SHA} ${packageJson.version} ${packageJson.version} ${GITHUB_RUN_ID}\n`;
  writeFileSync(join(releaseDirectory, 'SOURCE'), source);
  const lines = [...releaseAssetNames, 'SOURCE'].map(
    (name) => `${hashFile(join(releaseDirectory, name), 'sha256', 'hex')}  ${name}`,
  );
  writeFileSync(join(releaseDirectory, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}

console.log(`Verified DROIDEX ${packageJson.version} macOS release.`);
