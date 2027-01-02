import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  FIRST_MATE_MEMORY_MAX_CHARS,
  countFirstMateMemoryChars,
  promptFileRange,
} from '@droidex/protocol';
import { deferred } from '../testing/deferred.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { projectRuntime } from '../testing/projectRuntimeFixture.js';
import {
  FIRST_MATE_MEMORY_FILE,
  ProjectFirstMateDirectory,
  firstMateMemoryPath,
} from './firstMateDirectory.js';
import {
  FirstMateMemoryInvalidError,
  FirstMateMemoryLimitError,
  validateFirstMateMemoryContent,
} from './firstMateMemory.js';
import { LEAD_SEGMENT_AGE } from './leadSegment.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';
import { changeProjectContext, readProjectContext, readProjectStart } from './projectStartPack.js';

async function makeTempDir(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Builds a string with Markdown headings, Chinese, spaces, newlines, and surrogate-pair emoji totaling `target` Unicode code points. */
function buildExactUnicodeSample(target: number): string {
  const header = '# 负责人记忆 🚀\n\n## 协调决定 𠀀\n- 保持本地测试隔离，绝不触碰真实资料。\n';
  const baseCount = Array.from(header).length;
  assert.ok(target >= baseCount, `target ${String(target)} must be >= ${String(baseCount)}`);
  const remaining = target - baseCount;
  // Mix surrogate-pair emoji (length 2 in UTF-16, 1 Unicode code point), CJK, space, and newline.
  const unit = ['汉', ' ', '🚀', '\n', 'a', '𠀀'];
  let pad = '';
  for (let i = 0; i < remaining; i += 1) {
    pad += unit[i % unit.length];
  }
  const result = header + pad;
  assert.equal(Array.from(result).length, target);
  return result;
}

test('dedicated storage path supports prod, dev, env overrides, Chinese/spaces, Windows names, collisions, rename, and safe delete', async (t) => {
  const home = await makeTempDir(t, 'droidex-fm-paths-');
  const workspace = join(home, 'workspace');
  await mkdir(workspace, { recursive: true });

  // Prod profile -> ~/.droidex/project/<项目名>/FirstMateMemory.md
  const prodProfile = join(home, 'Library', 'Application Support', 'DROIDEX');
  const prodProjects = await ProjectService.open(
    join(prodProfile, 'projects'),
    () => undefined,
    undefined,
    { dedicatedRoot: { home, platform: 'darwin', env: {}, profileDir: prodProfile } },
  );
  const p1 = await prodProjects.create({
    name: '核心 发布 项目',
    goal: 'Test prod path',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  await prodProjects.firstMate.write(p1.id, '# 核心记忆\n- 正式版路径测试');
  const p1Dir = prodProjects.firstMate.directory.projectDirOf(p1.id);
  assert.equal(p1Dir, join(home, '.droidex', 'project', '核心 发布 项目'));
  assert.equal(
    await readFile(firstMateMemoryPath(p1Dir), 'utf8'),
    '# 核心记忆\n- 正式版路径测试',
  );

  // Dev profile -> ~/.droidex/profiles/dev/project/<项目名>/FirstMateMemory.md
  const devProfile = join(home, 'Library', 'Application Support', 'DROIDEX Dev');
  const devProjects = await ProjectService.open(
    join(devProfile, 'projects'),
    () => undefined,
    undefined,
    { dedicatedRoot: { home, platform: 'darwin', env: {}, profileDir: devProfile } },
  );
  const devP = await devProjects.create({
    name: '核心 发布 项目',
    goal: 'Test dev path',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  await devProjects.firstMate.write(devP.id, '# Dev 记忆');
  const devDir = devProjects.firstMate.directory.projectDirOf(devP.id);
  assert.equal(devDir, join(home, '.droidex', 'profiles', 'dev', 'project', '核心 发布 项目'));
  assert.equal(await readFile(firstMateMemoryPath(devDir), 'utf8'), '# Dev 记忆');
  // Prod file untouched!
  assert.equal(
    await readFile(firstMateMemoryPath(p1Dir), 'utf8'),
    '# 核心记忆\n- 正式版路径测试',
  );

  // Pre-existing unowned bystander folder must NEVER be taken over; duplicate name gets `--<shortId>`.
  const bystanderDir = join(home, '.droidex', 'project', 'ExistingFolder');
  await mkdir(bystanderDir, { recursive: true });
  await writeFile(join(bystanderDir, 'bystander.txt'), 'do-not-touch');
  const p2 = await prodProjects.create({
    name: 'ExistingFolder',
    goal: 'Do not take over existing folder',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  const p2Dir = prodProjects.firstMate.directory.projectDirOf(p2.id);
  assert.ok(p2Dir && p2Dir !== bystanderDir);
  assert.match(p2Dir, /ExistingFolder--[a-z0-9]{8}$/);
  assert.equal(await readFile(join(bystanderDir, 'bystander.txt'), 'utf8'), 'do-not-touch');

  // Windows reserved name gets safe suffixed folder
  const pCon = await prodProjects.create({
    name: 'CON',
    goal: 'Safe Windows naming',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  const conDir = prodProjects.firstMate.directory.projectDirOf(pCon.id);
  assert.ok(conDir);
  assert.match(conDir, /CON--[a-z0-9]{8}$/);

  // Rename preserves memory and follows new display name (including case-only rename)
  await prodProjects.firstMate.write(p2.id, '# Renamed memory');
  await prodProjects.rename(p2.id, 'Alpha Project');
  const alphaDir = prodProjects.firstMate.directory.projectDirOf(p2.id);
  assert.equal(alphaDir, join(home, '.droidex', 'project', 'Alpha Project'));
  assert.equal(await readFile(firstMateMemoryPath(alphaDir), 'utf8'), '# Renamed memory');
  await prodProjects.rename(p2.id, 'alpha project');
  const lowerDir = prodProjects.firstMate.directory.projectDirOf(p2.id);
  assert.equal(lowerDir, join(home, '.droidex', 'project', 'alpha project'));
  assert.equal(await readFile(firstMateMemoryPath(lowerDir), 'utf8'), '# Renamed memory');

  // Deleting p2 removes ONLY its owned directory; creating a new project with the same name gets fresh empty memory.
  await prodProjects.delete(p2.id);
  assert.equal(existsSync(lowerDir), false);
  const p2New = await prodProjects.create({
    name: 'alpha project',
    goal: 'Brand new project reusing name',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  assert.equal(await prodProjects.firstMate.readForLead(p2New.id), undefined);

  // Explicit DROIDEX_DATA_ROOT + DROIDEX_PROFILE_CHANNEL override
  const customRoot = join(home, 'override-root');
  const overrideProjects = await ProjectService.open(
    join(home, 'isolated-profile', 'projects'),
    () => undefined,
    undefined,
    {
      dedicatedRoot: {
        home,
        platform: 'darwin',
        env: { DROIDEX_DATA_ROOT: customRoot, DROIDEX_PROFILE_CHANNEL: 'dev' },
        profileDir: join(home, 'isolated-profile'),
      },
    },
  );
  const ovP = await overrideProjects.create({
    name: 'Override Test',
    goal: 'Env override',
    cwd: workspace,
    lead: { provider: 'droid' },
  });
  assert.equal(
    overrideProjects.firstMate.directory.projectDirOf(ovP.id),
    join(customRoot, 'project', 'Override Test'),
  );
});

test('2000-character exact Unicode code-point boundary (1999, 2000, 2001) rejects >2000 without truncating and preserves last valid version', async (t) => {
  const base = await makeTempDir(t, 'droidex-fm-limit-');
  const workspace = join(base, 'repo');
  await mkdir(workspace, { recursive: true });
  const projects = await ProjectService.open(join(base, 'projects'), () => undefined);
  const proj = await projects.create({
    name: 'LimitCheck',
    goal: 'Check 1999 / 2000 / 2001 boundary',
    cwd: workspace,
    lead: { provider: 'droid' },
  });

  const sample1999 = buildExactUnicodeSample(1999);
  const sample2000 = buildExactUnicodeSample(2000);
  const sample2001 = buildExactUnicodeSample(2001);

  assert.equal(countFirstMateMemoryChars(sample1999), 1999);
  assert.equal(countFirstMateMemoryChars(sample2000), 2000);
  assert.equal(countFirstMateMemoryChars(sample2001), 2001);
  // Surrogate-pair emojis mean UTF-16 `.length` > 2000 even when Unicode code points === 2000!
  assert.ok(sample2000.length > 2000, 'sample2000 must include surrogate pairs so UTF-16 length > 2000');

  // CRLF normalizes to LF before counting so \r\n counts as 1 newline code point, not 2.
  const crlf2000 = sample2000.replaceAll('\n', '\r\n');
  assert.equal(countFirstMateMemoryChars(crlf2000), 2000);

  // 1999 saves cleanly via ProjectContext change path.
  const ctx0 = await readProjectContext(projects, proj.id);
  assert.ok(ctx0.firstMateMemory);
  await changeProjectContext(projects, proj.id, {
    kind: 'first-mate-memory',
    text: sample1999,
    baseVersion: ctx0.firstMateMemory.version,
  });
  const ctx1999 = await readProjectContext(projects, proj.id);
  assert.equal(ctx1999.firstMateMemory?.chars, 1999);
  assert.equal(ctx1999.firstMateMemory?.content, sample1999);

  // 2000 (including CRLF input) saves cleanly and normalizes to LF.
  await changeProjectContext(projects, proj.id, {
    kind: 'first-mate-memory',
    text: crlf2000,
    baseVersion: ctx1999.firstMateMemory!.version,
  });
  const ctx2000 = await readProjectContext(projects, proj.id);
  assert.equal(ctx2000.firstMateMemory?.chars, 2000);
  assert.equal(ctx2000.firstMateMemory?.maxChars, FIRST_MATE_MEMORY_MAX_CHARS);
  assert.equal(ctx2000.firstMateMemory?.content, sample2000);

  const projectDir = projects.firstMate.directory.projectDirOf(proj.id)!;
  const diskBefore2001 = await readFile(firstMateMemoryPath(projectDir), 'utf8');
  assert.equal(diskBefore2001, sample2000);

  // 2001 MUST reject, MUST NOT truncate, and MUST preserve the previous valid 2000-char version on disk!
  await assert.rejects(
    changeProjectContext(projects, proj.id, {
      kind: 'first-mate-memory',
      text: sample2001,
      baseVersion: ctx2000.firstMateMemory!.version,
    }),
    (err: unknown) => {
      assert.ok(err instanceof FirstMateMemoryLimitError);
      assert.equal(err.chars, 2001);
      assert.equal(err.maxChars, 2000);
      assert.match(err.message, /2,001.*2,000/);
      return true;
    },
  );
  const diskAfter2001 = await readFile(firstMateMemoryPath(projectDir), 'utf8');
  assert.equal(diskAfter2001, sample2000, 'previous valid 2000-char file must remain byte-for-byte intact');
  assert.equal((await projects.firstMate.readForLead(proj.id))?.content, sample2000);

  // Stale baseVersion is rejected cleanly without overwriting disk.
  await assert.rejects(
    projects.firstMate.write(proj.id, 'Stale overwrite', {
      baseVersion: ctx1999.firstMateMemory!.version,
    }),
    /changed since you read it/,
  );
  assert.equal(await readFile(firstMateMemoryPath(projectDir), 'utf8'), sample2000);

  // Direct validator rejects 2001 cleanly.
  assert.throws(() => validateFirstMateMemoryContent(sample2001), FirstMateMemoryLimitError);

  // External manual tampering to 2001 chars on disk: never injected, never truncated, falls back to last-valid 2000 copy.
  await writeFile(firstMateMemoryPath(projectDir), sample2001, 'utf8');
  const leadRead = await projects.firstMate.readForLead(proj.id);
  assert.equal(leadRead?.content, sample2000);
  assert.equal(leadRead?.fallbackToLastValid, true);
  // Disk still holds untouched user edit (not silently truncated!).
  assert.equal(await readFile(firstMateMemoryPath(projectDir), 'utf8'), sample2001);
  // Rotation validation rejects externally oversized file instead of blindly proceeding.
  await assert.rejects(projects.firstMate.validateForRotation(proj.id), FirstMateMemoryLimitError);

  // External invalid UTF-8 bytes on disk are rejected strictly.
  await writeFile(firstMateMemoryPath(projectDir), Buffer.from([0xff, 0xfe, 0xfd]));
  await assert.rejects(projects.firstMate.validateForRotation(proj.id), FirstMateMemoryInvalidError);
  // Symlink replacing FirstMateMemory.md is refused.
  const decoy = join(base, 'decoy.md');
  await writeFile(decoy, 'decoy');
  await rm(firstMateMemoryPath(projectDir), { force: true });
  await symlink(decoy, firstMateMemoryPath(projectDir));
  await assert.rejects(projects.firstMate.validateForRotation(proj.id), /symlink/i);
  await rm(firstMateMemoryPath(projectDir), { force: true });
});

async function startLeadForRotation(t: TestContext) {
  const fixture = await projectRuntime();
  const { h, runtime, id, historyLoaded } = fixture;
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const old = new FakeFactorySession('old-lead', {}, h.calls);
  h.runtime.createQueue.push(old);
  historyLoaded.resolve();
  await runtime.start();
  const receipt = await runtime.deliver(id, 'Bootstrap lead', () => true);
  assert.equal(receipt.status, 'accepted');
  await receipt.settled;
  const summary = h.manager.registry.getCanonicalSummary('old-lead');
  assert.ok(summary);
  return { ...fixture, old, summary };
}

test('periodic rotation scenario 1 & 3: 15 compactions across restart triggers FirstMateMemory.md consolidation before seamless rotation and preserves queue & private handoff', async (t) => {
  const { h, runtime, projects, id, old, summary } = await startLeadForRotation(t);
  const { appSessionId } = summary;
  await projects.firstMate.write(id, '# 初始记忆\n- 里程碑 A 已确认');

  // Record 14 compactions before simulated restart.
  for (let i = 1; i <= 14; i += 1) {
    await runtime.notifyCompaction(appSessionId, `comp-${String(i)}`);
  }
  assert.equal(projects.find(id)?.leadSegment?.completions.length, 14);

  // Verify persistence on disk across reload (simulated restart!).
  const reloaded = await ProjectService.open(join(h.home, 'projects'), () => undefined);
  assert.equal(reloaded.find(id)?.leadSegment?.completions.length, 14);
  assert.equal(reloaded.find(id)?.leadSegment?.startedAt, projects.find(id)?.leadSegment?.startedAt);

  // Wire isolated maintenance ask so consolidation updates FirstMateMemory.md within 2,000 chars.
  let askCalls = 0;
  const updatedMemory = '# 整理后的负责人记忆\n- 里程碑 A 已确认\n- 第 15 次压缩前完成整理';
  (runtime.leadContinuity as unknown as { port: { ask?: unknown } }).port.ask = async () => {
    askCalls += 1;
    return { text: JSON.stringify({ memory: updatedMemory }) };
  };

  // Trigger 15th compaction -> next turn organizes memory first, then seamlessly rotates keeping appSessionId.
  await runtime.notifyCompaction(appSessionId, 'comp-15');
  assert.equal(projects.find(id)?.leadSegment?.completions.length, 15);

  const open = deferred();
  const opening = deferred();
  const next = new FakeFactorySession('rotated-after-15', {}, h.calls);
  h.runtime.createQueue.push(next);
  const create = h.runtime.createSession.bind(h.runtime);
  t.mock.method(h.runtime, 'createSession', async (...args: Parameters<typeof create>) => {
    // Consolidation MUST have happened BEFORE creating replacement provider session!
    assert.equal(askCalls, 1);
    assert.equal((await projects.firstMate.readForLead(id))?.content, updatedMemory);
    opening.resolve();
    await open.promise;
    return create(...args);
  });

  const turn = h.handle({ type: 'session.send', appSessionId, text: 'Trigger rotation turn' });
  await opening.promise;
  // Queue a user message with file attachment while rotation is in flight.
  const fileBlock = { paths: ['design.png'], after: 0 };
  await h.handle({
    type: 'session.send',
    appSessionId,
    text: 'Queued during rotation @design.png',
    fileBlock,
  });
  open.resolve();
  await turn;
  await next.waitForPrompts(2);
  await h.waitForIdle();

  const after = h.manager.registry.getCanonicalSummary(appSessionId);
  assert.equal(after?.appSessionId, appSessionId, 'chat page identity must stay the same');
  assert.equal(after?.providerSessionId, 'rotated-after-15');
  assert.deepEqual(after?.compactedFromProviderSessionIds, ['old-lead']);
  // New provider session received updated FirstMateMemory.md EXACTLY ONCE (in prompt 0, not prompt 1), with NO filesystem path!
  assert.match(next.prompts[0], /整理后的负责人记忆/);
  assert.doesNotMatch(next.prompts[0], /\.droidex|FirstMateMemory\.md/);
  assert.doesNotMatch(next.prompts[1], /整理后的负责人记忆/);
  assert.match(next.prompts[1], /Queued during rotation/);
  assert.ok(promptFileRange(next.prompts[1], fileBlock));
  // No lead-handoff leaked into shared project notes!
  const publicFiles = await projects.files(id);
  assert.equal(
    publicFiles.some(({ path }) => path.includes('lead-handoff')),
    false,
  );
  // Compaction counter reset cleanly on disk.
  const [saved] = await new ProjectStore(join(h.home, 'projects', 'records.json')).load();
  assert.equal(saved.leadSegment?.completions.length, 0);
});

test('periodic rotation scenario 2 & 4: 3-day threshold defers while streaming or awaiting approval, then rotates once idle without losing approvals', async (t) => {
  const { h, runtime, projects, id, old, summary } = await startLeadForRotation(t);
  const { appSessionId } = summary;
  const now = Date.now();
  await projects.firstMate.write(id, '# 三天前记忆');
  await projects.leadSessions.editLeadSegment(
    id,
    summary,
    () => true,
    (seg) => ({ ...seg, startedAt: now - LEAD_SEGMENT_AGE - 1_000 }),
  );

  // Confirm 3-day startedAt survived on disk across reload.
  const reopened = await ProjectService.open(join(h.home, 'projects'), () => undefined);
  assert.equal(reopened.find(id)?.leadSegment?.startedAt, now - LEAD_SEGMENT_AGE - 1_000);

  // 4a: Busy streaming -> rotation does NOT interrupt running turn.
  const liveTurn = old.deferNextStream();
  let askCount = 0;
  (runtime.leadContinuity as unknown as { port: { ask?: unknown } }).port.ask = async () => {
    askCount += 1;
    return { text: JSON.stringify({ memory: '# 三天后整理完成' }) };
  };

  // 4b: Pending approval active -> rotation is deferred while approval is pending!
  let pendingApproval = true;
  t.mock.method(h.manager.interactions, 'hasPending', () => pendingApproval);

  const busySend = h.handle({ type: 'session.send', appSessionId, text: 'While approval pending' });
  await old.waitForPrompts(2);
  assert.equal(askCount, 0, 'must not organize or rotate while approval is pending');
  assert.equal(h.manager.registry.getCanonicalSummary(appSessionId)?.providerSessionId, 'old-lead');
  liveTurn.resolve();
  await busySend;
  await h.waitForIdle();
  assert.equal(h.manager.registry.getCanonicalSummary(appSessionId)?.providerSessionId, 'old-lead');

  // Once pending approval clears and session is idle, next turn organizes and rotates cleanly!
  pendingApproval = false;
  const next = new FakeFactorySession('rotated-after-3d', {}, h.calls);
  h.runtime.createQueue.push(next);
  await h.handle({ type: 'session.send', appSessionId, text: 'Now idle after approval' });
  await next.waitForPrompts(1);
  await h.waitForIdle();

  assert.equal(askCount, 1);
  assert.equal(h.manager.registry.getCanonicalSummary(appSessionId)?.providerSessionId, 'rotated-after-3d');
  assert.equal((await projects.firstMate.readForLead(id))?.content, '# 三天后整理完成');
  assert.match(next.prompts[0], /三天后整理完成/);
});

test('periodic rotation scenario 5: consolidation failure (>2000 chars or error) aborts rotation and preserves original session & previous valid memory', async (t) => {
  const { h, runtime, projects, id, old, summary } = await startLeadForRotation(t);
  const { appSessionId } = summary;
  const previousValid = '# 上一个有效记忆\n- 严禁丢失';
  await projects.firstMate.write(id, previousValid);
  await projects.leadSessions.editLeadSegment(
    id,
    summary,
    () => true,
    (seg) => ({ ...seg, startedAt: Date.now() - LEAD_SEGMENT_AGE - 5_000 }),
  );

  // Consolidation returns 2001 Unicode characters -> MUST reject without truncating AND abort rotation!
  const oversized2001 = buildExactUnicodeSample(2001);
  (runtime.leadContinuity as unknown as { port: { ask?: unknown } }).port.ask = async () => ({
    text: JSON.stringify({ memory: oversized2001 }),
  });

  const createSpy = t.mock.method(h.runtime, 'createSession');
  await h.handle({ type: 'session.send', appSessionId, text: 'Keep running on old session' });
  await h.waitForIdle();

  // Rotation was ABORTED: createSession was NEVER called!
  assert.equal(createSpy.mock.callCount(), 0);
  // Original provider session stays bound and handled the user's message cleanly.
  assert.equal(h.manager.registry.getCanonicalSummary(appSessionId)?.providerSessionId, 'old-lead');
  assert.match(old.prompts.at(-1) ?? '', /Keep running on old session/);
  // Previous valid FirstMateMemory.md is completely intact and NOT truncated!
  assert.equal((await projects.firstMate.readForLead(id))?.content, previousValid);
  const dir = projects.firstMate.directory.projectDirOf(id)!;
  assert.equal(await readFile(firstMateMemoryPath(dir), 'utf8'), previousValid);
  // Clear status event emitted once.
  assert.equal(
    h.events.some(
      (event) =>
        event.type === 'event.appended' &&
        event.event.kind === 'status' &&
        event.event.text?.includes('2,001'),
    ),
    true,
  );
  // Lead start pack STILL reads previousValid cleanly.
  assert.match((await readProjectStart(projects, id, 'lead')).text, /上一个有效记忆/);
});

test('ProjectFirstMateDirectory enforces single-writer lock across concurrent managers', async (t) => {
  const dir = await makeTempDir(t, 'droidex-fm-lock-');
  const first = await ProjectFirstMateDirectory.open({ profileDir: dir, holdLock: true });
  t.after(() => first.close());
  await assert.rejects(
    ProjectFirstMateDirectory.open({ profileDir: dir, holdLock: true }),
    /active writer/,
  );
});
