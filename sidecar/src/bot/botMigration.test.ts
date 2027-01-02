import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Automation } from '@droidex/protocol';
import { AutomationManager } from '../automations/AutomationManager.js';
import { emptyAutomationStore } from '../automations/automationStore.js';
import {
  automationStoreVersion,
  parseAutomationStore,
} from '../automations/automationStoreParsing.js';
import { ShardedAutomationStore } from '../automations/shardedAutomationStore.js';
import type { AutomationStore } from '../automations/types.js';
import {
  dedicatedBotsRoot,
  defaultProdUserDataDir,
  MigrationInterruptedError,
  shortEntityId,
  type MigrationStage,
} from '../dedicatedDir/index.js';
import { deferred } from '../testing/deferred.js';
import {
  botAutomationAttachmentsDir,
  botAutomationsPath,
  BotDirectoryManager,
  botOutputDir,
  botRecordPath,
  botSkillsDir,
  readBotRegistry,
} from './botDirectory.js';
import { migrateBotsToDedicatedRoot } from './botMigration.js';
import { BotService } from './BotService.js';
import {
  BotStore,
  botStoreDirectory,
  FIRST_BOT_FILE,
  newBotRecord,
  type BotRecord,
} from './botStore.js';
import { allowDroidBot } from './droidBotTestSupport.js';
import { homeCommand } from './homeSwitch.js';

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

async function createTempEnv(t: TestContext, prefix = 'droidex-b3-mig-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const historyDir = join(root, 'history');
  const userDataDir = defaultProdUserDataDir(home, process.platform, {});
  const sharedSkillsDir = join(root, 'shared-skills', 'shared-lint');
  const projectDir = join(root, 'projects', 'demo-app');
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(historyDir, { recursive: true }),
    mkdir(userDataDir, { recursive: true }),
    mkdir(sharedSkillsDir, { recursive: true }),
    mkdir(projectDir, { recursive: true }),
  ]);
  await writeFile(
    join(sharedSkillsDir, 'SKILL.md'),
    '---\nname: shared-lint\ndescription: Shared lint checklist\n---\nAlways check lint.',
    'utf8',
  );
  return { root, home, historyDir, userDataDir, sharedSkillsDir, projectDir };
}

