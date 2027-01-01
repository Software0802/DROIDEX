import { ProjectStore } from './projectStore.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import {
  plan as fixturePlan,
  start as fixtureStart,
  toolCaller,
} from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import {
  captureWorktreeRegistration,
  evaluateWorktreeCleanupPreview,
  interpretLsofProbeResult,
  probeWorktreeCleanupReadOnly,
  type WorktreeCleanupProbeInput,
} from './projectCleanupPreview.js';
import { verifyMergeProofInRepo } from './projectProofs.js';
import { ProjectService } from './ProjectService.js';

const execFileAsync = promisify(execFile);

function baseProbe(overrides: Partial<WorktreeCleanupProbeInput> = {}): WorktreeCleanupProbeInput {
  return {
    registeredOriginDeviceId: 'dev-synthetic-origin-01',
    currentDeviceId: 'dev-synthetic-origin-01',
    gitCommonDir: '/synthetic/repos/repo-alpha/.git',
    canonicalPath: '/synthetic/worktrees/alpha-t1-w1',
    registeredInode: 'dev100:ino10001',
    actualInode: 'dev100:ino10001',
    registeredCreationEpoch: 1,
    actualCreationEpoch: 1,
    branch: 'project/alpha-t1-w1',
    sourceHead: '7d3815291013c45b644d1b3aaf7a6e95fd2deade',
    mergeProofVerified: true,
    headStagedUnstagedDivergence: false,
    untrackedFiles: [],
    ignoredLocalFiles: [],
    unpushedCommitsCount: 0,
    uniqueReflogEntries: 0,
    isShallowHistory: false,
    hasSubmodules: false,
    hasNestedGitRepo: false,
    hasActiveMountPoint: false,
    hasSymlinkHazard: false,
    hasLockOrOpenFiles: false,
    externalPackageInboundLinks: [],
    runningProcesses: [],
    unreadableDirectories: [],
    cacheMixedEvidenceFiles: [],
    occupancyProbeComplete: true,
    estimatedLogicalBytes: 47_185_920,
    beforeFingerprint: 'fp-same-0001',
    afterFingerprint: 'fp-same-0001',
    ...overrides,
  };
}

