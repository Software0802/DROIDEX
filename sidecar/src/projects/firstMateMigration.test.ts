import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { MigrationInterruptedError, type MigrationStage } from '../dedicatedDir/index.js';
import { createProjectCommandHandler } from './bridge.js';
import {
  firstMateMemoryPath,
  projectPrivateArchivePath,
  unassignedArchivePath,
} from './firstMateDirectory.js';
import {
  downgradeProjectMemoryToLegacy,
  migrateProjectMemoryToDedicatedRoot,
  previewProjectMemoryMigration,
  undoProjectMemoryMigration,
} from './firstMateMigration.js';
import { renderTeam } from './formats.js';
import { ProjectService } from './ProjectService.js';
import { readProjectContext } from './projectStartPack.js';

async function tempEnv(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'droidex-fm-mig-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const profileDir = join(home, 'Library', 'Application Support', 'DROIDEX');
  const projectsDataDir = join(profileDir, 'projects');
  const workspace = join(root, 'repo');
  await mkdir(workspace, { recursive: true });
  await mkdir(projectsDataDir, { recursive: true });
  return { root, home, profileDir, projectsDataDir, workspace };
}

test('legacy memory migration supports dry-run preview, private uncertain preservation, zero-downtime live work, undo, downgrade, and re-upgrade', async (t) => {
  const { home, profileDir, projectsDataDir, workspace } = await tempEnv(t);
  const dedicatedOpts = { home, platform: 'darwin' as const, env: {}, profileDir };

  const service = await ProjectService.open(projectsDataDir, () => undefined, undefined, {
    dedicatedRoot: dedicatedOpts,
  });
  const projA = await service.create({
    name: '核心项目 A',
    goal: 'Migrate lead memory cleanly',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  const projB = await service.create({
    name: '超限项目 B',
    goal: 'Preserve oversized legacy memory without truncation',
    cwd: workspace,
    lead: { provider: 'droid' },
  });

  // Seed legacy TEAM.md with Lead instructions, shared Rules/Decisions, legacy handoff note, and from-memory.md.
  const teamAPath = join(projectsDataDir, projA.id, 'TEAM.md');
  const legacyTeamA = renderTeam({
    rules: ['共享规则：所有成员必须跑单元测试。'],
    leadRules: ['主会话私有方向：优先保障迁移零丢数。', '派工取舍：先做隔离验证再切界面。'],
    decisions: ['架构决定：使用独立目录存放。'],
    routing: [],
  });
  await writeFile(teamAPath, legacyTeamA, 'utf8');
  const handoffHash = 'a1b2c3d4e5f60718';
  const legacyHandoffA = join(projectsDataDir, projA.id, 'notes', `lead-handoff-${handoffHash}.md`);
  await mkdir(join(projectsDataDir, projA.id, 'notes'), { recursive: true });
  await writeFile(legacyHandoffA, '# Lead handoff\n- row-1: Private lead handoff note\n', 'utf8');
  const legacyFromMemA = join(projectsDataDir, projA.id, 'notes', 'from-memory.md');
  await writeFile(
    legacyFromMemA,
    'by Tidy, Project memory\n\n# Historical memory\n\n## Moved\n\n- 未确认归属条目：旧整理移出的备注\n',
    'utf8',
  );

  // Seed oversized (>2000 chars) legacy Lead instructions in projB (must NOT truncate!).
  const teamBPath = join(projectsDataDir, projB.id, 'TEAM.md');
  const oversizedRule = `超长负责人规则：${'汉'.repeat(2100)}`;
  const legacyTeamB = renderTeam({
    rules: ['B 共享规则：保持只读。'],
    leadRules: [oversizedRule],
    decisions: [],
    routing: [],
  });
  await writeFile(teamBPath, legacyTeamB, 'utf8');

  // Seed an orphaned legacy project folder with unknown owner!
  const orphanDir = join(projectsDataDir, 'orphan-legacy-proj-99');
  await mkdir(join(orphanDir, 'notes'), { recursive: true });
  await writeFile(
    join(orphanDir, 'TEAM.md'),
    renderTeam({
      rules: [],
      leadRules: ['孤儿项目旧记忆：不可丢失也不可泄露。'],
      decisions: [],
      routing: [],
    }),
    'utf8',
  );

  // 1. Dry-run preview: ZERO writes, ZERO locks, accurate plan & uncertain/unassigned lists!
  const preview = await previewProjectMemoryMigration({
    ...dedicatedOpts,
    projectsDataDir,
    unassignedLibraryMemories: [
      { id: 'lib-orphan-1', text: '旧 Library 归属不明团队记忆', sourceLabel: 'library:team' },
    ],
  });
  assert.equal(preview.needed, true);
  assert.equal(preview.canUndo, false);
  const prevA = preview.projects.find((p) => p.projectId === projA.id);
  const prevB = preview.projects.find((p) => p.projectId === projB.id);
  assert.ok(prevA && prevB);
  assert.equal(prevA.leadRulesCount, 2);
  assert.deepEqual(prevA.privateHandoffNotes, [`lead-handoff-${handoffHash}.md`]);
  assert.equal(prevA.overLimit, false);
  assert.equal(prevA.uncertainEntries.length, 1);
  assert.match(prevA.targetDisplayPath, /^~\/\.droidex\/project\/核心项目 A\/FirstMateMemory\.md$/);
  assert.equal(prevB.overLimit, true);
  assert.ok(prevB.charCount > 2000);
  assert.equal(preview.unassigned.length, 2);
  // Dry-run created ZERO FirstMateMemory.md files and did not modify TEAM.md!
  assert.equal(
    existsSync(firstMateMemoryPath(service.firstMate.directory.projectDirOf(projA.id)!)),
    false,
  );
  assert.equal(await readFile(teamAPath, 'utf8'), legacyTeamA);

  // 2. Run migration while Project A continues active work concurrently (zero-downtime)!
  let liveWorkRanDuringStage = false;
  let liveWorkRanDuringCommit = false;
  const runResult = await migrateProjectMemoryToDedicatedRoot({
    ...dedicatedOpts,
    projectsDataDir,
    liveProjects: service.firstMate.liveMigrationPort(),
    unassignedLibraryMemories: [
      { id: 'lib-orphan-1', text: '旧 Library 归属不明团队记忆', sourceLabel: 'library:team' },
    ],
    hooks: {
      async onBeforeStage(stage) {
        if (stage === 'stage') {
          await service.queueWake(projA.id, { kind: 'message', text: 'Work during stage' });
          await service.writeFile(
            projA.id,
            'notes/live-work.md',
            'by You, today\n\n# Live work\n\nStill running during migration.\n',
          );
          liveWorkRanDuringStage = true;
        }
        if (stage === 'commit') {
          await service.queueWake(projA.id, {
            kind: 'report',
            text: 'Worker report during commit',
          });
          liveWorkRanDuringCommit = true;
        }
      },
    },
  });
  assert.equal(runResult.status, 'completed');
  assert.equal(liveWorkRanDuringStage, true);
  assert.equal(liveWorkRanDuringCommit, true);
  // Live work queued during migration is intact!
  assert.equal(service.find(projA.id)?.inbox.length, 2);
  assert.match((await service.readFile(projA.id, 'notes/live-work.md')).content, /Still running/);

  // Verify Project A migrated cleanly into ~/.droidex/project/核心项目 A/FirstMateMemory.md
  const dirA = service.firstMate.directory.projectDirOf(projA.id)!;
  const migratedA = await readFile(firstMateMemoryPath(dirA), 'utf8');
  assert.match(migratedA, /主会话私有方向：优先保障迁移零丢数/);
  assert.match(migratedA, /派工取舍：先做隔离验证再切界面/);
  // Legacy TEAM.md retired Lead instructions while preserving shared Rules and Decisions!
  const teamAAfter = await readFile(teamAPath, 'utf8');
  assert.match(teamAAfter, /共享规则：所有成员必须跑单元测试/);
  assert.match(teamAAfter, /架构决定：使用独立目录存放/);
  assert.doesNotMatch(teamAAfter, /主会话私有方向/);
  // Legacy handoff note retired from shared notes/ and preserved privately in .state/!
  assert.equal(existsSync(legacyHandoffA), false);
  assert.match(
    (await service.firstMate.readPrivateHandoff(projA.id, handoffHash)) ?? '',
    /Private lead handoff note/,
  );
  // Project A uncertain from-memory entry preserved privately!
  const archiveA = JSON.parse(await readFile(projectPrivateArchivePath(dirA), 'utf8')) as {
    entries: { text: string; reason: string }[];
  };
  assert.equal(archiveA.entries.length, 1);
  assert.match(archiveA.entries[0].text, /未确认归属条目/);

  // Verify Project B over-limit legacy rules were NOT truncated and preserved privately!
  const dirB = service.firstMate.directory.projectDirOf(projB.id)!;
  assert.equal(existsSync(firstMateMemoryPath(dirB)), false);
  const archiveB = JSON.parse(await readFile(projectPrivateArchivePath(dirB), 'utf8')) as {
    entries: { text: string; reason: string }[];
  };
  assert.equal(archiveB.entries[0].reason, 'over-limit-needs-review');
  assert.ok(
    archiveB.entries[0].text.includes('汉'.repeat(2100)),
    'over-limit entry must NOT be truncated',
  );
  assert.equal(
    await readFile(teamBPath, 'utf8'),
    legacyTeamB,
    'over-limit TEAM.md stays untouched',
  );

  // Verify unassigned / unknown-owner entries preserved privately in .unassigned/ (never discarded)!
  const projectsRoot = join(home, '.droidex', 'project');
  const unassignedDoc = JSON.parse(await readFile(unassignedArchivePath(projectsRoot), 'utf8')) as {
    entries: { text: string; reason: string }[];
  };
  assert.equal(unassignedDoc.entries.length, 2);
  assert.ok(unassignedDoc.entries.some((e) => e.text.includes('孤儿项目旧记忆')));
  assert.ok(unassignedDoc.entries.some((e) => e.text.includes('旧 Library 归属不明团队记忆')));

  // 3. Undo migration restores exact legacy TEAM.md and legacy handoff without data loss!
  const undoOutcome = await undoProjectMemoryMigration({
    ...dedicatedOpts,
    projectsDataDir,
    liveProjects: service.firstMate.liveMigrationPort(),
  });
  assert.equal(undoOutcome.status, 'undone');
  assert.equal(await readFile(teamAPath, 'utf8'), legacyTeamA);
  assert.equal(existsSync(legacyHandoffA), true);
  assert.match(await readFile(legacyHandoffA, 'utf8'), /Private lead handoff note/);
  assert.equal(existsSync(firstMateMemoryPath(dirA)), false);
  assert.equal(existsSync(unassignedArchivePath(projectsRoot)), false);

  // 4. Re-migrate, edit FirstMateMemory.md post-migration, then downgrade back to legacy & verify edits survive!
  const secondRun = await migrateProjectMemoryToDedicatedRoot({
    ...dedicatedOpts,
    projectsDataDir,
    liveProjects: service.firstMate.liveMigrationPort(),
  });
  assert.equal(secondRun.status, 'completed');
  await service.firstMate.write(
    projA.id,
    '- 主会话私有方向：优先保障迁移零丢数。\n- 搬迁后新增：退回旧版也要保留这条。',
  );

  const downgradeOutcome = await downgradeProjectMemoryToLegacy({
    ...dedicatedOpts,
    projectsDataDir,
    liveProjects: service.firstMate.liveMigrationPort(),
    restoreLeadInstructions: true,
  });
  assert.equal(downgradeOutcome.status, 'downgraded');
  assert.ok((downgradeOutcome.restoredProjects ?? 0) >= 1);
  assert.ok(downgradeOutcome.backupDisplayPath);
  const downgradedTeamA = await readFile(teamAPath, 'utf8');
  assert.match(downgradedTeamA, /搬迁后新增：退回旧版也要保留这条/);
  assert.match(downgradedTeamA, /共享规则：所有成员必须跑单元测试/);

  // Re-upgrading after downgrade picks up edits made while downgraded!
  const reUpgrade = await migrateProjectMemoryToDedicatedRoot({
    ...dedicatedOpts,
    projectsDataDir,
    liveProjects: service.firstMate.liveMigrationPort(),
  });
  assert.equal(reUpgrade.status, 'completed');
  assert.match(
    await readFile(firstMateMemoryPath(dirA), 'utf8'),
    /搬迁后新增：退回旧版也要保留这条/,
  );
});

test('migration resumes cleanly from a checkpoint before commit', async (t) => {
  const { home, profileDir, projectsDataDir, workspace } = await tempEnv(t);
  const dedicatedOpts = { home, platform: 'darwin' as const, env: {}, profileDir };

  const service = await ProjectService.open(projectsDataDir, () => undefined, undefined, {
    dedicatedRoot: dedicatedOpts,
  });
  const proj = await service.create({
    name: 'CrashResume',
    goal: 'Survive crash mid-migration',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  const teamPath = join(projectsDataDir, proj.id, 'TEAM.md');
  await writeFile(
    teamPath,
    renderTeam({
      rules: ['Rule：Keep safe.'],
      leadRules: ['Lead：Survive crash cleanly.'],
      decisions: [],
      routing: [],
    }),
    'utf8',
  );

  // Interrupt at commit stage -> resume completes cleanly!
  const interruptAt: MigrationStage = 'commit';
  await assert.rejects(
    migrateProjectMemoryToDedicatedRoot({
      ...dedicatedOpts,
      projectsDataDir,
      hooks: {
        onBeforeStage(stage) {
          if (stage === interruptAt) throw new MigrationInterruptedError(stage);
        },
      },
    }),
    MigrationInterruptedError,
  );
  const resumed = await migrateProjectMemoryToDedicatedRoot({
    ...dedicatedOpts,
    projectsDataDir,
    liveProjects: service.firstMate.liveMigrationPort(),
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.resumedFrom, 'commit');
  const dir = service.firstMate.directory.projectDirOf(proj.id)!;
  assert.match(await readFile(firstMateMemoryPath(dir), 'utf8'), /Survive crash cleanly/);
});

test('an interrupted Project migration and its undo leave another Project intact', async (t) => {
  const { home, profileDir, projectsDataDir, workspace } = await tempEnv(t);
  const dedicatedOpts = { home, platform: 'darwin' as const, env: {}, profileDir };
  const service = await ProjectService.open(projectsDataDir, () => undefined, undefined, {
    dedicatedRoot: dedicatedOpts,
  });
  const seed = async (name: string) => {
    const project = await service.create({
      name,
      goal: 'Keep migration scoped',
      cwd: workspace,
      lead: { provider: 'droid' },
    });
    await writeFile(
      join(projectsDataDir, project.id, 'TEAM.md'),
      renderTeam({
        rules: ['Shared rule'],
        leadRules: [`Private ${name}`],
        decisions: [],
        routing: [],
      }),
    );
    return project.id;
  };
  const first = await seed('First');
  const second = await seed('Second');
  const options = {
    ...dedicatedOpts,
    projectsDataDir,
    liveProjects: service.firstMate.liveMigrationPort(),
  };
  await assert.rejects(
    migrateProjectMemoryToDedicatedRoot({
      ...options,
      projectId: first,
      hooks: {
        onBeforeStage(stage) {
          if (stage === 'retire_source') throw new MigrationInterruptedError(stage);
        },
      },
    }),
    MigrationInterruptedError,
  );
  assert.equal(
    (await migrateProjectMemoryToDedicatedRoot({ ...options, projectId: second })).status,
    'completed',
  );
  const resumed = await migrateProjectMemoryToDedicatedRoot({ ...options, projectId: first });
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.resumedFrom, 'retire_source');
  await undoProjectMemoryMigration({ ...options, projectId: first });
  assert.match((await service.readFile(first, 'TEAM.md')).content, /Private First/);
  assert.doesNotMatch((await service.readFile(second, 'TEAM.md')).content, /Private Second/);
  assert.match((await service.firstMate.readForUser(second)).content, /Private Second/);

  await service.firstMate.write(second, 'New user edit');
  await assert.rejects(
    undoProjectMemoryMigration({ ...options, projectId: second }),
    /newer version was preserved/,
  );
  assert.equal((await service.firstMate.readForUser(second)).content, 'New user edit');
});

test('project bridge exposes preview, run, undo, and downgrade migration commands end-to-end', async (t) => {
  const { home, profileDir, projectsDataDir, workspace } = await tempEnv(t);
  const dedicatedOpts = { home, platform: 'darwin' as const, env: {}, profileDir };
  const service = await ProjectService.open(projectsDataDir, () => undefined, undefined, {
    dedicatedRoot: dedicatedOpts,
  });
  const proj = await service.create({
    name: 'BridgeMig',
    goal: 'Test bridge commands',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  await writeFile(
    join(projectsDataDir, proj.id, 'TEAM.md'),
    renderTeam({
      rules: ['Shared：Always run checks.'],
      leadRules: ['Private：Bridge migration rule.'],
      decisions: [],
      routing: [],
    }),
    'utf8',
  );

  const events: unknown[] = [];
  const handle = createProjectCommandHandler(
    async () => ({
      projects: service,
      runtime: {} as never,
    }),
    (ev) => events.push(ev),
  );

  await handle({
    type: 'project.memory_migration.preview',
    requestId: 'req-prev',
    projectId: proj.id,
  });
  const prevReply = events.at(-1) as { type: string; ok: boolean; preview?: { needed: boolean } };
  assert.equal(prevReply.type, 'project.memory_migration.preview.result');
  assert.equal(prevReply.ok, true);
  assert.equal(prevReply.preview?.needed, true);

  await handle({ type: 'project.memory_migration.run', requestId: 'req-run', projectId: proj.id });
  const runReply = events.at(-1) as { type: string; ok: boolean; outcome?: { status: string } };
  assert.equal(runReply.type, 'project.memory_migration.result');
  assert.equal(runReply.ok, true);
  assert.equal(runReply.outcome?.status, 'completed');
  assert.match((await service.firstMate.readForUser(proj.id)).content, /Bridge migration rule/);

  const restarted = createProjectCommandHandler(
    async () => ({ projects: service, runtime: {} as never }),
    (event) => events.push(event),
  );
  await restarted({
    type: 'project.memory_migration.run',
    requestId: 'req-run',
    projectId: proj.id,
  });
  assert.deepEqual(events.at(-1), runReply);
  await restarted({
    type: 'project.memory_migration.downgrade',
    requestId: 'req-export',
    projectId: proj.id,
  });
  assert.match(JSON.stringify(events.at(-1)), /downgraded/);
  assert.doesNotMatch(
    (await service.readFile(proj.id, 'TEAM.md')).content,
    /Bridge migration rule/,
  );

  await handle({
    type: 'project.memory_migration.undo',
    requestId: 'req-undo',
    projectId: proj.id,
  });
  const undoReply = events.at(-1) as { type: string; ok: boolean; outcome?: { status: string } };
  assert.equal(undoReply.type, 'project.memory_migration.result');
  assert.equal(undoReply.ok, true);
  assert.equal(undoReply.outcome?.status, 'undone');
});

async function migratable(t: TestContext) {
  const { home, profileDir, projectsDataDir, workspace } = await tempEnv(t);
  const dedicatedOpts = { home, platform: 'darwin' as const, env: {}, profileDir };
  const service = await ProjectService.open(projectsDataDir, () => undefined, undefined, {
    dedicatedRoot: dedicatedOpts,
  });
  const { id } = await service.create({
    name: 'Synthetic',
    goal: 'Keep every edit',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  // Projects from before private memory have no directory of their own yet.
  await service.firstMate.onProjectDeleted(id);
  const folder = join(projectsDataDir, id);
  const team = (rules: string[], leadRules: string[]) =>
    writeFile(
      join(folder, 'TEAM.md'),
      renderTeam({ rules, leadRules, decisions: [], routing: [] }),
    );
  await team(['Shared rule'], ['Private one']);
  const options = {
    ...dedicatedOpts,
    projectsDataDir,
    projectId: id,
    liveProjects: service.firstMate.liveMigrationPort(),
  };
  const interruptAt = (at: MigrationStage) =>
    assert.rejects(
      migrateProjectMemoryToDedicatedRoot({
        ...options,
        hooks: {
          onBeforeStage(stage) {
            if (stage === at) throw new MigrationInterruptedError(stage);
          },
        },
      }),
      MigrationInterruptedError,
    );
  const teamText = async () => (await service.readFile(id, 'TEAM.md')).content;
  return { home, service, id, folder, team, options, interruptAt, teamText };
}

test('an interrupted migration picks up memory edited before it resumes', async (t) => {
  for (const stage of ['backup', 'stage', 'verify', 'commit', 'retire_source'] as const) {
    const p = await migratable(t);
    await p.interruptAt(stage);
    if (stage !== 'retire_source') await p.team(['Shared rule'], ['Private one', 'Private two']);
    const run = await migrateProjectMemoryToDedicatedRoot(p.options);
    assert.equal(run.status, 'completed', stage);
    const { content } = await p.service.firstMate.readForUser(p.id);
    assert.match(content, /Private one/, stage);
    if (stage !== 'retire_source') assert.match(content, /Private two/, stage);
    assert.doesNotMatch(await p.teamText(), /Private/, stage);
  }
});

test('undo works after a rename and keeps shared rules edited since the migration', async (t) => {
  const p = await migratable(t);
  await migrateProjectMemoryToDedicatedRoot(p.options);
  await p.team(['Shared rule', 'Added later'], []);
  await p.service.rename(p.id, 'Renamed');
  const undone = await undoProjectMemoryMigration(p.options);
  assert.equal(undone.status, 'undone');
  assert.match(await p.teamText(), /Shared rule[^]*Added later[^]*Private one/);
  assert.equal(await p.service.firstMate.readForLead(p.id), undefined);
  await p.service.firstMate.write(p.id, 'Written after undo');
  assert.equal(
    (await migrateProjectMemoryToDedicatedRoot(p.options)).status,
    'completed',
    'migrates again after undo',
  );
  assert.match(
    (await p.service.firstMate.readForUser(p.id)).content,
    /Written after undo[^]*Private one/,
  );
});

test('a second migration adds to the private archive and its undo keeps the first', async (t) => {
  const p = await migratable(t);
  const history = join(p.folder, 'notes', 'from-memory.md');
  const archive = async () => {
    const { entries = [] } = (await p.service.firstMate.directory.readPrivateArchive(p.id)) ?? {};
    return entries.map(({ text }) => text);
  };
  await mkdir(join(p.folder, 'notes'), { recursive: true });
  await writeFile(history, '- First archived\n');
  await migrateProjectMemoryToDedicatedRoot(p.options);
  assert.deepEqual(await archive(), ['First archived']);

  await writeFile(history, '- Second archived\n');
  assert.equal(
    (await readProjectContext(p.service, p.id)).firstMateMemory?.migrationNeeded,
    undefined,
  );
  await p.team(['Shared rule'], ['Private two']);
  await migrateProjectMemoryToDedicatedRoot(p.options);
  assert.deepEqual(await archive(), ['First archived', 'Second archived']);

  await writeFile(history, '- Moved out later\n');
  await undoProjectMemoryMigration(p.options);
  assert.deepEqual(await archive(), ['First archived']);
  assert.match(await p.teamText(), /Private two/);
  assert.equal(await readFile(history, 'utf8'), '- Second archived\n- Moved out later\n');
  assert.match((await p.service.firstMate.readForUser(p.id)).content, /^- Private one$/);
});

test('deleting a Project deletes its migration copies too', async (t) => {
  const p = await migratable(t);
  await migrateProjectMemoryToDedicatedRoot(p.options);
  const copies = join(p.home, '.droidex', '.migration');
  assert.notDeepEqual(await readdir(copies), []);
  await p.service.delete(p.id);
  assert.deepEqual(await readdir(copies), []);
});