async function seedSyntheticLegacyProfile(
  env: Awaited<ReturnType<typeof createTempEnv>>,
  opts: { now?: number } = {},
) {
  const now = opts.now ?? 1_700_000_000_000;
  const legacyHomeA = join(env.userDataDir, 'bot', 'home', 'release-bot');
  const legacyHomeB = join(env.userDataDir, 'bot', 'home', 'con');
  const privateSkillA = join(legacyHomeA, 'skills', 'release-check');
  const privateSkillB = join(legacyHomeB, 'skills', 'triage-rule');
  const outputA = join(legacyHomeA, 'output', 'release-notes.md');
  const looseOutputA = join(legacyHomeA, 'summary.txt');
  const workNoteA = join(legacyHomeA, 'scratch', 'draft.md');
  const outputB = join(legacyHomeB, 'output', 'triage-report.txt');

  await Promise.all([
    mkdir(privateSkillA, { recursive: true }),
    mkdir(privateSkillB, { recursive: true }),
    mkdir(join(legacyHomeA, 'output'), { recursive: true }),
    mkdir(join(legacyHomeA, 'scratch'), { recursive: true }),
    mkdir(join(legacyHomeB, 'output'), { recursive: true }),
  ]);

  const skillAText =
    '---\nname: release-check\ndescription: Verify release artifacts\n---\nCheck SHA256 before publishing.';
  const skillBText =
    '---\nname: triage-rule\ndescription: Triage incoming alerts\n---\nPrioritize P0 first.';
  const outputAText = '# Release v1.2.3\nAll checks passed.\n';
  const looseOutputAText = 'Legacy root summary artifact';
  const workNoteAText = 'Loose work note from legacy home';
  const outputBText = 'Triage report content';

  await Promise.all([
    writeFile(join(privateSkillA, 'SKILL.md'), skillAText, 'utf8'),
    writeFile(join(privateSkillB, 'SKILL.md'), skillBText, 'utf8'),
    writeFile(outputA, outputAText, 'utf8'),
    writeFile(looseOutputA, looseOutputAText, 'utf8'),
    writeFile(workNoteA, workNoteAText, 'utf8'),
    writeFile(outputB, outputBText, 'utf8'),
  ]);

  const botA = makeBotRecord(BOT_A_ID, {
    createdAt: now,
    profile: {
      name: '发布核对员 v1',
      personality: '核对发布清单',
      appearance: 'compass',
      revision: 1,
    },
    homeFolder: legacyHomeA,
    delegation: { ...newBotRecord().delegation, workspaces: [env.projectDir] },
    memory: {
      items: [{ id: 'mem_a1', text: 'Release tag format is vX.Y.Z', at: now, by: 'user' }],
      revision: 1,
      userRevision: 1,
    },
    watches: [
      {
        watchId: 'w_a1',
        kind: 'time',
        at: now - 3 * 3_600_000,
        repeat: { everyMinutes: 60 },
        reason: 'Hourly release check',
        state: 'active',
        createdAt: now - 5 * 3_600_000,
      },
    ],
    skills: [
      { name: 'release-check', path: privateSkillA },
      { name: 'shared-lint', path: env.sharedSkillsDir },
    ],
    outputs: [
      {
        ref: { kind: 'workspace', outputId: 'o_a1', path: outputA },
        type: 'doc',
        commitmentId: 'c_1',
        title: 'Release notes',
        createdAt: now,
        sha256: sha256(outputAText),
      },
      {
        ref: { kind: 'workspace', outputId: 'o_a2', path: looseOutputA },
        type: 'doc',
        commitmentId: 'c_1',
        title: 'Root summary',
        createdAt: now,
        sha256: sha256(looseOutputAText),
      },
    ],
  });

  const botB = makeBotRecord(BOT_B_ID, {
    createdAt: now + 1,
    profile: { name: 'CON', personality: 'Triage alerts', appearance: 'shield', revision: 1 },
    homeFolder: legacyHomeB,
    memory: {
      items: [
        { id: 'mem_b1', text: 'Bot B confidential escalation code: BRAVO-99', at: now, by: 'user' },
      ],
      revision: 1,
      userRevision: 1,
    },
    watches: [
      {
        watchId: 'w_b1',
        kind: 'time',
        at: now + 60_000,
        reason: 'Check error queue',
        state: 'active',
        createdAt: now,
      },
    ],
    skills: [{ name: 'triage-rule', path: privateSkillB }],
    outputs: [
      {
        ref: { kind: 'workspace', outputId: 'o_b1', path: outputB },
        type: 'doc',
        commitmentId: 'c_2',
        title: 'Triage report',
        createdAt: now,
        sha256: sha256(outputBText),
      },
    ],
  });

  await new BotStore(env.historyDir, FIRST_BOT_FILE).save(botA);
  await new BotStore(env.historyDir, `${BOT_B_ID}.json`).save(botB);

  const globalAttachDir = join(env.userDataDir, 'automation-attachments');
  await mkdir(globalAttachDir, { recursive: true });
  const botAAttach = join(globalAttachDir, 'bot-a-checklist.txt');
  const globalAttach = join(globalAttachDir, 'global-spec.txt');
  const botAAttachContent = 'Bot A automation attachment payload';
  const globalAttachContent = 'Global non-Bot automation attachment payload';
  await writeFile(botAAttach, botAAttachContent, 'utf8');
  await writeFile(globalAttach, globalAttachContent, 'utf8');

  const automationsStore: AutomationStore = emptyAutomationStore();
  automationsStore.automations.push(
    makeAutomation({
      id: 'auto_bot_a',
      botId: BOT_A_ID,
      title: 'Bot A hourly release check',
      workspaceCwd: legacyHomeA,
      files: [botAAttach],
      schedule: { kind: 'hourly', minute: 0 },
      nextRunAt: now - 4 * 3_600_000,
    }),
    makeAutomation({
      id: 'auto_bot_b',
      botId: BOT_B_ID,
      title: 'Bot B triage sweep',
      workspaceCwd: legacyHomeB,
      schedule: { kind: 'daily', time: '09:00' },
      nextRunAt: now + 3_600_000,
    }),
    makeAutomation({
      id: 'auto_global',
      title: 'Global workspace lint',
      workspaceCwd: env.projectDir,
      files: [globalAttach],
      schedule: { kind: 'daily', time: '10:00' },
      nextRunAt: now + 7_200_000,
    }),
  );
  automationsStore.version = automationStoreVersion(automationsStore);
  await writeFile(
    join(env.userDataDir, 'automations.json'),
    `${JSON.stringify(automationsStore, null, 2)}\n`,
    'utf8',
  );

  return {
    now,
    botA,
    botB,
    legacyHomeA,
    legacyHomeB,
    expectedHashes: {
      skillA: sha256(skillAText),
      skillB: sha256(skillBText),
      outputA: sha256(outputAText),
      looseOutputA: sha256(looseOutputAText),
      workNoteA: sha256(workNoteAText),
      outputB: sha256(outputBText),
      botAAttach: sha256(botAAttachContent),
      globalAttach: sha256(globalAttachContent),
    },
  };
}

