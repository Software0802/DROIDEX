import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Automation } from '@droidex/protocol';
import { emptyAutomationStore } from '../automations/automationStore.js';
import {
  automationStoreVersion,
  parseAutomationStore,
} from '../automations/automationStoreParsing.js';
import { ShardedAutomationStore } from '../automations/shardedAutomationStore.js';
import {
  defaultProdUserDataDir,
  displayDedicatedPath,
  shortEntityId,
} from '../dedicatedDir/index.js';
import { canonicalPath } from '../filesystemPaths.js';
import { pathReachesAnotherBot } from './anotherBots.js';
import {
  botAutomationAttachmentsDir,
  BotDirectoryManager,
  botOutputDir,
  botRecordPath,
  botRegistryPath,
  botSkillsDir,
  botStateDir,
} from './botDirectory.js';
import { downgradeBotsToLegacy } from './botMigration.js';
import { Bots } from './Bots.js';
import { BotRuntime } from './BotRuntime.js';
import { installPrivateSkill, readBotPrivateSkills, skillsGuidance } from './botSkills.js';
import { BotService } from './BotService.js';
import { BotStore, FIRST_BOT_FILE, newBotRecord, type BotRecord } from './botStore.js';
import { folderKind, requireNotAnotherBots } from './childFolder.js';
import { openFile } from './views.js';

const BOT_A_ID = '11111111-1111-4111-8111-111111111111';
const BOT_B_ID = '22222222-2222-4222-8222-222222222222';

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeBotRecord(botId: string, overrides: Partial<BotRecord> = {}): BotRecord {
  const base = newBotRecord();
  return {
    ...base,
    ...overrides,
    botId,
    profile: { ...base.profile, ...overrides.profile },
    delegation: { ...base.delegation, ...overrides.delegation },
    memory: { ...base.memory, ...overrides.memory },
  };
}

function makeAutomation(
  partial: Partial<Automation> & { id: string; title: string; nextRunAt: number | null },
): Automation {
  const now = 1_700_000_000_000;
  return {
    id: partial.id,
    title: partial.title,
    prompt: partial.prompt ?? `Run ${partial.title}`,
    target: partial.target ?? { kind: 'new-session' },
    files: partial.files ?? [],
    workspaceCwd: partial.workspaceCwd ?? null,
    executionMode: partial.executionMode ?? 'local',
    enabled: partial.enabled ?? true,
    schedule: partial.schedule ?? { kind: 'hourly', minute: 0 },
    timezone: 'UTC',
    modelId: partial.modelId ?? 'fake-model',
    reasoningEffort: partial.reasoningEffort ?? 'high',
    autonomy: 'medium',
    nextRunAt: partial.nextRunAt,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    lastRunDurationMs: null,
    lastAppSessionId: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
    ...(partial.botId ? { botId: partial.botId } : {}),
  };
}

async function createTempEnv(t: TestContext, prefix = 'droidex-b3-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const historyDir = join(root, 'history');
  const userDataDir = defaultProdUserDataDir(home, process.platform, {});
  const projectDir = join(root, 'projects', 'demo-app');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(historyDir, { recursive: true }),
    mkdir(userDataDir, { recursive: true }),
    mkdir(projectDir, { recursive: true }),
  ]);
  return { root, home, historyDir, userDataDir, projectDir };
}

