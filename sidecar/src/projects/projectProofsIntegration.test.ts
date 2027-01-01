import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { PROJECT_PROTOCOL_VERSION, type ServerEvent } from '@droidex/protocol';

import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import {
  plan as fixturePlan,
  start as fixtureStart,
  toolCaller,
} from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';
import {
  areTaskBoundConditionsSatisfied,
  isBlocked,
  reviewConflict,
} from './projectStateHelpers.js';
import { ProjectService } from './ProjectService.js';
import type { AcceptanceCondition } from './types.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function commitFile(cwd: string, name: string) {
  await writeFile(join(cwd, name), `${name}\n`);
  await runGit(cwd, ['add', '.']);
  await runGit(cwd, ['commit', '-m', name]);
  return runGit(cwd, ['rev-parse', 'HEAD']);
}

test('ProjectService 5.6 integration: doneWhen revision bump blocks downstream, post-verification commit marks stale while preserving history, cross-tool family blocked, lead deliverable works', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-project-proofs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workdir = join(dir, 'research');
  await mkdir(workdir, { recursive: true });
  await runGit(workdir, ['init', '-b', 'main']);
  await runGit(workdir, ['config', 'user.email', 'test@synthetic.local']);
  await runGit(workdir, ['config', 'user.name', 'Synthetic Tester']);
  await commitFile(workdir, 'base.txt');
  const service = await ProjectService.open(join(dir, 'projects'), () => undefined);
  const created = await service.create({
    name: 'Offline Export Verification',
    goal: 'Fix offline export blank pages and verify all 4 conditions without releasing.',
    cwd: workdir,
    lead: { provider: 'claude', modelId: 'claude-sonnet-4-6' },
  });
  const initialRecord = service.find(created.id);
  assert.ok(initialRecord);
  const checkout = initialRecord.cwd;
  const SHA_BASE = await runGit(checkout, ['rev-parse', 'HEAD']);
  const SHA_A = await commitFile(checkout, 'fix.txt');

  await service.updatePlan(created.id, undefined, () => undefined, [
    {
      id: 'T1',
      title: 'Fix offline export',
      owner: 'builder',
      harness: 'codex',
      order: 1,
      dependsOn: [],
      doneWhen: 'Empty cache export renders non-blank pages',
      assumptions: ['Local only'],
    },
    {
      id: 'T2',
      title: 'Package release notes',
      owner: 'writer',
      harness: 'claude',
      order: 2,
      dependsOn: ['T1'],
      doneWhen: 'Release notes written after T1 is verified',
      assumptions: [],
    },
  ]);

  const now = Date.now();
  const initialConditions: AcceptanceCondition[] = [
    {
      id: 'C1',
      title: 'Reproduce blank page',
      kind: 'reproduction',
      conditionRevision: 1,
      status: 'pending',
      boundTaskId: 'T1',
      boundTaskRevision: 1,
      independentOfFixSource: true,
      independentOfDoneWhenChange: true,
      evidence: [],
      updatedAt: now,
    },
    {
      id: 'C2',
      title: 'Verify fix on same fixture',
      kind: 'fix-verification',
      conditionRevision: 1,
      status: 'pending',
      boundTaskId: 'T1',
      boundTaskRevision: 1,
      evidence: [],
      updatedAt: now,
    },
    {
      id: 'C3',
      title: 'Independent review',
      kind: 'independent-review',
      conditionRevision: 1,
      status: 'pending',
      boundTaskId: 'T1',
      boundTaskRevision: 1,
      evidence: [],
      updatedAt: now,
    },
  ];
  await service.setConditions(created.id, initialConditions);

  // Two finished reviewers of this Project, one in the author's model family.
  const seeded = service.find(created.id)!;
  const reviewerWorker = (id: string, harness: 'claude' | 'codex', modelId: string) => ({
    id,
    label: 'reviewer',
    harness,
    modelId,
    state: 'done' as const,
    started: true,
  });
  await (service as unknown as { replace(record: unknown): Promise<unknown> }).replace({
    ...seeded,
    tasks: [
      ...seeded.tasks,
      {
        id: 'T3',
        title: 'Review the fix',
        state: 'done',
        workers: [
          reviewerWorker('W8', 'claude', 'claude-sonnet-4-6'),
          reviewerWorker('W9', 'codex', 'gpt-5.3-codex'),
        ],
      },
    ],
  });
  const { folder } = service as unknown as {
    folder: { write(id: string, path: string, content: string, version: string): Promise<unknown> };
  };
  await folder.write(
    created.id,
    'PLAN.md',
    `${(await service.readPlan(created.id))!.content}
## T3: Review the fix
owner: reviewer
harness: claude
order: 3
reviews: T1
done when: Reviewed
assumptions: none
`,
    (await service.readPlan(created.id))!.version,
  );

  await service.recordTaskCommit(created.id, 'T1', SHA_A, {
    actorId: 'worker-droid-1',
    role: 'author',
    tool: 'droid',
    vendor: 'anthropic',
    model: 'claude-opus-4-6',
    modelFamily: 'anthropic-claude',
  });

  await assert.rejects(
    () =>
      service.recordConditionEvidence(created.id, 'C3', {
        kind: 'independent-review',
        forTaskId: 'T1',
        forTaskRevision: 1,
        forConditionRevision: 1,
        sourceCommit: SHA_A,
        verified: true,
        reviewerCandidate: {
          actorId: 'W8',
          tool: 'claude-code',
          vendor: 'anthropic',
          model: 'claude-sonnet-4-6',
          coveredCommit: SHA_A,
          coveredTaskRevision: 1,
        },
      }),
    /SAME_MODEL_FAMILY_CONFLICT/,
  );

  const conflict = reviewConflict(
    [
      {
        id: 'T1',
        state: 'working',
        workers: [
          {
            id: 'W1',
            label: 'builder',
            harness: 'droid',
            modelId: 'claude-opus-4-6',
            state: 'done',
          },
        ],
      },
    ],
    {
      goal: 'g',
      tasks: [
        {
          id: 'T1',
          title: 'Fix',
          owner: 'builder',
          harness: 'droid',
          order: 1,
          dependsOn: [],
          doneWhen: 'done',
          assumptions: [],
        },
      ],
    },
    {
      id: 'T1',
      title: 'Fix',
      owner: 'builder',
      harness: 'droid',
      order: 1,
      dependsOn: [],
      doneWhen: 'done',
      assumptions: [],
    },
    { id: 'W2', label: 'reviewer', harness: 'claude', modelId: 'claude-sonnet-4-6' },
  );
  assert.match(conflict ?? '', /shares model family "anthropic-claude"/);

  await service.recordConditionEvidence(created.id, 'C1', {
    kind: 'verified-repro',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    sourceCommit: SHA_BASE,
    verified: true,
  });
  await service.recordConditionEvidence(created.id, 'C2', {
    kind: 'verified-before-after-test',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    sourceCommit: SHA_A,
    verified: true,
  });
  await service.recordConditionEvidence(created.id, 'C3', {
    kind: 'independent-review',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    sourceCommit: SHA_A,
    verified: true,
    reviewerCandidate: {
      actorId: 'W9',
      tool: 'codex',
      vendor: 'openai',
      model: 'gpt-5.3-codex',
      coveredCommit: SHA_A,
      coveredTaskRevision: 1,
    },
  });

  const planVersion = (await service.readPlan(created.id))!.version;
  await assert.rejects(
    () =>
      service.resolveTask(
        created.id,
        'T1',
        'Just self-reported summary',
        planVersion,
        () => undefined,
      ),
    /Delegate it with start_agent first/,
  );
  await service.resolveTask(
    created.id,
    'T1',
    'Verified self-contained deliverable',
    (await service.readPlan(created.id))!.version,
    () => undefined,
    { leadSelfDeliverable: true },
  );

  let latest = service.find(created.id);
  assert.ok(latest);
  assert.equal(isBlocked(latest.tasks, { dependsOn: ['T1'] }), false);

  const revised = await service.reviseTaskDoneWhen(
    created.id,
    'T1',
    'Empty cache AND offline without font cache renders non-blank pages',
  );
  assert.equal(revised.previousRevision, 1);
  assert.equal(revised.newRevision, 2);
  assert.deepEqual(revised.invalidatedIds, ['C2', 'C3']);

  latest = service.find(created.id);
  assert.ok(latest);
  assert.equal(isBlocked(latest.tasks, { dependsOn: ['T1'] }), true);
  assert.equal(latest.conditions?.find((c) => c.id === 'C1')?.status, 'satisfied');
  assert.equal(latest.conditions?.find((c) => c.id === 'C2')?.status, 'stale');
  assert.equal(latest.conditions?.find((c) => c.id === 'C2')?.staleHistory?.[0]?.taskRevision, 1);

  const SHA_F = await commitFile(checkout, 'later.txt');
  const afterCommit = await service.recordTaskCommit(created.id, 'T1', SHA_F, {
    actorId: 'integrator-c',
    role: 'integrator-edit',
    tool: 'droid',
    vendor: 'google',
    model: 'gemini-3-pro',
    modelFamily: 'google-gemini',
  });
  assert.equal(afterCommit.newCommitsAfterVerification, true);
  assert.equal(afterCommit.verifiedAtSourceCommit, SHA_A);
  assert.equal(afterCommit.currentSourceCommit, SHA_F);
  assert.equal(afterCommit.authorChain?.length, 2);
});