test('synthetic legacy migration preserves every artifact 1:1 with sole canonical copy', async (t) => {
  const env = await createTempEnv(t, 'droidex-b3-migrate-');
  const seeded = await seedSyntheticLegacyProfile(env);

  const result = await migrateBotsToDedicatedRoot({
    home: env.home,
    env: {},
    historyDirectory: env.historyDir,
    userDataDirectory: env.userDataDir,
  });
  assert.equal(result.status, 'completed');

  const botsRoot = dedicatedBotsRoot({
    home: env.home,
    env: {},
    profileDir: env.userDataDir,
  });
  assert.equal(botsRoot, join(env.home, '.droidex', 'bot'));

  const registry = await readBotRegistry(botsRoot);
  assert.ok(registry);
  assert.equal(registry.firstBotId, BOT_A_ID);
  assert.equal(registry.entries[BOT_A_ID]?.segment, '发布核对员 v1');
  assert.equal(registry.entries[BOT_B_ID]?.segment, `CON--${shortEntityId(BOT_B_ID, 8)}`);

  const botADir = join(botsRoot, registry.entries[BOT_A_ID].segment);
  const botBDir = join(botsRoot, registry.entries[BOT_B_ID].segment);

  const migratedA = await BotStore.atPath(botRecordPath(botADir)).load();
  const migratedB = await BotStore.atPath(botRecordPath(botBDir)).load();
  assert.ok(migratedA && migratedB);
  assert.equal(migratedA.homeFolder, botADir);
  assert.deepEqual(migratedA.memory.items, seeded.botA.memory.items);
  assert.deepEqual(migratedA.watches, seeded.botA.watches);
  assert.deepEqual(migratedB.memory.items, seeded.botB.memory.items);
  assert.deepEqual(migratedB.watches, seeded.botB.watches);
  assert.deepEqual(migratedA.delegation.workspaces, [env.projectDir]);
  assert.equal(
    homeCommand({ login: { provider: 'droid' }, modelId: 'fake' }, migratedA).cwd,
    botADir,
  );

  assert.equal(migratedA.skills?.[0]?.path, join(botSkillsDir(botADir), 'release-check'));
  assert.equal(migratedA.skills?.[1]?.path, env.sharedSkillsDir);
  assert.equal(
    sha256(await readFile(join(botSkillsDir(botADir), 'release-check', 'SKILL.md'))),
    seeded.expectedHashes.skillA,
  );
  assert.equal(
    sha256(await readFile(join(botSkillsDir(botBDir), 'triage-rule', 'SKILL.md'))),
    seeded.expectedHashes.skillB,
  );

  if (migratedA.outputs[0]?.ref.kind === 'workspace') {
    assert.equal(migratedA.outputs[0].ref.path, join(botOutputDir(botADir), 'release-notes.md'));
    assert.equal(
      sha256(await readFile(migratedA.outputs[0].ref.path)),
      seeded.expectedHashes.outputA,
    );
  }
  if (migratedA.outputs[1]?.ref.kind === 'workspace') {
    assert.equal(migratedA.outputs[1].ref.path, join(botOutputDir(botADir), 'summary.txt'));
    assert.equal(
      sha256(await readFile(migratedA.outputs[1].ref.path)),
      seeded.expectedHashes.looseOutputA,
    );
  }
  assert.equal(
    sha256(await readFile(join(botADir, 'work', 'legacy-home', 'scratch', 'draft.md'))),
    seeded.expectedHashes.workNoteA,
  );
  assert.equal(
    sha256(await readFile(join(botOutputDir(botBDir), 'triage-report.txt'))),
    seeded.expectedHashes.outputB,
  );

  assert.equal(existsSync(join(botStoreDirectory(env.historyDir), FIRST_BOT_FILE)), false);
  assert.equal(existsSync(join(botStoreDirectory(env.historyDir), `${BOT_B_ID}.json`)), false);
  assert.equal(existsSync(seeded.legacyHomeA), false);
  assert.equal(existsSync(seeded.legacyHomeB), false);

  const globalAfter = parseAutomationStore(
    JSON.parse(await readFile(join(env.userDataDir, 'automations.json'), 'utf8')),
    seeded.now,
  );
  assert.deepEqual(
    globalAfter.automations.map((a) => a.id),
    ['auto_global'],
  );
  assert.equal(
    existsSync(join(env.userDataDir, 'automation-attachments', 'bot-a-checklist.txt')),
    false,
  );
  assert.equal(
    sha256(await readFile(join(env.userDataDir, 'automation-attachments', 'global-spec.txt'))),
    seeded.expectedHashes.globalAttach,
  );

  const shardA = parseAutomationStore(
    JSON.parse(await readFile(botAutomationsPath(botADir), 'utf8')),
    seeded.now,
  );
  const shardB = parseAutomationStore(
    JSON.parse(await readFile(botAutomationsPath(botBDir), 'utf8')),
    seeded.now,
  );
  assert.deepEqual(
    shardA.automations.map((a) => a.id),
    ['auto_bot_a'],
  );
  assert.equal(shardA.automations[0]?.workspaceCwd, botADir);
  assert.deepEqual(shardA.automations[0]?.files, [
    join(botAutomationAttachmentsDir(botADir), 'bot-a-checklist.txt'),
  ]);
  assert.equal(
    sha256(await readFile(join(botAutomationAttachmentsDir(botADir), 'bot-a-checklist.txt'))),
    seeded.expectedHashes.botAAttach,
  );
  assert.deepEqual(
    shardB.automations.map((a) => a.id),
    ['auto_bot_b'],
  );

  const sharded = new ShardedAutomationStore(env.userDataDir, [
    { botId: BOT_A_ID, dir: botADir },
    { botId: BOT_B_ID, dir: botBDir },
  ]);
  const combined = await sharded.readAll(seeded.now);
  assert.deepEqual(combined.automations.map((a) => a.id).sort(), [
    'auto_bot_a',
    'auto_bot_b',
    'auto_global',
  ]);
});