test('Prod and Dev run concurrently under the same HOME with complete isolation (dirs, locks, migration, automations)', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'droidex-b3-prod-dev-'));
  t.after(() => rm(base, { recursive: true, force: true }));

  const home = join(base, 'home');
  const prodUserData = defaultProdUserDataDir(home, process.platform, {});
  const devUserData = join(dirname(prodUserData), 'DROIDEX Dev');
  const prodHistory = join(base, 'prod-history');
  const devHistory = join(base, 'dev-history');
  await Promise.all([
    mkdir(prodUserData, { recursive: true }),
    mkdir(devUserData, { recursive: true }),
    mkdir(prodHistory, { recursive: true }),
    mkdir(devHistory, { recursive: true }),
  ]);

  const prodBot = makeBotRecord(BOT_A_ID, {
    createdAt: 1000,
    profile: { name: '发布官', personality: 'Prod release', appearance: 'compass', revision: 1 },
    memory: {
      items: [{ id: 'm_prod', text: 'PROD-ONLY-SECRET', at: 1000, by: 'user' }],
      revision: 1,
      userRevision: 1,
    },
  });
  const devBot = makeBotRecord(BOT_A_ID, {
    createdAt: 2000,
    profile: { name: '发布官', personality: 'Dev testing', appearance: 'wrench', revision: 1 },
    memory: {
      items: [{ id: 'm_dev', text: 'DEV-ONLY-SECRET', at: 2000, by: 'user' }],
      revision: 1,
      userRevision: 1,
    },
  });
  await new BotStore(prodHistory, FIRST_BOT_FILE).save(prodBot);
  await new BotStore(devHistory, FIRST_BOT_FILE).save(devBot);

  const prodAutoStore = emptyAutomationStore();
  prodAutoStore.automations.push(
    makeAutomation({
      id: 'prod_auto',
      botId: BOT_A_ID,
      title: 'Prod nightly',
      nextRunAt: 9_000_000,
    }),
  );
  prodAutoStore.version = automationStoreVersion(prodAutoStore);
  await writeFile(join(prodUserData, 'automations.json'), JSON.stringify(prodAutoStore));

  const devAutoStore = emptyAutomationStore();
  devAutoStore.automations.push(
    makeAutomation({ id: 'dev_auto', botId: BOT_A_ID, title: 'Dev smoke', nextRunAt: 9_000_000 }),
  );
  devAutoStore.version = automationStoreVersion(devAutoStore);
  await writeFile(join(devUserData, 'automations.json'), JSON.stringify(devAutoStore));

  const stubHost = {
    session: {
      list: () => [],
      get: () => undefined,
      open: async () => {
        throw new Error('unused');
      },
      send: async () => {
        throw new Error('unused');
      },
      interrupt: async () => undefined,
      close: async () => undefined,
      updateTitle: async () => undefined,
      subscribe: () => () => undefined,
    },
    harnesses: () => [],
    signIn: () => ({ state: 'signed-out' as const }),
    subscribeSignIn: () => () => undefined,
    version: () => undefined,
    homeFolder: () => undefined,
    onBotTurn: () => undefined,
  };

  const prodServices = new Map<string, BotService>();
  const devServices = new Map<string, BotService>();

  const [prodBots, devBots] = await Promise.all([
    Bots.load({
      historyDirectory: prodHistory,
      userDataDirectory: prodUserData,
      dedicatedRoot: {
        home,
        env: { DROIDEX_PROFILE_CHANNEL: 'prod' },
        profileDir: prodUserData,
      },
      publish: () => undefined,
      createRuntime: (service) => {
        prodServices.set(
          service.peek((b) => b.botId),
          service,
        );
        return new BotRuntime(service, stubHost as never);
      },
      disableAutomations: async () => undefined,
      keepAwake: () => undefined,
    }),
    Bots.load({
      historyDirectory: devHistory,
      userDataDirectory: devUserData,
      dedicatedRoot: {
        home,
        env: { DROIDEX_PROFILE_CHANNEL: 'dev' },
        profileDir: devUserData,
      },
      publish: () => undefined,
      createRuntime: (service) => {
        devServices.set(
          service.peek((b) => b.botId),
          service,
        );
        return new BotRuntime(service, stubHost as never);
      },
      disableAutomations: async () => undefined,
      keepAwake: () => undefined,
    }),
  ]);
  t.after(async () => {
    await prodBots.close();
    await devBots.close();
  });

  const prodDir = prodBots.botDirOf(BOT_A_ID);
  const devDir = devBots.botDirOf(BOT_A_ID);
  assert.equal(prodDir, join(home, '.droidex', 'bot', '发布官'));
  assert.equal(devDir, join(home, '.droidex', 'profiles', 'dev', 'bot', '发布官'));
  assert.notEqual(prodDir, devDir);

  assert.equal(
    prodServices.get(BOT_A_ID)?.peek((b) => b.memory.items[0]?.text),
    'PROD-ONLY-SECRET',
  );
  assert.equal(
    devServices.get(BOT_A_ID)?.peek((b) => b.memory.items[0]?.text),
    'DEV-ONLY-SECRET',
  );

  const prodSharded = new ShardedAutomationStore(prodUserData, prodBots.directoryManager.shards());
  const devSharded = new ShardedAutomationStore(devUserData, devBots.directoryManager.shards());
  assert.deepEqual(
    (await prodSharded.readAll(3000)).automations.map((a) => a.id),
    ['prod_auto'],
  );
  assert.deepEqual(
    (await devSharded.readAll(3000)).automations.map((a) => a.id),
    ['dev_auto'],
  );
});

