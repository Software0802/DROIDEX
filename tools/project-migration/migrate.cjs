#!/usr/bin/env node
const {
  absolute, assertSeparate, assertUnique, check, copy, digest, exists, fs, hashFile, inventory, json,
  path, publish, within, writeJson,
} = require('./files.cjs');
const { pathMapper, targetRoot } = require('./paths.cjs');
const { migrateProfile } = require('./profile.cjs');
const { applyGit, packGit, verifyApplied } = require('./git-delta.cjs');

const MARKER = '.project-migration.json';
const SEAL = 'seal.json';
const VERSION = 1;

function pack(snapshot, specFile, destination) {
  snapshot = absolute(snapshot);
  assertSeparate(snapshot, destination);
  const spec = json(absolute(specFile));
  check(spec.version === VERSION && typeof spec.sourceVersion === 'string', 'Unsupported migration inventory version');
  check(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(spec.projectId), 'Expected one Project UUID');
  check(Object.hasOwn(spec, 'library') && Object.hasOwn(spec, 'history'), 'Declare the Library and history scope');
  assertUnique(Object.keys(spec.files));
  const { move, profile } = pathMapper(spec);
  let seal;
  publish(destination, (stage) => {
    const result = migrateProfile(snapshot, within(stage, 'profile'), spec, move);
    const git = packGit(snapshot, stage, spec.git, move);
    const report = { version: VERSION, targetProfile: profile, sourceVersion: spec.sourceVersion, result, git };
    writeJson(stage, SEAL, { ...report, files: inventory(stage) });
    seal = hashFile(within(stage, SEAL));
  });
  return { seal, bundle: absolute(destination) };
}

function verify(bundle, expected) {
  bundle = absolute(bundle);
  const seal = within(bundle, SEAL);
  check(digest.test(expected) && hashFile(seal) === expected, 'Bundle seal does not match the reviewed checksum');
  const manifest = json(seal);
  check(manifest.version === VERSION && Array.isArray(manifest.files), 'Unsupported bundle format');
  assertUnique(manifest.files.map(({ path }) => path));
  const sealed = new Map(manifest.files.map(({ path, sha256 }) => [path, sha256]));
  const directories = new Set();
  for (const name of sealed.keys()) {
    const parts = name.split('/');
    for (let depth = 1; depth < parts.length; depth++) directories.add(parts.slice(0, depth).join('/'));
  }
  const contents = inventory(bundle, '', { files: new Set([SEAL, ...sealed.keys()]), directories })
    .filter(({ path }) => path !== SEAL);
  check(contents.length === sealed.size && contents.every(({ path, sha256 }) => sealed.get(path) === sha256),
    'Bundle file is missing, damaged or unexpected');
  check(contents.every(({ path }) => path.startsWith('profile/') || path.startsWith('delta/')),
    'Unexpected bundle payload');
  return manifest;
}

function nativeTarget(value) {
  targetRoot(value);
  check(value.startsWith('/') === (process.platform !== 'win32'), 'Target belongs to a different operating system');
  return absolute(value);
}

function enable(bundle, expected) {
  const { targetProfile, result, files, git } = verify(bundle, expected);
  const target = nativeTarget(targetProfile);
  assertSeparate(bundle, target);
  if (git) {
    assertSeparate(git.target, target);
    // Activation never applies the Git delta implicitly.
    verifyApplied(bundle, expected, git);
  }
  publish(target, (stage) => {
    for (const entry of files) {
      if (entry.path.startsWith('profile/'))
        copy(within(bundle, entry.path), stage, entry.path.slice('profile/'.length), entry.sha256);
    }
    writeJson(stage, MARKER, { version: VERSION, projectId: result.projectId, seal: expected });
  });
  return { profile: target, projectId: result.projectId, paused: true };
}

function rollback(profile, archive, expected) {
  profile = nativeTarget(profile);
  archive = nativeTarget(archive);
  assertSeparate(profile, archive);
  const marker = json(within(profile, MARKER));
  check(marker.version === VERSION && digest.test(expected) && marker.seal === expected,
    'Profile does not match the migration receipt');
  check(path.dirname(profile) === path.dirname(archive), 'Use a new sibling directory on the same volume');
  const claim = archive + '.migration-claim';
  fs.mkdirSync(claim, { mode: 0o700 });
  try {
    check(!exists(archive), 'Rollback archive already exists');
    // A directory rename preserves changes added since activation and does not
    // read any newly created data. The archive stays on the Windows machine.
    fs.renameSync(profile, archive);
  } finally {
    fs.rmdirSync(claim);
  }
  return { parked: archive, projectId: marker.projectId };
}

function chats(profile, value, search) {
  const rows = json(within(absolute(profile), 'migration-history/chats.json'));
  if (!search) {
    const chat = rows.find(({ id }) => id === value);
    check(chat, 'Historical chat not found');
    return chat;
  }
  const query = value.normalize('NFC').toLowerCase();
  return rows.filter(({ title, messages = [] }) =>
    [title, ...messages.map(({ text }) => text)].some((text) => text.normalize('NFC').toLowerCase().includes(query)),
  ).map(({ id, title, cwd, updatedAt, messages }) => ({ id, title, cwd, updatedAt, transcript: Boolean(messages) }));
}

function run([command, ...args]) {
  check(args.every(Boolean), 'Empty command argument');
  if (command === 'pack' && args.length === 3) return pack(...args);
  if (command === 'verify' && args.length === 2) {
    const { targetProfile, sourceVersion, result, git } = verify(...args);
    return { targetProfile, sourceVersion, ...result, gitFiles: git?.entries.length ?? 0 };
  }
  if (command === 'apply-git' && args.length === 2) {
    const [bundle, seal] = args;
    return applyGit(bundle, seal, verify(bundle, seal).git);
  }
  if (command === 'enable' && args.length === 2) return enable(...args);
  if (command === 'rollback' && args.length === 3) return rollback(...args);
  if (command === 'chat' && args.length === 2) return chats(...args, false);
  if (command === 'search' && args.length === 2) return chats(...args, true);
  throw new Error(
    'Commands: pack SNAPSHOT INVENTORY NEW_BUNDLE | verify BUNDLE SEAL | apply-git BUNDLE SEAL | ' +
    'enable BUNDLE SEAL | rollback PROFILE NEW_SIBLING SEAL | search PROFILE QUERY | chat PROFILE ID',
  );
}

if (require.main === module) {
  try {
    process.stdout.write(JSON.stringify(run(process.argv.slice(2)), null, 2) + '\n');
  } catch (error) {
    // JSON.parse errors may quote private input. Show the fact of invalid JSON only.
    process.stderr.write(`Migration refused: ${error instanceof SyntaxError ? 'Invalid JSON' : error.message}\n`);
    process.exitCode = 1;
  }
}