test('migration resumes cleanly after interruption at EVERY stage (before and after)', async (t) => {
  const stages: MigrationStage[] = [
    'preflight',
    'backup',
    'stage',
    'verify',
    'commit',
    'retire_source',
  ];

  for (const phase of ['before', 'after'] as const) {
    for (const targetStage of stages) {
      const env = await createTempEnv(t, `droidex-b3-resume-${phase}-${targetStage}-`);
      await seedSyntheticLegacyProfile(env);

      await assert.rejects(
        migrateBotsToDedicatedRoot({
          home: env.home,
          env: {},
          historyDirectory: env.historyDir,
          userDataDirectory: env.userDataDir,
          hooks:
            phase === 'before'
              ? {
                  onBeforeStage(stage) {
                    if (stage === targetStage) throw new MigrationInterruptedError(stage);
                  },
                }
              : {
                  onAfterStage(stage) {
                    if (stage === targetStage) throw new MigrationInterruptedError(stage);
                  },
                },
        }),
        MigrationInterruptedError,
      );

      const resumed = await migrateBotsToDedicatedRoot({
        home: env.home,
        env: {},
        historyDirectory: env.historyDir,
        userDataDirectory: env.userDataDir,
      });
      assert.equal(resumed.status, 'completed', `resume after ${phase} ${targetStage}`);

      const botsRoot = dedicatedBotsRoot({
        home: env.home,
        env: {},
        profileDir: env.userDataDir,
      });
      const registry = await readBotRegistry(botsRoot);
      assert.ok(registry);
      assert.deepEqual(Object.keys(registry.entries).sort(), [BOT_A_ID, BOT_B_ID]);
      assert.equal(existsSync(join(botStoreDirectory(env.historyDir), FIRST_BOT_FILE)), false);
      assert.equal(existsSync(join(botStoreDirectory(env.historyDir), `${BOT_B_ID}.json`)), false);
      const globalAfter = parseAutomationStore(
        JSON.parse(await readFile(join(env.userDataDir, 'automations.json'), 'utf8')),
        Date.now(),
      );
      assert.deepEqual(
        globalAfter.automations.map((a) => a.id),
        ['auto_global'],
      );
    }
  }
});