test('full lifecycle: rename, collision avoidance, private skills, output preservation on delete, project boundary, and downgrade', async (t) => {
  const env = await createTempEnv(t, 'droidex-b3-lifecycle-');
  const rootOpts = { home: env.home, env: {}, profileDir: env.userDataDir };
  const dirManager = await BotDirectoryManager.open(rootOpts);
  t.after(() => dirManager.close());

  // 1. Pre-existing unrelated folder on disk with the same name must NEVER be taken over
  const bystanderDir = join(dirManager.botsRoot, '值班助手');
  await mkdir(bystanderDir, { recursive: true });
  await writeFile(join(bystanderDir, 'keep.txt'), 'bystander-file');

  const allocA = await dirManager.allocateBotDirectory(BOT_A_ID, '值班助手', true);
  assert.equal(allocA.segment, `值班助手--${shortEntityId(BOT_A_ID, 8)}`);
  assert.equal(await readFile(join(bystanderDir, 'keep.txt'), 'utf8'), 'bystander-file');

  const deliveredFile = join(botOutputDir(allocA.botDir), 'incident-summary.md');
  const deliveredText = '# Incident Summary\nResolved cleanly.\n';
  await writeFile(deliveredFile, deliveredText, 'utf8');

  const botARecord = makeBotRecord(BOT_A_ID, {
    createdAt: 10_000,
    profile: {
      name: '值班助手',
      personality: 'On-call helper',
      appearance: 'compass',
      revision: 1,
    },
    homeFolder: allocA.botDir,
    delegation: { ...newBotRecord().delegation, workspaces: [env.projectDir] },
    outputs: [
      {
        ref: { kind: 'workspace', outputId: 'o_inc1', path: deliveredFile },
        type: 'doc',
        commitmentId: 'c_1',
        title: 'Incident summary',
        createdAt: 10_000,
        sha256: sha256(deliveredText),
      },
    ],
  });
  await BotStore.atPath(botRecordPath(allocA.botDir)).save(botARecord);
  const serviceA = await BotService.open(env.historyDir, () => undefined, undefined, {
    storePath: botRecordPath(allocA.botDir),
    isFirst: true,
  });

  // Install a private skill into Bot A's dedicated `skills/`
  const installedSkill = await installPrivateSkill(
    allocA.botDir,
    {
      name: 'oncall-checklist',
      content:
        '---\nname: oncall-checklist\ndescription: Private on-call checklist\n---\nCheck PagerDuty first.',
    },
    serviceA,
  );
  assert.equal(installedSkill.path, join(botSkillsDir(allocA.botDir), 'oncall-checklist'));
  assert.equal((await readBotPrivateSkills(allocA.botDir)).length, 1);

  const openedOutput = openFile(
    serviceA.peek((b) => b),
    { kind: 'workspace', outputId: 'o_inc1', path: deliveredFile },
    undefined,
  );
  assert.equal(openedOutput?.availability, 'available');
  if (openedOutput?.availability === 'available') {
    assert.equal(canonicalPath(openedOutput.path ?? ''), canonicalPath(deliveredFile));
  }

  // Project boundary & containment: `.state/` and other Bots refused, own folder & authorized project allowed
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    DROIDEX_USER_DATA_DIR: process.env.DROIDEX_USER_DATA_DIR,
    DROIDEX_DATA_ROOT: process.env.DROIDEX_DATA_ROOT,
    DROIDEX_PROFILE_CHANNEL: process.env.DROIDEX_PROFILE_CHANNEL,
  };
  process.env.HOME = env.home;
  process.env.USERPROFILE = env.home;
  process.env.DROIDEX_USER_DATA_DIR = env.userDataDir;
  process.env.DROIDEX_DATA_ROOT = join(env.home, '.droidex');
  process.env.DROIDEX_PROFILE_CHANNEL = 'prod';
  t.after(() => {
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  assert.equal(
    pathReachesAnotherBot(botRecordPath(allocA.botDir), { folder: allocA.botDir }),
    true,
  );
  assert.equal(pathReachesAnotherBot(deliveredFile, { folder: allocA.botDir }), false);
  assert.equal(pathReachesAnotherBot(env.projectDir, { folder: allocA.botDir }), false);
  assert.equal(await folderKind(allocA.botDir), 'plain');
  assert.equal(await folderKind(env.projectDir), 'plain');
  await assert.rejects(folderKind(botStateDir(allocA.botDir)), /internal Bot state/);
  assert.throws(
    () => requireNotAnotherBots(botStateDir(allocA.botDir), allocA.botDir),
    /internal Bot state/,
  );
  assert.doesNotThrow(() => requireNotAnotherBots(env.projectDir, allocA.botDir));

  // Cross-Bot private skill injection is blocked
  const allocB = await dirManager.allocateBotDirectory(BOT_B_ID, '分析助手', false);
  assert.throws(() => requireNotAnotherBots(allocB.botDir, allocA.botDir), /another Bot/);
  assert.match(
    skillsGuidance([installedSkill], allocB.botDir),
    /could not load the skill oncall-checklist/,
  );
  assert.match(skillsGuidance([installedSkill], allocA.botDir), /Check PagerDuty first/);

  const shardStore = new ShardedAutomationStore(env.userDataDir, dirManager.shards());
  const attachDirA = botAutomationAttachmentsDir(allocA.botDir);
  await mkdir(attachDirA, { recursive: true });
  const attachFileA = join(attachDirA, 'runbook.txt');
  await writeFile(attachFileA, 'runbook-v1', 'utf8');
  const autoStore = emptyAutomationStore();
  autoStore.automations.push(
    makeAutomation({
      id: 'auto_oncall',
      botId: BOT_A_ID,
      title: 'On-call digest',
      workspaceCwd: allocA.botDir,
      files: [attachFileA],
      nextRunAt: 50_000,
    }),
  );
  await shardStore.writeAll(autoStore);

  // 2. Rename Bot A to Chinese + space -> folder moves, BotStore relocates, skills/outputs/automations follow!
  const profileRev = serviceA.peek((b) => b.profile.revision);
  await serviceA.updateProfile(profileRev, { name: '发布 巡检员' });
  let movedHook: { fromDir: string; toDir: string } | undefined;
  const didMove = await serviceA.relocateHome(async () => {
    const moved = await dirManager.renameBotDirectory(BOT_A_ID, '发布 巡检员');
    if (moved.changed) {
      movedHook = { fromDir: moved.oldDir, toDir: moved.newDir };
      shardStore.relocateShard(BOT_A_ID, moved.oldDir, moved.newDir, autoStore);
      await shardStore.writeAll(autoStore);
    }
    return moved.newDir;
  });
  const renamedDir = join(dirManager.botsRoot, '发布 巡检员');
  assert.equal(didMove, true);
  assert.deepEqual(movedHook, { fromDir: allocA.botDir, toDir: renamedDir });
  assert.equal(existsSync(allocA.botDir), false);
  assert.equal(existsSync(renamedDir), true);
  assert.equal(serviceA.ownData().record, botRecordPath(renamedDir));
  assert.equal(
    serviceA.peek((b) => b.skills?.[0]?.path),
    join(botSkillsDir(renamedDir), 'oncall-checklist'),
  );
  assert.equal(
    serviceA.peek((b) => (b.outputs[0]?.ref.kind === 'workspace' ? b.outputs[0].ref.path : '')),
    join(botOutputDir(renamedDir), 'incident-summary.md'),
  );
  assert.equal(autoStore.automations[0]?.workspaceCwd, renamedDir);
  assert.equal(
    autoStore.automations[0]?.files[0],
    join(botAutomationAttachmentsDir(renamedDir), 'runbook.txt'),
  );
  assert.equal(displayDedicatedPath(renamedDir, env.home), '~/.droidex/bot/发布 巡检员');

  // 3. Delete Bot A: `.state/` and `skills/` deleted, delivered `output/` PRESERVED!
  const deleted = await dirManager.deleteBotDirectory(BOT_A_ID);
  assert.equal(deleted.preservedOutputDir, botOutputDir(renamedDir));
  assert.equal(existsSync(botStateDir(renamedDir)), false);
  assert.equal(existsSync(botSkillsDir(renamedDir)), false);
  assert.equal(
    await readFile(join(botOutputDir(renamedDir), 'incident-summary.md'), 'utf8'),
    deliveredText,
  );
  assert.equal(dirManager.entryOf(BOT_A_ID), undefined);
  assert.equal(dirManager.tombstoneOf(BOT_A_ID)?.preservedOutputDir, botOutputDir(renamedDir));

  // New Bot with same name MUST NOT take over preserved output folder
  const botCId = '33333333-3333-4333-8333-333333333333';
  const allocC = await dirManager.allocateBotDirectory(botCId, '发布 巡检员', false);
  assert.equal(allocC.segment, `发布 巡检员--${shortEntityId(botCId, 8)}`);
  assert.equal(
    await readFile(join(botOutputDir(renamedDir), 'incident-summary.md'), 'utf8'),
    deliveredText,
  );

  // 4. Downgrade remaining Bot B + Bot C back to legacy layout cleanly
  const botBRec = makeBotRecord(BOT_B_ID, {
    createdAt: 20_000,
    profile: { name: '分析助手', personality: 'Analyst', appearance: 'spark', revision: 1 },
    homeFolder: allocB.botDir,
    memory: {
      items: [{ id: 'mb1', text: 'Keep downgrade readable', at: 20_000, by: 'user' }],
      revision: 1,
      userRevision: 1,
    },
  });
  await BotStore.atPath(botRecordPath(allocB.botDir)).save(botBRec);
  await writeFile(join(botOutputDir(allocB.botDir), 'chart.csv'), 'a,b\n1,2\n', 'utf8');
  await BotStore.atPath(botRecordPath(allocC.botDir)).save(
    makeBotRecord(botCId, {
      createdAt: 21_000,
      profile: {
        name: '发布 巡检员',
        personality: 'Inspector',
        appearance: 'compass',
        revision: 1,
      },
      homeFolder: allocC.botDir,
    }),
  );

  const bShardStore = new ShardedAutomationStore(env.userDataDir, dirManager.shards());
  const bAutos = emptyAutomationStore();
  bAutos.automations.push(
    makeAutomation({
      id: 'auto_downgrade_b',
      botId: BOT_B_ID,
      title: 'Daily digest',
      workspaceCwd: allocB.botDir,
      nextRunAt: 999_000,
    }),
  );
  await bShardStore.writeAll(bAutos);

  await dirManager.close();
  const down = await downgradeBotsToLegacy({
    ...rootOpts,
    historyDirectory: env.historyDir,
    userDataDirectory: env.userDataDir,
  });
  assert.equal(down.exportedBots, 2);
  assert.equal(down.exportedAutomations, 1);

  assert.equal(existsSync(botRegistryPath(dirManager.botsRoot)), false);
  const downgradedB = await new BotStore(env.historyDir, `${BOT_B_ID}.json`).load();
  assert.ok(downgradedB);
  assert.equal(downgradedB.memory.items[0]?.text, 'Keep downgrade readable');
  assert.ok(downgradedB.homeFolder);
  assert.equal(
    await readFile(join(downgradedB.homeFolder, 'output', 'chart.csv'), 'utf8'),
    'a,b\n1,2\n',
  );
  const legacyAutos = parseAutomationStore(
    JSON.parse(await readFile(join(env.userDataDir, 'automations.json'), 'utf8')),
    25_000,
  );
  assert.equal(legacyAutos.automations[0]?.id, 'auto_downgrade_b');
  assert.equal(legacyAutos.automations[0]?.nextRunAt, 999_000);
});