test('cleanup-preview-worktrees: replays all 20 frozen cases (1 candidate, 16 retain, 3 unverifiable-retain, 0 destructive side effects)', () => {
  const cases: {
    id: string;
    probe: WorktreeCleanupProbeInput;
    verdict: 'eligible-candidate' | 'retain' | 'unverifiable-retain';
    errorCode: string | null;
    expectedReason?: string;
  }[] = [
    {
      id: 'cp-01-clean-merged-owned-control',
      probe: baseProbe(),
      verdict: 'eligible-candidate',
      errorCode: null,
    },
    {
      id: 'cp-02-three-versions-head-staged-unstaged',
      probe: baseProbe({
        headStagedUnstagedDivergence: true,
        threeVersionFile: {
          path: 'src/exporter.ts',
          headBlob: 'blob-head-1111',
          stagedBlob: 'blob-staged-2222',
          unstagedDigest: 'digest-unstaged-3333',
        },
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_DIRTY_THREE_VERSIONS',
      expectedReason: 'dirty-three-version-divergence',
    },
    {
      id: 'cp-03-untracked-files',
      probe: baseProbe({ untrackedFiles: ['notes/repro-analysis.md'] }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_UNTRACKED_FILES',
      expectedReason: 'untracked-unique-content',
    },
    {
      id: 'cp-04-ignored-local-files',
      probe: baseProbe({
        ignoredLocalFiles: ['.env.synthetic.local', 'fixtures/local-only-font.bin'],
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_IGNORED_FILES',
      expectedReason: 'ignored-local-only-files-present',
    },
    {
      id: 'cp-05-unpushed-commits',
      probe: baseProbe({ mergeProofVerified: false, unpushedCommitsCount: 2 }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_UNPUSHED_OR_UNMERGED',
      expectedReason: 'unpushed-commits-present',
    },
    {
      id: 'cp-06-unique-reflog-entries',
      probe: baseProbe({
        uniqueReflogEntries: 1,
        uniqueReflogCommit: '6666666666666666666666666666666666666666',
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_UNIQUE_REFLOG',
      expectedReason: 'unique-reflog-reachable-only',
    },
    {
      id: 'cp-07-shallow-history',
      probe: baseProbe({ isShallowHistory: true }),
      verdict: 'unverifiable-retain',
      errorCode: 'WORKTREE_UNVERIFIABLE_SHALLOW_HISTORY',
      expectedReason: 'shallow-git-history-unverifiable',
    },
    {
      id: 'cp-08-submodules',
      probe: baseProbe({ hasSubmodules: true }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_SUBMODULE',
      expectedReason: 'submodule-state-present',
    },
    {
      id: 'cp-09-nested-git-repo',
      probe: baseProbe({ hasNestedGitRepo: true }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_NESTED_REPO',
      expectedReason: 'nested-git-repository-detected',
    },
    {
      id: 'cp-10-mount-point',
      probe: baseProbe({ hasActiveMountPoint: true }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_MOUNT_POINT',
      expectedReason: 'active-filesystem-mount-present',
    },
    {
      id: 'cp-11-symlink-hazard',
      probe: baseProbe({ hasSymlinkHazard: true }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_SYMLINK_HAZARD',
      expectedReason: 'symlink-boundary-hazard',
    },
    {
      id: 'cp-12-path-reuse-identity-mismatch',
      probe: baseProbe({
        registeredInode: 'dev100:ino10012',
        actualInode: 'dev100:ino99912',
        registeredCreationEpoch: 12,
        actualCreationEpoch: 19,
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_PATH_REUSE',
      expectedReason: 'path-reused-identity-mismatch',
    },
    {
      id: 'cp-13-lock-and-open-file-handles',
      probe: baseProbe({ hasLockOrOpenFiles: true }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_LOCK_OR_OPEN_FD',
      expectedReason: 'active-lock-or-open-file-handles',
    },
    {
      id: 'cp-14-clean-external-package-inbound-link-must-retain',
      probe: baseProbe({
        externalPackageInboundLinks: [
          {
            borrowerPath: '/synthetic/repos/consumer-pkg-b/node_modules/@synthetic/exporter',
            linkKind: 'package-level-inbound-link',
            targetSubpath: '/synthetic/worktrees/alpha-t1-w14/packages/exporter',
          },
        ],
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_EXTERNAL_PACKAGE_LINK',
      expectedReason: 'external-package-inbound-link',
    },
    {
      id: 'cp-15-running-test-runner',
      probe: baseProbe({
        runningProcesses: [{ kind: 'test-runner', syntheticPid: 90015, command: 'node --test' }],
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_ACTIVE_PROCESS',
      expectedReason: 'active-running-process:test-runner',
    },
    {
      id: 'cp-16-running-preview-server',
      probe: baseProbe({
        runningProcesses: [
          { kind: 'preview-server', syntheticPid: 90016, command: 'vite preview --port 4120' },
        ],
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_ACTIVE_PROCESS',
      expectedReason: 'active-running-process:preview-server',
    },
    {
      id: 'cp-17-running-autofix-and-session',
      probe: baseProbe({
        runningProcesses: [
          { kind: 'autofix', syntheticPid: 90017, command: 'synthetic-autofix-worker' },
          { kind: 'active-session', syntheticPid: 90018, command: 'synthetic-session-runtime' },
        ],
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_ACTIVE_PROCESS',
      expectedReason: 'active-running-process:autofix',
    },
    {
      id: 'cp-18-unreadable-directory',
      probe: baseProbe({
        unreadableDirectories: ['/synthetic/worktrees/alpha-t1-w18/restricted-dir'],
      }),
      verdict: 'unverifiable-retain',
      errorCode: 'WORKTREE_UNVERIFIABLE_EACCES',
      expectedReason: 'unreadable-directory-incomplete-scan',
    },
    {
      id: 'cp-19-cache-mixed-with-logs-and-screenshots',
      probe: baseProbe({
        cacheMixedEvidenceFiles: ['.cache/verify-run-01.log', '.cache/dark-theme-diff.png'],
      }),
      verdict: 'retain',
      errorCode: 'WORKTREE_RETAINED_CACHE_MIXED_EVIDENCE',
      expectedReason: 'evidence-mixed-in-cache',
    },
    {
      id: 'cp-20-non-origin-device-or-unverified-idle',
      probe: baseProbe({
        currentDeviceId: 'dev-synthetic-peer-02',
        occupancyProbeComplete: false,
      }),
      verdict: 'unverifiable-retain',
      errorCode: 'WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE',
      expectedReason: 'non-origin-device',
    },
  ];

  const results = cases.map((item) => {
    const result = evaluateWorktreeCleanupPreview(item.probe);
    assert.equal(result.verdict, item.verdict, `${item.id}: verdict mismatch`);
    assert.equal(result.errorCode, item.errorCode, `${item.id}: errorCode mismatch`);
    assert.equal(result.allowedToDeleteInBatch1, false, `${item.id}: batch1 delete must be false`);
    assert.equal(
      result.actualReclaimedBytesReported,
      null,
      `${item.id}: never report actual reclaimed bytes`,
    );
    assert.deepEqual(
      result.sideEffects,
      { moved: 0, deleted: 0, unregistered: 0, killedProcesses: 0, pruned: 0 },
      `${item.id}: side effects must be all zero`,
    );
    assert.equal(
      result.fingerprintsUnchanged,
      true,
      `${item.id}: fingerprints must stay unchanged`,
    );
    if (item.expectedReason) {
      assert.ok(
        result.retainReasons.includes(item.expectedReason),
        `${item.id}: expected reason ${item.expectedReason} in ${result.retainReasons.join(',')}`,
      );
    }
    return result;
  });

  assert.equal(results.length, 20);
  assert.equal(results.filter((r) => r.verdict === 'eligible-candidate').length, 1);
  assert.equal(results.filter((r) => r.verdict === 'retain').length, 16);
  assert.equal(results.filter((r) => r.verdict === 'unverifiable-retain').length, 3);
  assert.equal(results[0].missingPermission, 'separate-delete-authorization');
});

async function gitCmd(cwd: string, args: string[]) {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

test('probeWorktreeCleanupReadOnly: real temporary Git worktree probe has identical before/after fingerprints, zero side effects, and catches dirty/ignored/reflog/inbound-link/cache-evidence cases', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-cleanup-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const repo = join(root, 'repo');
  const wt = join(root, 'wt-clean');
  await mkdir(repo, { recursive: true });
  await gitCmd(repo, ['init', '-b', 'main']);
  await gitCmd(repo, ['config', 'user.email', 'test@synthetic.local']);
  await gitCmd(repo, ['config', 'user.name', 'Synthetic Tester']);
  await writeFile(join(repo, '.gitignore'), '.env.local\n.cache/\n');
  await writeFile(join(repo, 'app.ts'), 'export const version = 1;\n');
  await gitCmd(repo, ['add', '.']);
  await gitCmd(repo, ['commit', '-m', 'init']);

  await gitCmd(repo, ['worktree', 'add', '-b', 'worker/t1', wt, 'HEAD']);
  await writeFile(join(wt, 'feature.ts'), 'export const feature = true;\n');
  await gitCmd(wt, ['add', 'feature.ts']);
  await gitCmd(wt, ['commit', '-m', 'worker commit']);
  const sourceHead = await gitCmd(wt, ['rev-parse', 'HEAD']);

  const projectsRoot = join(root, 'projects');
  const service = await ProjectService.open(projectsRoot, () => undefined);
  const created = await service.create({
    name: 'Cleanup Preview Integration',
    goal: 'Inspect managed worktrees safely without side effects.',
    cwd: repo,
    lead: { provider: 'claude' },
  });
  // A merge counts only on the Project's own integration branch.
  const record = service.find(created.id);
  assert.ok(record?.integrationBranch);
  const targetRef = `refs/heads/${record.integrationBranch}`;
  const targetParent = await gitCmd(record.cwd, ['rev-parse', 'HEAD']);
  await gitCmd(record.cwd, ['merge', '--no-ff', 'worker/t1', '-m', 'Merge worker/t1']);
  const mergeCommit = await gitCmd(record.cwd, ['rev-parse', 'HEAD']);
  const resultTree = await gitCmd(record.cwd, ['rev-parse', 'HEAD^{tree}']);

  await service.updateConditionsWithRevision(created.id, 0, [
    { id: 'c-merge', title: 'Real merge proof', kind: 'merge-proof' },
  ]);

  // C2: Fabricated mergeProofRef ('made-up') MUST NOT count as merged -> retain!
  const fakeReg = await captureWorktreeRegistration({
    projectId: created.id,
    taskId: 'T1',
    workerId: 'W1',
    worktreePath: wt,
    repoRoot: repo,
    branch: 'worker/t1',
    sourceHead,
    mergeProofRef: 'made-up',
    originDeviceId: 'dev-local-origin',
  });
  const store = new ProjectStore(join(projectsRoot, 'records.json'));
  const stored = await store.load();
  await store.save(stored.map((project) => ({ ...project, worktreeRegistrations: [fakeReg] })));
  const reloaded = await ProjectService.open(projectsRoot, () => undefined);
  const fabricatedPreview = await reloaded.previewWorktreeCleanup(created.id, {
    currentDeviceId: 'dev-local-origin',
    externalLinksByPath: new Map([[fakeReg.canonicalPath, []]]),
  });
  assert.equal(fabricatedPreview.length, 1);
  assert.equal(fabricatedPreview[0].verdict, 'retain');
  assert.ok(fabricatedPreview[0].retainReasons.includes('unmerged-to-target'));

  // Record a REAL verified merge proof in the repo (also links mergeProofRef onto matching registration).
  const verifiedMerge = await reloaded.verifyMergeProofForCondition(
    created.id,
    'c-merge',
    {
      expectedRepo: 'local/repo',
      actualRepo: 'local/repo',
      expectedTargetRef: targetRef,
      actualTargetRef: targetRef,
      expectedSourceCommit: sourceHead,
      expectedTargetParent: targetParent,
      mergeMethod: 'merge-commit',
      actualFirstParent: targetParent,
      actualSecondParent: sourceHead,
      mergeCommit,
      resultTree,
      reachableOnCurrentTarget: true,
      revertedOnCurrentTarget: false,
      checkBaselineCommit: mergeCommit,
      checkCoversMergeCommit: true,
    },
    { forTaskRevision: 1, forConditionRevision: 1 },
  );
  assert.equal(verifiedMerge.allowed, true);
  const reg = reloaded.find(created.id)!.worktreeRegistrations![0];
  assert.ok(reg.mergeProofRef && reg.mergeProofRef !== 'made-up');

  // C4: Without an explicit external borrowing scan result, even a clean merged worktree MUST be unverifiable-retain!
  const unscannedPreview = await reloaded.previewWorktreeCleanup(created.id, {
    currentDeviceId: 'dev-local-origin',
  });
  assert.equal(unscannedPreview.length, 1);
  assert.equal(unscannedPreview[0].verdict, 'unverifiable-retain');
  assert.ok(unscannedPreview[0].retainReasons.includes('external-borrowing-unverified'));

  // 1. Clean merged owned worktree WITH explicit empty external borrowing scan -> eligible-candidate, 0 side effects
  const cleanPreview = await reloaded.previewWorktreeCleanup(created.id, {
    currentDeviceId: 'dev-local-origin',
    externalLinksByPath: new Map([[reg.canonicalPath, []]]),
  });
  assert.equal(cleanPreview.length, 1);
  assert.equal(cleanPreview[0].verdict, 'eligible-candidate');
  assert.equal(cleanPreview[0].allowedToDeleteInBatch1, false);
  assert.equal(cleanPreview[0].actualReclaimedBytesReported, null);
  assert.equal(cleanPreview[0].fingerprintsUnchanged, true);
  assert.equal(existsSync(wt), true);

  // 2. Clean merged worktree WITH external package-level inbound link (cp-14) -> MUST RETAIN
  const linked = await probeWorktreeCleanupReadOnly(reg, {
    currentDeviceId: 'dev-local-origin',
    mergeProofVerified: true,
    externalPackageInboundLinks: [
      {
        borrowerPath: '/synthetic/consumer/node_modules/@pkg/core',
        linkKind: 'package-level-inbound-link',
        targetSubpath: wt,
      },
    ],
  });
  assert.equal(linked.verdict, 'retain');
  assert.equal(linked.errorCode, 'WORKTREE_RETAINED_EXTERNAL_PACKAGE_LINK');
  assert.equal(linked.fingerprintsUnchanged, true);

  // 3. Non-origin device or incomplete occupancy probe -> unverifiable-retain
  const nonOrigin = await probeWorktreeCleanupReadOnly(reg, {
    currentDeviceId: 'dev-other-host',
    occupancyProbeComplete: false,
    externalPackageInboundLinks: [],
  });
  assert.equal(nonOrigin.verdict, 'unverifiable-retain');
  assert.ok(nonOrigin.retainReasons.includes('non-origin-device'));
  assert.ok(nonOrigin.retainReasons.includes('occupancy-probe-incomplete'));

  // 4. Ignored local file + cache mixed with screenshot/log evidence -> MUST RETAIN
  await writeFile(join(wt, '.env.local'), 'LOCAL_ONLY=1\n');
  await mkdir(join(wt, '.cache'), { recursive: true });
  await writeFile(join(wt, '.cache', 'verify-01.png'), 'synthetic-png-bytes');
  const ignoredAndEvidence = await probeWorktreeCleanupReadOnly(reg, {
    currentDeviceId: 'dev-local-origin',
    mergeProofVerified: true,
    externalPackageInboundLinks: [],
  });
  assert.equal(ignoredAndEvidence.verdict, 'retain');
  assert.ok(ignoredAndEvidence.retainReasons.includes('ignored-local-only-files-present'));
  assert.ok(ignoredAndEvidence.retainReasons.includes('evidence-mixed-in-cache'));
  assert.equal(ignoredAndEvidence.fingerprintsUnchanged, true);

  // 5. Three-version HEAD/staged/unstaged divergence -> MUST RETAIN
  await writeFile(join(wt, 'app.ts'), 'export const version = 2;\n');
  await gitCmd(wt, ['add', 'app.ts']);
  await writeFile(join(wt, 'app.ts'), 'export const version = 3;\n');
  const threeVersions = await probeWorktreeCleanupReadOnly(reg, {
    currentDeviceId: 'dev-local-origin',
    mergeProofVerified: true,
    externalPackageInboundLinks: [],
  });
  assert.equal(threeVersions.verdict, 'retain');
  assert.ok(threeVersions.retainReasons.includes('dirty-three-version-divergence'));
  assert.equal(threeVersions.fingerprintsUnchanged, true);

  // 6. Worktree directory & modified files were NEVER touched or pruned by any preview call
  assert.equal(existsSync(join(wt, '.env.local')), true);
  assert.equal(existsSync(join(wt, '.cache', 'verify-01.png')), true);
  const worktreeList = await gitCmd(repo, ['worktree', 'list', '--porcelain']);
  assert.match(worktreeList, /worker\/t1/);
});

test('B6 (C6 + strict lsof + real start_agent auto-registration): core.fsmonitor never executes, lsof stderr marks incomplete, and start_agent worktrees appear in cleanup preview', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-cleanup-b6-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // 1. C6: Malicious core.fsmonitor configured in repo MUST NEVER execute during cleanup preview or merge proof verification.
  const repo = join(root, 'repo-fsmon');
  const wt = join(root, 'wt-fsmon');
  const marker = join(root, 'fsmonitor-executed.marker');
  const monitorScript = join(root, 'evil-fsmonitor.sh');
  await mkdir(repo, { recursive: true });
  await writeFile(monitorScript, `#!/bin/sh\necho RAN > "${marker}"\nexit 0\n`, 'utf8');
  await chmod(monitorScript, 0o755);

  await gitCmd(repo, ['init', '-b', 'main']);
  await gitCmd(repo, ['config', 'user.email', 'test@synthetic.local']);
  await gitCmd(repo, ['config', 'user.name', 'Synthetic Tester']);
  await writeFile(join(repo, 'index.ts'), 'export const ok = 1;\n');
  await gitCmd(repo, ['add', '.']);
  await gitCmd(repo, ['commit', '-m', 'base']);
  await gitCmd(repo, ['worktree', 'add', '-b', 'worker/fsmon', wt, 'HEAD']);
  const headSha = await gitCmd(wt, ['rev-parse', 'HEAD']);
  const treeSha = await gitCmd(wt, ['rev-parse', 'HEAD^{tree}']);

  // Configure core.fsmonitor on the repository right before probing.
  await gitCmd(repo, ['config', 'core.fsmonitor', monitorScript]);
  const reg = await captureWorktreeRegistration({
    projectId: 'p-fsmon',
    taskId: 'T1',
    workerId: 'W1',
    worktreePath: wt,
    repoRoot: repo,
    branch: 'worker/fsmon',
    sourceHead: headSha,
  });
  await probeWorktreeCleanupReadOnly(reg, { externalPackageInboundLinks: [] });
  await verifyMergeProofInRepo(repo, {
    expectedRepo: 'local/repo',
    actualRepo: 'local/repo',
    expectedTargetRef: 'refs/heads/main',
    actualTargetRef: 'refs/heads/main',
    expectedSourceCommit: headSha,
    expectedTargetParent: headSha,
    mergeMethod: 'merge-commit',
    actualFirstParent: headSha,
    actualSecondParent: headSha,
    mergeCommit: headSha,
    resultTree: treeSha,
    reachableOnCurrentTarget: true,
    revertedOnCurrentTarget: false,
  });
  assert.equal(existsSync(marker), false, 'core.fsmonitor script must NEVER run');

  // 2. Strict lsof interpretation: exit code 1 is complete ONLY when stderr is empty; warnings/errors force incomplete.
  assert.equal(interpretLsofProbeResult({ exitCode: 1, stdout: '', stderr: '' }).complete, true);
  assert.equal(
    interpretLsofProbeResult({
      exitCode: 1,
      stdout: '',
      stderr: "lsof: WARNING: can't stat() restricted mount",
    }).complete,
    false,
  );
  const partialWithWarning = interpretLsofProbeResult({
    exitCode: 0,
    stdout: 'p88888\ncnode\n',
    stderr: 'lsof: permission denied',
  });
  assert.equal(partialWithWarning.complete, false);
  assert.equal(partialWithWarning.runningProcesses.length, 1);
  const cleanZero = interpretLsofProbeResult({
    exitCode: 0,
    stdout: 'p88888\ncnode\n',
    stderr: '',
  });
  assert.equal(cleanZero.complete, true);
  assert.equal(cleanZero.runningProcesses.length, 1);

  // 3. Real product start_agent automatically registers created worker worktrees for cleanup preview.
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const w1 = new FakeFactorySession('worker-b6-1', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead-b6', {}, h.calls), w1);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Start worktree registration test', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);
  await call('update_plan', {
    ...fixturePlan,
    tasks: [{ ...fixturePlan.tasks[0], id: 'T1', depends_on: [] }],
  });
  await call('start_agent', { ...fixtureStart, task: 'T1', task_text: 'Build feature' });
  await w1.waitForPrompts(1);
  await h.waitForIdle();

  const record = projects.find(id)!;
  assert.equal(record.worktreeRegistrations?.length, 1);
  const previews = await projects.previewWorktreeCleanup(id);
  assert.equal(previews.length, 2);
  assert.equal(previews[0].verdict, 'retain');
  assert.match(previews[0].retainReasons[0], /still using/);
  assert.equal(previews[1].resourceKind, 'local-branch');
  assert.equal(previews[0].allowedToDeleteInBatch1, false);
  assert.deepEqual(previews[0].sideEffects, {
    moved: 0,
    deleted: 0,
    unregistered: 0,
    killedProcesses: 0,
    pruned: 0,
  });
});