test('fault injection at backup/stage/verify/commit/retire_source rolls back cleanly to legacy', async (t) => {
  const faultStages: MigrationStage[] = ['backup', 'stage', 'verify', 'commit', 'retire_source'];

  for (const faultStage of faultStages) {
    const env = await createTempEnv(t, `droidex-b3-rollback-${faultStage}-`);
    const seeded = await seedSyntheticLegacyProfile(env);

    const outcome = await migrateBotsToDedicatedRoot({
      home: env.home,
      env: {},
      historyDirectory: env.historyDir,
      userDataDirectory: env.userDataDir,
      hooks: {
        onAfterStage(stage) {
          if (stage === faultStage) throw new Error(`Injected failure at ${stage}`);
        },
      },
    });
    assert.equal(outcome.status, 'rolled-back', `fault at ${faultStage}`);

    const legacyA = await new BotStore(env.historyDir, FIRST_BOT_FILE).load();
    const legacyB = await new BotStore(env.historyDir, `${BOT_B_ID}.json`).load();
    assert.ok(legacyA && legacyB);
    assert.deepEqual(legacyA.memory.items, seeded.botA.memory.items);
    assert.deepEqual(legacyB.memory.items, seeded.botB.memory.items);
    assert.equal(
      sha256(await readFile(join(seeded.legacyHomeA, 'output', 'release-notes.md'))),
      seeded.expectedHashes.outputA,
    );
    const globalRestored = parseAutomationStore(
      JSON.parse(await readFile(join(env.userDataDir, 'automations.json'), 'utf8')),
      seeded.now,
    );
    assert.deepEqual(globalRestored.automations.map((a) => a.id).sort(), [
      'auto_bot_a',
      'auto_bot_b',
      'auto_global',
    ]);
    assert.equal(
      sha256(
        await readFile(join(env.userDataDir, 'automation-attachments', 'bot-a-checklist.txt')),
      ),
      seeded.expectedHashes.botAAttach,
    );

    const botsRoot = dedicatedBotsRoot({
      home: env.home,
      env: {},
      profileDir: env.userDataDir,
    });
    assert.equal(await readBotRegistry(botsRoot), undefined);
    const leftEntries = existsSync(botsRoot) ? await readdir(botsRoot) : [];
    assert.deepEqual(leftEntries, []);
  }
});

test('interrupted rollback finishes automatically on next boot', async (t) => {
  const env = await createTempEnv(t, 'droidex-b3-rb-interrupt-');
  const seeded = await seedSyntheticLegacyProfile(env);

  await assert.rejects(
    migrateBotsToDedicatedRoot({
      home: env.home,
      env: {},
      historyDirectory: env.historyDir,
      userDataDirectory: env.userDataDir,
      hooks: {
        onAfterStage(stage) {
          if (stage === 'commit') throw new Error('commit blew up');
        },
        onBeforeStage(stage) {
          if (stage === 'rolling_back') throw new MigrationInterruptedError('rolling_back');
        },
      },
    }),
    MigrationInterruptedError,
  );

  const resumed = await migrateBotsToDedicatedRoot({
    home: env.home,
    env: {},
    historyDirectory: env.historyDir,
    userDataDirectory: env.userDataDir,
  });
  assert.equal(resumed.status, 'rolled-back');
  const legacyA = await new BotStore(env.historyDir, FIRST_BOT_FILE).load();
  assert.deepEqual(legacyA?.memory.items, seeded.botA.memory.items);
  const botsRoot = dedicatedBotsRoot({
    home: env.home,
    env: {},
    profileDir: env.userDataDir,
  });
  assert.equal(await readBotRegistry(botsRoot), undefined);
});