test('B1, F8, F9, F3: unified condition gate (D0/D1/D2/D3), delete/unbind revision bumps, assumptions snapshot bump, non-empty evidence anchor, and real-Git merge proof check', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-g3-proofs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  await mkdir(repo, { recursive: true });
  await runGit(repo, ['init', '-b', 'main']);
  await runGit(repo, ['config', 'user.email', 'test@synthetic.local']);
  await runGit(repo, ['config', 'user.name', 'Synthetic Tester']);
  await writeFile(join(repo, 'index.ts'), 'export const v = 1;\n');
  await runGit(repo, ['add', '.']);
  await runGit(repo, ['commit', '-m', 'base']);
  const targetParent = await runGit(repo, ['rev-parse', 'HEAD']);
  await runGit(repo, ['checkout', '-b', 'feat/fix']);
  await writeFile(join(repo, 'index.ts'), 'export const v = 2;\n');
  await runGit(repo, ['add', '.']);
  await runGit(repo, ['commit', '-m', 'fix']);
  const sourceCommit = await runGit(repo, ['rev-parse', 'HEAD']);
  await runGit(repo, ['checkout', 'main']);

  const service = await ProjectService.open(join(dir, 'projects'), () => undefined);
  const events: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    async () => ({
      projects: service,
      runtime: {
        answerGate: async () => '',
        answerFailure: async () => undefined,
        continueWorker: () => Promise.reject(new Error('No worker continues in these tests.')),
        recordAnswer: () => undefined,
        designs: { approve: () => Promise.reject(new Error('No designs in these tests.')) },
        messageWorker: async () => 'now' as const,
        currentAssignment: () => false,
        keepInLeadChat: () => undefined,
        reclaimWorktrees: () => undefined,
        setLead: (pid, lead) => service.setLead(pid, lead),
        archive: (pid, archived) => service.archive(pid, archived),
        delete: (pid) => service.delete(pid),
      },
    }),
    (ev) => events.push(ev),
  );

  const created = await service.create({
    name: 'Group 3 Proof Gate',
    goal: 'Verify conditions gate downstream and real git merge proof',
    cwd: repo,
    lead: { provider: 'claude', modelId: 'claude-sonnet-4-6' },
  });

  const integration = service.find(created.id);
  assert.ok(integration?.integrationBranch);
  const targetRef = `refs/heads/${integration.integrationBranch}`;
  await runGit(integration.cwd, ['merge', '--no-ff', 'feat/fix', '-m', 'merge feat/fix']);
  const realMergeCommit = await runGit(integration.cwd, ['rev-parse', 'HEAD']);
  const realResultTree = await runGit(integration.cwd, ['rev-parse', 'HEAD^{tree}']);

  // Plan with T3 (D0 control: no bound conditions), T1 (bound conditions), T2 (depends on T1)
  const plan1 = await service.updatePlan(created.id, undefined, () => undefined, [
    {
      id: 'T1',
      title: 'Conditioned fix task',
      owner: 'builder',
      harness: 'codex',
      order: 1,
      dependsOn: [],
      doneWhen: 'T1 done',
      assumptions: [],
    },
    {
      id: 'T2',
      title: 'Downstream task',
      owner: 'builder',
      harness: 'claude',
      order: 2,
      dependsOn: ['T1'],
      doneWhen: 'T2 done',
      assumptions: [],
    },
    {
      id: 'T3',
      title: 'Unconditioned control task',
      owner: 'builder',
      harness: 'codex',
      order: 1,
      dependsOn: [],
      doneWhen: 'T3 done',
      assumptions: [],
    },
  ]);

  // Add conditions via bridge: C1 & C2 bound to T1 (D1), C_PROJ unbound project-level (D2)
  await handle({
    type: 'project.conditions.update',
    requestId: 'g3-cond-1',
    projectId: created.id,
    expectedRevision: 0,
    conditions: [
      { id: 'C1', title: 'Repro fixture', kind: 'reproduction', boundTaskId: 'T1' },
      { id: 'C2', title: 'Merge proof', kind: 'merge-proof', boundTaskId: 'T1' },
      { id: 'C_PROJ', title: 'Final release checklist', kind: 'custom' },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  const cond1Reply = events.at(-1);
  assert.ok(cond1Reply?.type === 'project.result' && cond1Reply.ok === true);

  // D2: unbound condition explicitly marked scope='project' in detail & overview
  const detail = await service.readDetail(created.id);
  const projCond = detail.conditions.find((c) => c.id === 'C_PROJ');
  assert.equal(projCond?.scope, 'project');
  assert.ok(projCond?.scopeNote);
  assert.equal(service.read(created.id).overview?.projectLevelConditionsCount, 1);

  // F3 / A5: empty evidence (no sourceCommit/candidateTree and no artifact identity) is REJECTED (0/1)
  await assert.rejects(
    () =>
      service.recordConditionEvidence(created.id, 'C1', {
        kind: 'verified-repro',
        forTaskId: 'T1',
        forTaskRevision: 1,
        forConditionRevision: 1,
        verified: true,
      }),
    /EVIDENCE_ANCHOR_REQUIRED/,
  );

  // F3 / A8: 4 fabricated hashes are REJECTED by real Git verification
  const fakeMerge = await service.verifyMergeProofForCondition(
    created.id,
    'C2',
    {
      expectedRepo: repo,
      actualRepo: repo,
      expectedTargetRef: targetRef,
      actualTargetRef: targetRef,
      expectedSourceCommit: '1111111111111111111111111111111111111111',
      expectedTargetParent: '2222222222222222222222222222222222222222',
      mergeMethod: 'merge-commit',
      actualFirstParent: '2222222222222222222222222222222222222222',
      actualSecondParent: '1111111111111111111111111111111111111111',
      mergeCommit: '3333333333333333333333333333333333333333',
      resultTree: '4444444444444444444444444444444444444444',
      reachableOnCurrentTarget: true,
      revertedOnCurrentTarget: false,
    },
    { forTaskId: 'T1', forTaskRevision: 1, forConditionRevision: 1 },
  );
  assert.equal(fakeMerge.allowed, false);
  assert.equal(fakeMerge.errorCode, 'GIT_OBJECT_NOT_FOUND');

  // D1: resolveTask(T1) is REJECTED while bound conditions C1/C2 are 0/2 unsatisfied, and T2 stays blocked!
  assert.equal(areTaskBoundConditionsSatisfied(service.find(created.id), 'T1'), false);
  await assert.rejects(
    () =>
      service.resolveTask(created.id, 'T1', 'Premature finish', plan1.version, () => undefined, {
        leadSelfDeliverable: true,
      }),
    /CONDITIONS_UNSATISFIED/,
  );
  assert.equal(
    isBlocked(
      service.find(created.id)!.tasks,
      { dependsOn: ['T1'] },
      service.find(created.id)!.conditions,
    ),
    true,
  );

  // Record valid evidence for C1 AND real Git merge proof for C2 -> package & release stay 'needs-check'!
  await service.recordConditionEvidence(created.id, 'C1', {
    kind: 'verified-repro',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    sourceCommit,
    verified: true,
  });
  const realMerge = await service.verifyMergeProofForCondition(
    created.id,
    'C2',
    {
      expectedRepo: repo,
      actualRepo: repo,
      expectedTargetRef: targetRef,
      actualTargetRef: targetRef,
      expectedSourceCommit: sourceCommit,
      expectedTargetParent: targetParent,
      mergeMethod: 'merge-commit',
      actualFirstParent: targetParent,
      actualSecondParent: sourceCommit,
      mergeCommit: realMergeCommit,
      resultTree: realResultTree,
      reachableOnCurrentTarget: true,
      revertedOnCurrentTarget: false,
    },
    { forTaskId: 'T1', forTaskRevision: 1, forConditionRevision: 1 },
  );
  assert.equal(realMerge.allowed, true);
  assert.equal(service.find(created.id)?.deliveryStages?.merge?.status, 'verified');
  assert.equal(service.find(created.id)?.deliveryStages?.package?.status, 'needs-check');
  assert.equal(service.find(created.id)?.deliveryStages?.release?.status, 'needs-check');

  // Now T1 has 2/2 bound conditions satisfied -> resolveTask succeeds and T2 unblocks!
  assert.equal(areTaskBoundConditionsSatisfied(service.find(created.id), 'T1'), true);
  await service.resolveTask(created.id, 'T1', 'Verified T1 done', plan1.version, () => undefined, {
    leadSelfDeliverable: true,
  });
  assert.equal(
    isBlocked(
      service.find(created.id)!.tasks,
      { dependsOn: ['T1'] },
      service.find(created.id)!.conditions,
    ),
    false,
  );

  // A merge taken back out of its branch stops being shown as delivered.
  const landed = await runGit(integration.cwd, ['rev-parse', 'HEAD']);
  await runGit(integration.cwd, ['revert', '-m', '1', '--no-edit', realMergeCommit]);
  await service.refreshAcceptance(created.id);
  assert.equal(service.find(created.id)?.deliveryStages?.merge?.status, 'needs-check');
  assert.equal(
    service.find(created.id)?.conditions?.find((c) => c.id === 'C2')?.status,
    'needs-check',
  );
  await runGit(integration.cwd, ['reset', '-q', '--hard', landed]);

  // D3: T1 is already `done`, then project.conditions.update adds/tightens a bound condition on T1 ->
  // T1 automatically becomes stale-revision and immediately blocks downstream T2/T3!
  await handle({
    type: 'project.conditions.update',
    requestId: 'g3-cond-d3',
    projectId: created.id,
    expectedRevision: 1,
    conditions: [
      { id: 'C1', title: 'Repro fixture', kind: 'reproduction', boundTaskId: 'T1' },
      { id: 'C2', title: 'Merge proof', kind: 'merge-proof', boundTaskId: 'T1' },
      { id: 'C3', title: 'Tightened security audit', kind: 'custom', boundTaskId: 'T1' },
      { id: 'C_PROJ', title: 'Final release checklist', kind: 'custom' },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(
    service.find(created.id)?.tasks.find((t) => t.id === 'T1')?.verificationStatus,
    'stale-revision',
  );
  assert.equal(
    isBlocked(
      service.find(created.id)!.tasks,
      { dependsOn: ['T1'] },
      service.find(created.id)!.conditions,
    ),
    true,
  );

  // F8 (A6): Deleting C3 bumps conditionRevision (2 -> 3), rejecting stale window holding expectedRevision 2!
  await handle({
    type: 'project.conditions.update',
    requestId: 'g3-cond-del',
    projectId: created.id,
    expectedRevision: 2,
    conditions: [
      { id: 'C1', title: 'Repro fixture', kind: 'reproduction', boundTaskId: 'T1' },
      { id: 'C2', title: 'Merge proof', kind: 'merge-proof', boundTaskId: 'T1' },
      { id: 'C_PROJ', title: 'Final release checklist', kind: 'custom' },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(service.conditionRevision(created.id), 3);
  await handle({
    type: 'project.conditions.update',
    requestId: 'g3-cond-stale',
    projectId: created.id,
    expectedRevision: 2,
    conditions: [{ id: 'C1', title: 'Stale write', kind: 'reproduction', boundTaskId: 'T1' }],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  const staleReply = events.at(-1);
  assert.ok(staleReply?.type === 'project.result' && staleReply.ok === false);
  assert.match(staleReply.error, /REVISION_CONFLICT/);

  // F8 (A7): Unbinding C1 via boundTaskId: null bumps conditionRevision (3 -> 4) AND clears boundTaskId!
  await handle({
    type: 'project.conditions.update',
    requestId: 'g3-cond-unbind',
    projectId: created.id,
    expectedRevision: 3,
    conditions: [
      { id: 'C1', title: 'Repro fixture', kind: 'reproduction', boundTaskId: null },
      { id: 'C2', title: 'Merge proof', kind: 'merge-proof', boundTaskId: 'T1' },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(service.conditionRevision(created.id), 4);
  const unboundC1 = service.find(created.id)?.conditions?.find((c) => c.id === 'C1');
  assert.equal(unboundC1?.boundTaskId, undefined);

  // F9 (A3): T3 originally had assumptions: [] (assumptionsSnapshot === undefined);
  // adding assumptions later MUST bump taskRevision (1 -> 2) and invalidate bound conditions!
  await handle({
    type: 'project.conditions.update',
    requestId: 'g3-cond-t3',
    projectId: created.id,
    expectedRevision: 4,
    conditions: [
      { id: 'C1', title: 'Repro fixture', kind: 'reproduction', boundTaskId: null },
      { id: 'C2', title: 'Merge proof', kind: 'merge-proof', boundTaskId: 'T1' },
      { id: 'C_T3', title: 'T3 verified', kind: 'fix-verification', boundTaskId: 'T3' },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  await service.recordConditionEvidence(created.id, 'C_T3', {
    kind: 'verified-before-after-test',
    forTaskId: 'T3',
    forTaskRevision: 1,
    forConditionRevision: 5,
    sourceCommit,
    verified: true,
  });
  assert.equal(
    service.find(created.id)?.tasks.find((t) => t.id === 'T3')?.assumptionsSnapshot,
    undefined,
  );
  const planNow = await service.readPlan(created.id);
  assert.ok(planNow);
  await service.updatePlan(created.id, planNow.version, () => undefined, [
    {
      id: 'T1',
      title: 'Conditioned fix task',
      owner: 'builder',
      harness: 'codex',
      order: 1,
      dependsOn: [],
      doneWhen: 'T1 done',
      assumptions: [],
    },
    {
      id: 'T2',
      title: 'Downstream task',
      owner: 'builder',
      harness: 'claude',
      order: 2,
      dependsOn: ['T1'],
      doneWhen: 'T2 done',
      assumptions: [],
    },
    {
      id: 'T3',
      title: 'Unconditioned control task',
      owner: 'builder',
      harness: 'codex',
      order: 1,
      dependsOn: [],
      doneWhen: 'T3 done',
      assumptions: ['Must work completely offline'],
    },
  ]);
  const t3After = service.find(created.id)?.tasks.find((t) => t.id === 'T3');
  assert.equal(t3After?.taskRevision, 2);
  assert.equal(service.find(created.id)?.conditions?.find((c) => c.id === 'C_T3')?.status, 'stale');
});

test('B3: start_agent auto-populates authorChain, bidirectional reviewConflict blocks A1/A2 late same-family authors, and unknown author family (droid/kimi-k3) is rejected', async (t) => {
  // 1. Unit/service level checks for A1, A2, B3, B4, and cross-family control
  const basePlan = {
    goal: 'g',
    tasks: [
      {
        id: 'T1',
        title: 'Fix',
        owner: 'builder',
        harness: 'codex' as const,
        order: 1,
        dependsOn: [],
        doneWhen: 'done',
        assumptions: [],
      },
      {
        id: 'T2',
        title: 'Review T1',
        owner: 'reviewer',
        harness: 'droid' as const,
        order: 2,
        dependsOn: [],
        reviews: 'T1',
        doneWhen: 'reviewed',
        assumptions: [],
      },
    ],
  };

  // A1: T1 already has codex/gpt-5.5 author + droid/claude-opus-5-6 reviewer -> adding claude/claude-sonnet-5-6 author REJECTED!
  const a1Conflict = reviewConflict(
    [
      {
        id: 'T1',
        state: 'working',
        workers: [
          { id: 'W1', label: 'builder', harness: 'codex', modelId: 'gpt-5.5', state: 'done' },
          {
            id: 'W2',
            label: 'reviewer',
            harness: 'droid',
            modelId: 'claude-opus-5-6',
            state: 'done',
          },
        ],
      },
    ],
    basePlan,
    basePlan.tasks[0],
    { id: 'W3', label: 'builder', harness: 'claude', modelId: 'claude-sonnet-5-6' },
  );
  assert.match(a1Conflict ?? '', /shares model family "anthropic-claude"/);

  // A2: T2 reviews T1 with droid/claude-opus-5-6 -> adding claude/claude-sonnet-5-6 author to T1 REJECTED!
  const a2Conflict = reviewConflict(
    [
      {
        id: 'T1',
        state: 'working',
        workers: [
          { id: 'W1', label: 'builder', harness: 'codex', modelId: 'gpt-5.5', state: 'done' },
        ],
      },
      {
        id: 'T2',
        state: 'working',
        workers: [
          {
            id: 'W2',
            label: 'reviewer',
            harness: 'droid',
            modelId: 'claude-opus-5-6',
            state: 'done',
          },
        ],
      },
    ],
    basePlan,
    basePlan.tasks[0],
    { id: 'W3', label: 'builder', harness: 'claude', modelId: 'claude-sonnet-5-6' },
  );
  assert.match(a2Conflict ?? '', /shares model family "anthropic-claude"/);

  // B3: T1 author has unknown family (droid/kimi-k3) -> requesting Claude reviewer REJECTED!
  const b3Conflict = reviewConflict(
    [
      {
        id: 'T1',
        state: 'working',
        workers: [
          { id: 'W1', label: 'builder', harness: 'droid', modelId: 'kimi-k3', state: 'done' },
        ],
      },
    ],
    basePlan,
    basePlan.tasks[0],
    { id: 'W2', label: 'reviewer', harness: 'claude', modelId: 'claude-sonnet-5-6' },
  );
  assert.match(b3Conflict ?? '', /unknown model family/);

  // B4: T1 author is codex/gpt-5.5 -> requesting unknown-family reviewer (droid/kimi-k3) REJECTED!
  const b4Conflict = reviewConflict(
    [
      {
        id: 'T1',
        state: 'working',
        workers: [
          { id: 'W1', label: 'builder', harness: 'codex', modelId: 'gpt-5.5', state: 'done' },
        ],
      },
    ],
    basePlan,
    basePlan.tasks[0],
    { id: 'W2', label: 'reviewer', harness: 'droid', modelId: 'kimi-k3' },
  );
  assert.match(b4Conflict ?? '', /unknown model family/);

  // True cross-family & distinct-harness control (codex/gpt-5.5 + droid/claude-opus-5-6 + opencode/gemini-3-pro) -> ALLOWED!
  const crossFamilyOk = reviewConflict(
    [
      {
        id: 'T1',
        state: 'working',
        workers: [
          { id: 'W1', label: 'builder', harness: 'codex', modelId: 'gpt-5.5', state: 'done' },
          {
            id: 'W2',
            label: 'reviewer',
            harness: 'droid',
            modelId: 'claude-opus-5-6',
            state: 'done',
          },
        ],
      },
    ],
    basePlan,
    basePlan.tasks[0],
    { id: 'W3', label: 'builder', harness: 'opencode', modelId: 'gemini-3-pro' },
  );
  assert.equal(crossFamilyOk, undefined);

  // 2. Real start_agent product path automatically populates task.authorChain!
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const w1 = new FakeFactorySession('worker-chain-1', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), w1);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Start chain test', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);
  await call('update_plan', {
    ...fixturePlan,
    tasks: [{ ...fixturePlan.tasks[0], id: 'T1', depends_on: [] }],
  });
  await call('start_agent', { ...fixtureStart, task: 'T1', task_text: 'Build fix' });
  await w1.waitForPrompts(1);
  await h.waitForIdle();

  const t1 = projects.find(id)?.tasks.find((task) => task.id === 'T1');
  assert.ok(
    t1?.authorChain && t1.authorChain.length >= 1,
    'start_agent must record task.authorChain',
  );
  assert.equal(t1.authorChain[0].tool, 'droid');
});
