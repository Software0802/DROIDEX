import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { isBlocked, ProjectService, reviewConflict } from './ProjectService.js';
import type { AcceptanceCondition } from './types.js';

const SHA_BASE = '1111111111111111111111111111111111111111';
const SHA_A = 'aaaa00000000000000000000000000000000000a';
const SHA_F = 'ffff00000000000000000000000000000000000f';

test('ProjectService 5.6 integration: doneWhen revision bump blocks downstream, post-verification commit marks stale while preserving history, cross-tool family blocked, no-Git lead deliverable works', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-project-proofs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workdir = join(dir, 'nogit-research');
  await mkdir(workdir, { recursive: true });
  const service = await ProjectService.open(join(dir, 'projects'), () => undefined);
  const created = await service.create({
    name: 'Offline Export Verification',
    goal: 'Fix offline export blank pages and verify all 4 conditions without releasing.',
    cwd: workdir,
    lead: { provider: 'claude', modelId: 'claude-sonnet-4-6' },
  });
  const initialRecord = service.find(created.id);
  assert.ok(initialRecord);
  assert.equal(initialRecord.hasGit, false);

  const plan = await service.updatePlan(created.id, undefined, () => undefined, [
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
          actorId: 'reviewer-claude-1',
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
      actorId: 'reviewer-codex-1',
      tool: 'codex',
      vendor: 'openai',
      model: 'gpt-5.3-codex',
      coveredCommit: SHA_A,
      coveredTaskRevision: 1,
    },
  });

  await assert.rejects(
    () =>
      service.resolveTask(
        created.id,
        'T1',
        'Just self-reported summary',
        plan.version,
        () => undefined,
      ),
    /Delegate it with start_agent first/,
  );
  await service.resolveTask(
    created.id,
    'T1',
    'Verified self-contained deliverable',
    plan.version,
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