test('missed reminders and missed Bot automations catch up exactly once across migration and restart', async (t) => {
  allowDroidBot(t);
  const env = await createTempEnv(t, 'droidex-b3-missed-once-');
  const now = 1_700_000_000_000;
  await seedSyntheticLegacyProfile(env, { now });

  const migrated = await migrateBotsToDedicatedRoot({
    home: env.home,
    env: {},
    historyDirectory: env.historyDir,
    userDataDirectory: env.userDataDir,
  });
  assert.equal(migrated.status, 'completed');

  const dirManager = await BotDirectoryManager.open({
    home: env.home,
    env: {},
    profileDir: env.userDataDir,
  });
  t.after(() => dirManager.close());

  // 1. Reminder catch-up: `w_a1` missed 3 hourly ticks -> fires ONCE and advances `at` strictly past `now`
  const botADir = dirManager.botDirOf(BOT_A_ID);
  assert.ok(botADir);
  const serviceA = await BotService.open(env.historyDir, () => undefined, undefined, {
    storePath: botRecordPath(botADir),
    isFirst: true,
  });
  await serviceA.fireDue(now, () => true);
  const queuedTimers = serviceA.peek((b) => b.inbox.filter((item) => item.source === 'timer'));
  assert.equal(queuedTimers.length, 1, 'overdue recurring reminder queues exactly once');
  const wA1 = serviceA.peek((b) => b.watches.find((w) => w.watchId === 'w_a1'));
  assert.equal(wA1?.kind, 'time');
  if (wA1?.kind === 'time') {
    assert.ok(wA1.at > now, 'reminder next time advances strictly past now');
  }
  await serviceA.fireDue(now + 1_000, () => true);
  assert.equal(
    serviceA.peek((b) => b.inbox.filter((item) => item.source === 'timer')).length,
    1,
    'firing again does not duplicate the missed reminder',
  );

  // 2. Automation catch-up: `auto_bot_a` missed 4 hourly runs -> launches ONCE (no sleeps!)
  const clock = now;
  const launches: string[] = [];
  const firstLaunched = deferred<void>();
  const createManager = () =>
    new AutomationManager({
      dataDir: env.userDataDir,
      botShards: dirManager.shards(),
      now: () => clock,
      schedulerRecheckMs: 50,
      turnSettleGraceMs: 50,
      emit: () => undefined,
      prepareWorkspace: async ({ cwd }) => cwd ?? '',
      launchSession: async (_command, run) => {
        launches.push(run.automationId);
        firstLaunched.resolve();
      },
    });

  const manager1 = createManager();
  await manager1.snapshot();
  await firstLaunched.promise;
  await manager1.shutdown();

  assert.equal(
    launches.filter((id) => id === 'auto_bot_a').length,
    1,
    'missed hourly automation must catch up exactly once',
  );

  const persistedShard = parseAutomationStore(
    JSON.parse(await readFile(botAutomationsPath(botADir), 'utf8')),
    clock,
  );
  const autoA = persistedShard.automations.find((a) => a.id === 'auto_bot_a');
  assert.ok(autoA && autoA.nextRunAt !== null && autoA.nextRunAt > clock);

  // Restarting AutomationManager after catch-up must launch 0 duplicate runs!
  const manager2 = createManager();
  const snap2 = await manager2.snapshot();
  assert.equal(snap2.automations.find((a) => a.id === 'auto_bot_a')?.nextRunAt, autoA.nextRunAt);
  await manager2.shutdown();
  assert.equal(
    launches.filter((id) => id === 'auto_bot_a').length,
    1,
    'restarting after catch-up must not replay the missed run',
  );
});
