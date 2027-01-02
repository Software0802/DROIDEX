import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { droidexUserDataDir } from '../droidexPaths.js';
import {
  acquireDedicatedRootLock,
  allocateDedicatedDirectory,
  assertDirectoryWithinRoot,
  assertRegularFileWithin,
  candidateDirectoryName,
  dedicatedBotsRoot,
  dedicatedProjectsRoot,
  DedicatedRootLockError,
  directoryCollisionKey,
  displayDedicatedPath,
  isDevProfileDir,
  isWindowsReservedName,
  MigrationInterruptedError,
  migrationStatePath,
  recoverPendingRename,
  renameDedicatedDirectory,
  resolveDedicatedRoot,
  sanitizeDirectoryBase,
  shortEntityId,
  StagedMigrator,
  verifyOwnerMarker,
  writeOwnerMarker,
  type MigrationStage,
  type StagedMigrationDriver,
} from './index.js';

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

test('resolveDedicatedRoot isolates prod, dev, custom, Windows, and explicit overrides', async (t) => {
  const home = await tempDir('droidex-root-test-');
  t.after(() => rm(home, { recursive: true, force: true }));

  const prod = resolveDedicatedRoot({
    home,
    platform: 'darwin',
    env: {},
    profileDir: join(home, 'Library', 'Application Support', 'DROIDEX'),
  });
  assert.equal(prod.channel, 'prod');
  assert.equal(prod.root, join(home, '.droidex'));
  assert.equal(
    dedicatedBotsRoot({ home, platform: 'darwin', env: {}, profileDir: prod.profileDir }),
    join(home, '.droidex', 'bot'),
  );
  assert.equal(
    dedicatedProjectsRoot({ home, platform: 'darwin', env: {}, profileDir: prod.profileDir }),
    join(home, '.droidex', 'project'),
  );

  // A sidecar started without a profile must agree with the guards, which pass
  // none. Its default folder is not the platform's own one outside macOS.
  assert.equal(
    resolveDedicatedRoot({ profileDir: droidexUserDataDir() }).root,
    resolveDedicatedRoot().root,
  );

  const dev = resolveDedicatedRoot({
    home,
    platform: 'darwin',
    env: {},
    profileDir: join(home, 'Library', 'Application Support', 'DROIDEX Dev'),
  });
  assert.equal(dev.channel, 'dev');
  assert.equal(dev.root, join(home, '.droidex', 'profiles', 'dev'));
  assert.equal(
    dedicatedBotsRoot({ home, platform: 'darwin', env: {}, profileDir: dev.profileDir }),
    join(home, '.droidex', 'profiles', 'dev', 'bot'),
  );
  assert.equal(
    dedicatedProjectsRoot({ home, platform: 'darwin', env: {}, profileDir: dev.profileDir }),
    join(home, '.droidex', 'profiles', 'dev', 'project'),
  );

  const customProfile = join(home, 'isolated-profile');
  const custom = resolveDedicatedRoot({
    home,
    platform: 'darwin',
    env: { DROIDEX_USER_DATA_DIR: customProfile },
  });
  assert.equal(custom.channel, 'custom');
  assert.equal(custom.root, join(customProfile, 'dedicated'));

  const explicitRoot = join(home, 'custom-data-root');
  const override = resolveDedicatedRoot({
    home,
    platform: 'darwin',
    env: { DROIDEX_DATA_ROOT: explicitRoot, DROIDEX_PROFILE_CHANNEL: 'dev' },
    profileDir: customProfile,
  });
  assert.equal(override.channel, 'dev');
  assert.equal(override.root, explicitRoot);

  assert.throws(
    () =>
      resolveDedicatedRoot({
        home,
        platform: 'darwin',
        env: { DROIDEX_DATA_ROOT: 'relative/path' },
        profileDir: customProfile,
      }),
    /absolute path/,
  );

  // Cross-platform Windows profile path resolution
  const winHome = 'C:\\Users\\tester';
  assert.equal(isDevProfileDir('C:\\Users\\tester\\AppData\\Roaming\\DROIDEX Dev'), true);
  assert.equal(isDevProfileDir('C:\\Users\\tester\\AppData\\Roaming\\DROIDEX'), false);
  const winProd = resolveDedicatedRoot({
    home: winHome,
    platform: 'win32',
    env: { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming' },
    instanceId: '11111111-1111-4111-8111-111111111111',
  });
  assert.equal(winProd.channel, 'prod');
  assert.equal(winProd.root, 'C:\\Users\\tester\\.droidex');
  assert.equal(
    dedicatedProjectsRoot({
      home: winHome,
      platform: 'win32',
      env: { APPDATA: 'C:\\Users\\tester\\AppData\\Roaming', DROIDEX_PROFILE_CHANNEL: 'dev' },
      instanceId: '22222222-2222-4222-8222-222222222222',
    }),
    'C:\\Users\\tester\\.droidex\\profiles\\dev\\project',
  );

  assert.equal(
    displayDedicatedPath(join(home, '.droidex', 'bot', '发布助手'), home),
    '~/.droidex/bot/发布助手',
  );
});

test('naming preserves Chinese and spaces while enforcing Windows limits, reserved names, and length caps', () => {
  const id = 'a1b2c3d4-e5f6-4789-abcd-1234567890ef';

  // Chinese and spaces preserved cleanly
  assert.equal(candidateDirectoryName('发布核对员', id, { fallbackPrefix: 'bot' }), '发布核对员');
  assert.equal(
    candidateDirectoryName('My Release Bot', id, { fallbackPrefix: 'bot' }),
    'My Release Bot',
  );
  assert.equal(
    candidateDirectoryName('发布 助手  v2', id, { fallbackPrefix: 'bot' }),
    '发布 助手 v2',
  );

  // Unicode NFC equivalence
  const nfc = 'Cafe\u00e9';
  const nfd = 'Cafee\u0301';
  assert.equal(directoryCollisionKey(nfc), directoryCollisionKey(nfd));

  // Windows reserved device names (bare, lowercase, with extensions, trailing dots/spaces)
  for (const reserved of [
    'CON',
    'prn',
    'AUX',
    'nul',
    'COM1',
    'com9',
    'LPT1',
    'lpt9',
    'CON.txt',
    'nul.json ',
    'LPT3...',
  ]) {
    assert.equal(isWindowsReservedName(reserved), true, reserved);
    const segment = candidateDirectoryName(reserved, id, { fallbackPrefix: 'bot' });
    assert.equal(isWindowsReservedName(segment), false, `sanitized ${reserved} -> ${segment}`);
    assert.match(segment, new RegExp(`--${shortEntityId(id, 8)}$`));
  }

  // Illegal Windows/POSIX chars, control chars, leading dots, trailing dots/spaces
  const messy = candidateDirectoryName('..bad<>:"/\\|?*\u0001name...  ', id, {
    fallbackPrefix: 'bot',
  });
  assert.equal(/[<>:"/\\|?*]/.test(messy), false);
  assert.equal(
    [...messy].some((ch) => {
      const code = ch.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    }),
    false,
  );
  assert.equal(messy.startsWith('.'), false);
  assert.equal(/[\s.]$/.test(messy), false);

  // Blank or punctuation-only names fall back with short ID
  assert.equal(
    candidateDirectoryName('   ...///   ', id, { fallbackPrefix: 'project' }),
    `project--${shortEntityId(id, 8)}`,
  );
  assert.equal(sanitizeDirectoryBase('...', 'bot').forceSuffix, true);

  // Path length cap leaves room for nested files and preserves short-ID suffix
  const longRoot = 'C:\\Users\\verylongusername\\AppData\\Local\\.droidex\\profiles\\dev\\bot';
  const longName = '超长中文名称'.repeat(30);
  const capped = candidateDirectoryName(longName, id, {
    fallbackPrefix: 'bot',
    forceSuffix: true,
    rootPath: longRoot,
  });
  assert.ok(capped.endsWith(`--${shortEntityId(id, 8)}`));
  assert.ok(Buffer.byteLength(capped, 'utf8') <= 120);
  assert.ok(longRoot.length + 1 + capped.length + 120 <= 260);
});

test('allocateDedicatedDirectory and renameDedicatedDirectory never take over existing folders and handle case-only recovery', async (t) => {
  const nsRoot = await tempDir('droidex-naming-');
  t.after(() => rm(nsRoot, { recursive: true, force: true }));

  // Pre-existing folders (empty, non-empty, regular file) must NEVER be taken over.
  const emptyPreexisting = join(nsRoot, 'Scout');
  const nonEmptyPreexisting = join(nsRoot, '发布助手');
  await mkdir(emptyPreexisting);
  await mkdir(nonEmptyPreexisting);
  await writeFile(join(nonEmptyPreexisting, 'user-note.txt'), 'keep me');

  const bot1Id = '11111111-aaaa-4111-8111-111111111111';
  const bot2Id = '22222222-bbbb-4222-8222-222222222222';

  const a1 = await allocateDedicatedDirectory(nsRoot, 'Scout', bot1Id, { fallbackPrefix: 'bot' });
  assert.equal(a1.segment, `Scout--${shortEntityId(bot1Id, 8)}`);
  assert.equal(existsSync(emptyPreexisting), true);

  const a2 = await allocateDedicatedDirectory(nsRoot, '发布助手', bot2Id, {
    fallbackPrefix: 'bot',
  });
  assert.equal(a2.segment, `发布助手--${shortEntityId(bot2Id, 8)}`);
  assert.equal(await readFile(join(nonEmptyPreexisting, 'user-note.txt'), 'utf8'), 'keep me');

  // Duplicate name when no pre-existing folder exists: first gets bare name, second gets short ID.
  const bot3Id = '33333333-cccc-4333-8333-333333333333';
  const bot4Id = '44444444-dddd-4444-8444-444444444444';
  const a3 = await allocateDedicatedDirectory(nsRoot, 'Alpha Bot', bot3Id, {
    fallbackPrefix: 'bot',
  });
  const a4 = await allocateDedicatedDirectory(nsRoot, 'alpha bot', bot4Id, {
    fallbackPrefix: 'bot',
  });
  assert.equal(a3.segment, 'Alpha Bot');
  assert.equal(a4.segment, `alpha bot--${shortEntityId(bot4Id, 8)}`);

  // Rename into an existing empty folder must NOT replace it on macOS/POSIX — appends short ID instead!
  await writeFile(join(a3.fullPath, 'marker.txt'), 'bot3-data');
  const collidedRename = await renameDedicatedDirectory(nsRoot, a3.segment, 'Scout', bot3Id, {
    fallbackPrefix: 'bot',
  });
  assert.equal(collidedRename.changed, true);
  assert.equal(collidedRename.segment, `Scout--${shortEntityId(bot3Id, 8)}`);
  assert.equal(existsSync(emptyPreexisting), true);
  assert.equal(await readFile(join(collidedRename.fullPath, 'marker.txt'), 'utf8'), 'bot3-data');

  // Case-only rename completes via two-step hop cleanly
  const cleanDir = await allocateDedicatedDirectory(
    nsRoot,
    'mybot',
    '55555555-eeee-4555-8555-555555555555',
    {
      fallbackPrefix: 'bot',
    },
  );
  await writeFile(join(cleanDir.fullPath, 'data.txt'), 'case-test');
  const caseRenamed = await renameDedicatedDirectory(
    nsRoot,
    cleanDir.segment,
    'MyBot',
    '55555555-eeee-4555-8555-555555555555',
    { fallbackPrefix: 'bot' },
  );
  assert.equal(caseRenamed.changed, true);
  assert.equal(caseRenamed.segment, 'MyBot');
  assert.equal(await readFile(join(caseRenamed.fullPath, 'data.txt'), 'utf8'), 'case-test');

  // Simulated crash mid case-only rename recovers cleanly on next startup
  const tempSegment = '.rename-55555555-deadbeef';
  const crashTarget = 'CrashTarget';
  await mkdir(join(nsRoot, tempSegment));
  await writeFile(join(nsRoot, tempSegment, 'state.txt'), 'mid-hop');
  await writeFile(
    join(nsRoot, '.rename-intent.json'),
    JSON.stringify({
      version: 1,
      entityId: '55555555-eeee-4555-8555-555555555555',
      fromSegment: 'crashtarget',
      tempSegment,
      toSegment: crashTarget,
      createdAt: Date.now(),
    }),
  );
  const recovered = await recoverPendingRename(nsRoot);
  assert.deepEqual(recovered, {
    entityId: '55555555-eeee-4555-8555-555555555555',
    segment: crashTarget,
  });
  assert.equal(existsSync(join(nsRoot, '.rename-intent.json')), false);
  assert.equal(await readFile(join(nsRoot, crashTarget, 'state.txt'), 'utf8'), 'mid-hop');
});

test('validate rejects symlinks and foreign owner markers', async (t) => {
  const base = await tempDir('droidex-validate-');
  t.after(() => rm(base, { recursive: true, force: true }));

  const root = join(base, 'bots');
  const outside = join(base, 'outside');
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  const entityDir = join(root, 'BotA');
  await mkdir(join(entityDir, '.state'), { recursive: true });

  await writeOwnerMarker(entityDir, join('.state', 'owner.json'), {
    kind: 'bot',
    id: 'bot-a',
    instanceId: 'inst-1',
    channel: 'prod',
  });
  await assertDirectoryWithinRoot(entityDir, root);
  await assertRegularFileWithin(join(entityDir, '.state', 'owner.json'), entityDir);
  await verifyOwnerMarker(entityDir, join('.state', 'owner.json'), {
    kind: 'bot',
    id: 'bot-a',
    channel: 'prod',
    instanceId: 'inst-1',
  });

  // Wrong owner / wrong channel / wrong instance rejected
  await assert.rejects(
    verifyOwnerMarker(entityDir, join('.state', 'owner.json'), { kind: 'bot', id: 'bot-b' }),
    /belongs to bot:bot-a/,
  );
  await assert.rejects(
    verifyOwnerMarker(entityDir, join('.state', 'owner.json'), {
      kind: 'bot',
      id: 'bot-a',
      channel: 'dev',
    }),
    /belongs to channel/,
  );

  // Symlinked / junction entity directory rejected
  const linkedBot = join(root, 'LinkedBot');
  await symlink(outside, linkedBot, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(assertDirectoryWithinRoot(linkedBot, root), /symlink|junction/i);

  // Symlinked file inside entity directory rejected (skip only if unprivileged Windows refuses file symlinks)
  await writeFile(join(outside, 'secret.txt'), 'secret');
  let createdFileLink = false;
  try {
    await symlink(join(outside, 'secret.txt'), join(entityDir, 'escaped.txt'));
    createdFileLink = true;
  } catch (error) {
    if (
      !(
        process.platform === 'win32' &&
        error instanceof Error &&
        'code' in error &&
        error.code === 'EPERM'
      )
    ) {
      throw error;
    }
  }
  if (createdFileLink) {
    await assert.rejects(
      assertRegularFileWithin(join(entityDir, 'escaped.txt'), entityDir),
      /symlink/i,
    );
  }
});

test('acquireDedicatedRootLock enforces single writer, channel binding, stale dead-PID recovery, and prod/dev concurrency', async (t) => {
  const home = await tempDir('droidex-lock-');
  t.after(() => rm(home, { recursive: true, force: true }));

  const prodProfile = join(home, 'Library', 'Application Support', 'DROIDEX');
  const devProfile = join(home, 'Library', 'Application Support', 'DROIDEX Dev');
  const prodRes = resolveDedicatedRoot({
    home,
    platform: 'darwin',
    env: {},
    profileDir: prodProfile,
  });
  const devRes = resolveDedicatedRoot({
    home,
    platform: 'darwin',
    env: {},
    profileDir: devProfile,
  });

  // Prod and Dev acquire locks simultaneously without interfering.
  const prodLease = await acquireDedicatedRootLock(prodRes);
  const devLease = await acquireDedicatedRootLock(devRes);
  t.after(async () => {
    await prodLease.release();
    await devLease.release();
  });

  // Second concurrent writer on Prod is refused.
  await assert.rejects(
    acquireDedicatedRootLock(prodRes),
    (err: unknown) => err instanceof DedicatedRootLockError && err.code === 'locked',
  );

  // Release Prod, then a foreign profile/channel trying to open the Prod root is refused.
  await prodLease.release();
  await assert.rejects(
    acquireDedicatedRootLock({
      root: prodRes.root,
      channel: 'dev',
      profileDir: devProfile,
      instanceId: devRes.instanceId,
    }),
    (err: unknown) => err instanceof DedicatedRootLockError && err.code === 'foreign-profile',
  );

  // Dead PID stale lock is recovered automatically.
  await writeFile(
    join(prodRes.root, '.writer.lock'),
    JSON.stringify({
      version: 1,
      pid: 999999,
      nonce: 'dead-nonce',
      instanceId: prodRes.instanceId,
      channel: 'prod',
      profileDir: prodRes.profileDir,
      acquiredAt: Date.now() - 60_000,
    }),
  );
  const recoveredLease = await acquireDedicatedRootLock(prodRes);
  await recoveredLease.release();

  // Symlinked / junction dedicated root is refused.
  const realTarget = join(home, 'real-dir');
  const linkRoot = join(home, 'link-root');
  await mkdir(realTarget);
  await symlink(realTarget, linkRoot, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(
    acquireDedicatedRootLock({
      root: linkRoot,
      channel: 'custom',
      profileDir: join(home, 'p3'),
      instanceId: '33333333-3333-4333-8333-333333333333',
    }),
    (err: unknown) => err instanceof DedicatedRootLockError && err.code === 'unsafe-root',
  );
});

test('StagedMigrator is reusable for B4 project namespace: resumes every stage and rolls back cleanly on fault', async (t) => {
  const base = await tempDir('droidex-project-migrator-');
  t.after(() => rm(base, { recursive: true, force: true }));

  const legacyFile = join(base, 'legacy', 'FirstMateMemory.md');
  const dedicatedRoot = join(base, 'dedicated');
  const targetFile = join(dedicatedRoot, 'project', '我的项目', 'FirstMateMemory.md');
  await mkdir(join(base, 'legacy'), { recursive: true });
  await writeFile(legacyFile, '# Project Memory\n- Rule 1\n', 'utf8');

  interface ProjectPlan {
    sourcePath: string;
    targetPath: string;
  }

  const makeDriver = (): StagedMigrationDriver<ProjectPlan> => ({
    namespace: 'project',
    async preflight() {
      if (!existsSync(legacyFile)) return { needed: false };
      return { needed: true, plan: { sourcePath: legacyFile, targetPath: targetFile } };
    },
    async backup(plan, backupDir) {
      await writeFile(
        join(backupDir, 'FirstMateMemory.md'),
        await readFile(plan.sourcePath, 'utf8'),
      );
    },
    async stage(plan, stagingDir) {
      await writeFile(
        join(stagingDir, 'FirstMateMemory.md'),
        await readFile(plan.sourcePath, 'utf8'),
      );
    },
    async verify(_plan, stagingDir, backupDir) {
      const staged = await readFile(join(stagingDir, 'FirstMateMemory.md'), 'utf8');
      const backed = await readFile(join(backupDir, 'FirstMateMemory.md'), 'utf8');
      assert.equal(staged, backed);
    },
    async commit(plan, stagingDir, committed, markCommitted) {
      if (!committed.has('project:demo')) {
        await mkdir(join(dedicatedRoot, 'project', '我的项目'), { recursive: true });
        await writeFile(
          plan.targetPath,
          await readFile(join(stagingDir, 'FirstMateMemory.md'), 'utf8'),
        );
        await markCommitted('project:demo');
      }
    },
    async retireSource(plan) {
      await rm(plan.sourcePath, { force: true });
    },
    async rollback({ plan, backupDir }) {
      if (plan && backupDir && existsSync(join(backupDir, 'FirstMateMemory.md'))) {
        await mkdir(join(base, 'legacy'), { recursive: true });
        await writeFile(
          plan.sourcePath,
          await readFile(join(backupDir, 'FirstMateMemory.md'), 'utf8'),
        );
      }
      if (plan) await rm(plan.targetPath, { force: true });
    },
  });

  // Interrupt before every active stage in sequence and verify auto-resume finishes cleanly.
  const stages: MigrationStage[] = [
    'preflight',
    'backup',
    'stage',
    'verify',
    'commit',
    'retire_source',
  ];
  for (const interruptAt of stages) {
    const migrator = new StagedMigrator(dedicatedRoot, makeDriver());
    await assert.rejects(
      migrator.runOrResume({
        hooks: {
          onBeforeStage(stage) {
            if (stage === interruptAt) throw new MigrationInterruptedError(stage);
          },
        },
      }),
      MigrationInterruptedError,
    );
  }

  const finalMigrator = new StagedMigrator(dedicatedRoot, makeDriver());
  const finished = await finalMigrator.runOrResume();
  assert.equal(finished.status, 'completed');
  assert.equal(finished.resumedFrom, 'retire_source');
  assert.equal(existsSync(legacyFile), false);
  assert.equal(await readFile(targetFile, 'utf8'), '# Project Memory\n- Rule 1\n');
  assert.equal(existsSync(migrationStatePath(dedicatedRoot, 'project')), true);

  // Subsequent run is idempotent no-op.
  const again = await finalMigrator.runOrResume();
  assert.equal(again.status, 'already-completed');

  // Separate root: fault in verify triggers automatic rollback to legacy.
  const rollbackBase = await tempDir('droidex-project-rollback-');
  t.after(() => rm(rollbackBase, { recursive: true, force: true }));
  const rbLegacy = join(rollbackBase, 'FirstMateMemory.md');
  const rbRoot = join(rollbackBase, 'dedicated');
  await writeFile(rbLegacy, 'original-content', 'utf8');
  const rbDriver: StagedMigrationDriver<{ source: string; target: string }> = {
    namespace: 'project',
    async preflight() {
      return {
        needed: true,
        plan: { source: rbLegacy, target: join(rbRoot, 'project', 'P', 'FirstMateMemory.md') },
      };
    },
    async backup(plan, backupDir) {
      await writeFile(join(backupDir, 'mem.md'), await readFile(plan.source, 'utf8'));
    },
    async stage(plan, stagingDir) {
      await writeFile(join(stagingDir, 'mem.md'), await readFile(plan.source, 'utf8'));
    },
    async verify() {
      throw new Error('simulated hash mismatch');
    },
    async commit() {
      throw new Error('must not run');
    },
    async retireSource() {
      throw new Error('must not run');
    },
    async rollback({ plan, backupDir }) {
      if (plan && backupDir && existsSync(join(backupDir, 'mem.md'))) {
        await writeFile(plan.source, await readFile(join(backupDir, 'mem.md'), 'utf8'));
      }
      if (plan) await rm(plan.target, { force: true });
    },
  };
  const rolled = await new StagedMigrator(rbRoot, rbDriver).runOrResume();
  assert.equal(rolled.status, 'rolled-back');
  assert.equal(await readFile(rbLegacy, 'utf8'), 'original-content');
});
