import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { PROJECT_PROTOCOL_VERSION, type ServerEvent } from '@droidex/protocol';
import { isServerEvent } from '@droidex/protocol/wire';

import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import {
  plan as fixturePlan,
  start as fixtureStart,
  toolCaller,
} from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';
import { ProjectRequestLedger } from './projectRequestLedger.js';
import { ProjectService } from './ProjectService.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

function stubRuntime(projects: ProjectService) {
  return {
    answerGate: async () => '',
    answerFailure: async () => undefined,
    continueWorker: () => Promise.reject(new Error('No worker continues in these tests.')),
    recordAnswer: () => undefined,
    designs: { approve: () => Promise.reject(new Error('No designs in these tests.')) },
    messageWorker: async () => 'now' as const,
    currentAssignment: () => false,
    keepInLeadChat: () => undefined,
    reclaimWorktrees: () => undefined,
    setLead: (
      projectId: string,
      lead: { provider: 'claude' | 'codex' | 'droid'; modelId?: string },
    ) => projects.setLead(projectId, lead),
    archive: (projectId: string, archived: boolean) => projects.archive(projectId, archived),
    delete: (projectId: string) => projects.delete(projectId),
  };
}

async function send(
  handler: (cmd: unknown) => Promise<boolean>,
  events: ServerEvent[],
  cmd: unknown,
): Promise<ServerEvent> {
  const before = events.length;
  const handled = await handler(cmd);
  assert.equal(handled, true);
  assert.equal(events.length, before + 1);
  const event = events[events.length - 1];
  assert.equal(
    isServerEvent(event),
    true,
    `Event failed wire validation: ${JSON.stringify(event)}`,
  );
  return event;
}

test('5.8 bridge: v1 legacy client write blocked by active restrictions while read-only succeeds; unknown wait time stays null; ordinary commands pass through', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-bridge-v2-interop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workdir = join(dir, 'repo');
  await mkdir(workdir, { recursive: true });

  const projectsRoot = join(dir, 'projects');
  const projects = await ProjectService.open(projectsRoot, () => undefined);
  const events: ServerEvent[] = [];
  const handler = createProjectCommandHandler(
    async () => ({ projects, runtime: stubRuntime(projects) }),
    (ev) => events.push(ev),
  );

  // Ordinary non-project command is ignored (returns false)
  assert.equal(await handler({ type: 'session.send', appSessionId: 's1', text: 'hi' }), false);

  // Create project with explicit local-only restriction
  const createEv = await send(handler, events, {
    type: 'project.create',
    requestId: 'req-create-1',
    name: 'Local Strict Project',
    goal: '现在起只在本机做，不要外发，也不要发布。',
    cwd: workdir,
    lead: { provider: 'claude' },
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(createEv.type, 'project.result');
  assert.equal(createEv.ok, true);
  const project = createEv.project!;
  assert.ok(project.overview);
  assert.equal(project.overview.protocolVersion, PROJECT_PROTOCOL_VERSION);
  assert.ok(project.overview.activeRestrictionCount >= 1);
  assert.equal(project.overview.downgradeProtected, true);
  // Unknown wait time is explicitly null + etaUnknown=true (never fabricated)
  assert.equal(project.overview.nextWaitTarget.etaMs, null);
  assert.equal(project.overview.nextWaitTarget.etaUnknown, true);

  // Missing required fields rejected cleanly
  const badEv = await send(handler, events, {
    type: 'project.conditions.update',
    requestId: 'req-bad-1',
    projectId: project.id,
  });
  assert.equal(badEv.type, 'project.result');
  assert.equal(badEv.ok, false);

  // Legacy v1 client read-only works
  const v1Read = await send(handler, events, {
    type: 'project.read',
    requestId: 'req-v1-read',
    projectId: project.id,
    clientProtocolVersion: 1,
  });
  assert.equal(v1Read.type, 'project.result');
  assert.equal(v1Read.ok, true);

  // Legacy v1 client blind write is blocked while active restrictions exist
  const v1Rename = await send(handler, events, {
    type: 'project.rename',
    requestId: 'req-v1-rename',
    projectId: project.id,
    name: 'Overwritten by legacy v1',
    clientProtocolVersion: 1,
  });
  assert.equal(v1Rename.type, 'project.result');
  assert.equal(v1Rename.ok, false);
  assert.match(v1Rename.error, /LEGACY_CLIENT_BLOCKED_BY_ACTIVE_RESTRICTIONS/);
  assert.equal(projects.read(project.id).name, 'Local Strict Project');

  // Detail read returns authorized detail with verbatim restrictions and 0-side-effect cleanup preview
  const detailEv = await send(handler, events, {
    type: 'project.detail.read',
    requestId: 'req-detail-1',
    projectId: project.id,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(detailEv.type, 'project.detail.result');
  assert.equal(detailEv.ok, true);
  assert.equal(detailEv.detail.projectId, project.id);
  assert.ok(detailEv.detail.restrictions.some((r) => r.verbatim.includes('只在本机')));
  assert.equal(detailEv.detail.routingRationale.limitReadAt, null);

  // Read-only cleanup preview command reports zero side effects
  const previewEv = await send(handler, events, {
    type: 'project.cleanup.preview',
    requestId: 'req-preview-1',
    projectId: project.id,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(previewEv.type, 'project.cleanup.preview.result');
  assert.equal(previewEv.ok, true);
  assert.equal(previewEv.readOnly, true);
  assert.deepEqual(previewEv.sideEffects, {
    moved: 0,
    deleted: 0,
    unregistered: 0,
    killedProcesses: 0,
    pruned: 0,
  });
});

test('5.8 bridge: persistent idempotency ledger survives >128 requests and restarts, refuses reused key with different args', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-bridge-v2-ledger-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workdir = join(dir, 'repo');
  await mkdir(workdir, { recursive: true });
  const projectsRoot = join(dir, 'projects');

  const projects1 = await ProjectService.open(projectsRoot, () => undefined);
  const events1: ServerEvent[] = [];
  const handler1 = createProjectCommandHandler(
    async () => ({ projects: projects1, runtime: stubRuntime(projects1) }),
    (ev) => events1.push(ev),
  );

  const created = await send(handler1, events1, {
    type: 'project.create',
    requestId: 'ledger-create-0',
    name: 'Ledger Project',
    goal: 'Track idempotency over >128 requests',
    cwd: workdir,
    lead: { provider: 'claude' },
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(created.type, 'project.result');
  assert.equal(created.ok, true);
  const projectId = created.project!.id;

  // Execute 135 distinct rename requests (>128 old memory cap!)
  for (let i = 1; i <= 135; i += 1) {
    const ev = await send(handler1, events1, {
      type: 'project.rename',
      requestId: `ledger-rename-${String(i)}`,
      projectId,
      name: `Name-${String(i)}`,
      clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
    });
    assert.equal(ev.type, 'project.result');
    assert.equal(ev.ok, true);
  }
  assert.equal(projects1.read(projectId).name, 'Name-135');

  // Restart sidecar (brand-new ProjectService + handler)
  const projects2 = await ProjectService.open(projectsRoot, () => undefined);
  const events2: ServerEvent[] = [];
  const handler2 = createProjectCommandHandler(
    async () => ({ projects: projects2, runtime: stubRuntime(projects2) }),
    (ev) => events2.push(ev),
  );

  // Replay request #1 (older than 128!) -> returns minimal hydrated reply WITHOUT overwriting Name-135
  const replay1 = await send(handler2, events2, {
    type: 'project.rename',
    requestId: 'ledger-rename-1',
    projectId,
    name: 'Name-1',
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(replay1.type, 'project.result');
  assert.equal(replay1.ok, true);
  assert.equal(replay1.project?.id, projectId);
  // Current persisted project name was NOT regressed back to Name-1!
  assert.equal(projects2.read(projectId).name, 'Name-135');

  // Reusing request #1 with DIFFERENT arguments after restart is refused
  const conflict1 = await send(handler2, events2, {
    type: 'project.rename',
    requestId: 'ledger-rename-1',
    projectId,
    name: 'Tampered-Name',
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(conflict1.type, 'project.result');
  assert.equal(conflict1.ok, false);
  assert.match(conflict1.error, /Request identity was reused with different arguments/);
});

test('5.8 bridge: concurrent condition revision conflict rejected; revoked evidence & deleted project never replay stale detail cache', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-bridge-v2-rev-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workdir = join(dir, 'repo');
  await mkdir(workdir, { recursive: true });
  const projectsRoot = join(dir, 'projects');

  const projects = await ProjectService.open(projectsRoot, () => undefined);
  const events: ServerEvent[] = [];
  const handler = createProjectCommandHandler(
    async () => ({ projects, runtime: stubRuntime(projects) }),
    (ev) => events.push(ev),
  );

  const created = await send(handler, events, {
    type: 'project.create',
    requestId: 'rev-create-1',
    name: 'Revision Project',
    goal: 'Test concurrent revisions and revocation',
    cwd: workdir,
    lead: { provider: 'claude' },
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(created.type, 'project.result');
  assert.equal(created.ok, true);
  const projectId = created.project!.id;

  // Update conditions at expectedRevision 0 -> succeeds and moves conditionRevision to 1
  const upd1 = await send(handler, events, {
    type: 'project.conditions.update',
    requestId: 'cond-upd-1',
    projectId,
    expectedRevision: 0,
    conditions: [
      { id: 'C1', title: 'Reproduce failure', kind: 'reproduction' },
      { id: 'C2', title: 'Verify fix', kind: 'fix-verification' },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(upd1.type, 'project.result');
  assert.equal(upd1.ok, true);

  // Stale concurrent update using expectedRevision 0 -> REVISION_CONFLICT
  const staleUpd = await send(handler, events, {
    type: 'project.conditions.update',
    requestId: 'cond-upd-stale',
    projectId,
    expectedRevision: 0,
    conditions: [{ id: 'C1', title: 'Stale overwrite', kind: 'reproduction' }],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(staleUpd.type, 'project.result');
  assert.equal(staleUpd.ok, false);
  assert.match(staleUpd.error, /REVISION_CONFLICT/);

  // Attach revoked evidence on C1 and re-read detail: must report revokedEvidencePending & needs-check, never cached satisfaction
  await projects.setConditions(projectId, [
    {
      id: 'C1',
      title: 'Reproduce failure',
      kind: 'reproduction',
      conditionRevision: 1,
      status: 'satisfied',
      evidence: [
        {
          id: 'ev-revoked-1',
          kind: 'library-report',
          forTaskRevision: 1,
          forConditionRevision: 1,
          libraryObjectId: 'lib-secret-obj',
          libraryObjectVersion: 1,
          contentSha256: '1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa',
          readPermissionRevoked: true,
          verified: true,
          recordedAt: Date.now(),
        },
      ],
      updatedAt: Date.now(),
    },
  ]);

  const detailAfterRevoke = await send(handler, events, {
    type: 'project.detail.read',
    requestId: 'detail-same-id',
    projectId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(detailAfterRevoke.type, 'project.detail.result');
  assert.equal(detailAfterRevoke.ok, true);
  assert.equal(detailAfterRevoke.detail.conditions[0].revokedEvidencePending, true);
  assert.equal(detailAfterRevoke.detail.conditions[0].status, 'needs-check');
  assert.equal(detailAfterRevoke.detail.conditions[0].evidenceCount, 0);

  // Delete project, then replay the exact SAME detail read requestId -> MUST fail, never serve old cached detail!
  const deleted = await send(handler, events, {
    type: 'project.delete',
    requestId: 'rev-del-1',
    projectId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(deleted.type, 'project.result');
  assert.equal(deleted.ok, true);

  const detailAfterDelete = await send(handler, events, {
    type: 'project.detail.read',
    requestId: 'detail-same-id',
    projectId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(detailAfterDelete.type, 'project.detail.result');
  assert.equal(detailAfterDelete.ok, false);
});

test('F10 & G6: request ledger omits goal/file plaintext and reports write failures; legacy client omitting clientProtocolVersion is blocked on project.message and writes when protected', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-bridge-f10-g6-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workdir = join(dir, 'repo');
  await mkdir(workdir, { recursive: true });
  const projectsRoot = join(dir, 'projects');

  const projects = await ProjectService.open(projectsRoot, () => undefined);
  const events: ServerEvent[] = [];
  const handler = createProjectCommandHandler(
    async () => ({ projects, runtime: stubRuntime(projects) }),
    (ev) => events.push(ev),
  );

  const secretGoal = 'SECRET_GOAL_PLAINTEXT_9999_现在起只在本机';
  const secretFileBody = 'SECRET_FILE_BODY_PLAINTEXT_8888';

  const created = await send(handler, events, {
    type: 'project.create',
    requestId: 'f10-create-1',
    name: 'Secret Protected',
    goal: secretGoal,
    cwd: workdir,
    lead: { provider: 'claude' },
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(created.type, 'project.result');
  assert.equal(created.ok, true);
  const projectId = created.project!.id;

  const wrote = await send(handler, events, {
    type: 'project.file.write',
    requestId: 'f10-write-1',
    projectId,
    path: 'notes/secret.md',
    content: secretFileBody,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(wrote.type, 'project.file.result');
  assert.equal(wrote.ok, true);

  // F10: request-ledger.json on disk contains ZERO goal plaintext and ZERO file plaintext.
  const ledgerRaw = await readFile(projects.requestLedgerPath(), 'utf8');
  assert.equal(ledgerRaw.includes(secretGoal), false);
  assert.equal(ledgerRaw.includes(secretFileBody), false);

  // F10: ledger write failure is reported (never silently ignored).
  const blockerFile = join(dir, 'not-a-directory');
  await writeFile(blockerFile, 'file-blocks-dir');
  const failingLedger = new ProjectRequestLedger(join(blockerFile, 'ledger.json'));
  await assert.rejects(() =>
    failingLedger.resolve('fail-req-1', '{"type":"project.rename"}', async () => ({
      type: 'project.result',
      requestId: 'fail-req-1',
      ok: true,
    })),
  );

  // G6: legacy client OMITTING clientProtocolVersion OR passing v1 is blocked on project.message and writes while restricted!
  const legacyMsgOmitted = await send(handler, events, {
    type: 'project.message',
    requestId: 'g6-msg-omitted',
    projectId,
    text: 'legacy message without protocol version',
  });
  assert.equal(legacyMsgOmitted.type, 'project.result');
  assert.equal(legacyMsgOmitted.ok, false);
  assert.match(legacyMsgOmitted.error, /LEGACY_CLIENT_BLOCKED_BY_ACTIVE_RESTRICTIONS/);

  const legacyMsgV1 = await send(handler, events, {
    type: 'project.message',
    requestId: 'g6-msg-v1',
    projectId,
    text: 'legacy v1 message',
    clientProtocolVersion: 1,
  });
  assert.equal(legacyMsgV1.type, 'project.result');
  assert.equal(legacyMsgV1.ok, false);
  assert.match(legacyMsgV1.error, /LEGACY_CLIENT_BLOCKED_BY_ACTIVE_RESTRICTIONS/);

  // Unrestricted project with omitted clientProtocolVersion remains 100% compatible.
  const plain = await send(handler, events, {
    type: 'project.create',
    requestId: 'g6-plain-create',
    name: 'Plain Project',
    goal: 'Normal local work',
    cwd: workdir,
    lead: { provider: 'claude' },
  });
  assert.equal(plain.type, 'project.result');
  assert.equal(plain.ok, true);
  const plainMsg = await send(handler, events, {
    type: 'project.message',
    requestId: 'g6-plain-msg',
    projectId: plain.project!.id,
    text: 'hello without version',
  });
  assert.equal(plainMsg.type, 'project.result');
  assert.equal(plainMsg.ok, true);
});

test('Group 6a product entrypoints: bridge commands & Lead MCP tools drive 0/2 -> 2/2 -> resolve_task -> cleanup preview with confirmation, revision, legacy, and ledger gates', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-group6a-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repoDir = join(dir, 'repo');
  await mkdir(repoDir, { recursive: true });
  await initWorktreeRepo(repoDir);
  await runGit(repoDir, ['config', 'user.email', 'test@synthetic.local']);
  await runGit(repoDir, ['config', 'user.name', 'Synthetic Tester']);

  const { h, runtime, projects, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const leadSession = new FakeFactorySession('lead-g6a', {}, h.calls);
  const workerSession = new FakeFactorySession('worker-g6a', {}, h.calls);
  h.runtime.createQueue.push(leadSession, workerSession);
  historyLoaded.resolve();
  await runtime.start();

  const events: ServerEvent[] = [];
  const handler = createProjectCommandHandler(
    async () => ({ projects, runtime }),
    (ev) => events.push(ev),
  );

  const created = await send(handler, events, {
    type: 'project.create',
    requestId: 'g6a-create',
    name: 'Group 6a End-to-End',
    goal: 'Complete T1 with verified test and merge proof, then unblock T2.',
    cwd: repoDir,
    lead: { provider: 'droid' },
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(created.type, 'project.result');
  assert.equal(created.ok, true);
  const projectId = created.project!.id;

  await leadSession.waitForPrompts(1);
  await h.waitForIdle();
  const leadId = projects.find(projectId)!.lead.appSessionId!;
  const leadServer = served.get('lead')?.server;
  assert.ok(leadServer);
  const call = toolCaller(leadServer);

  // Create plan T1 -> T2 (depends on T1) and start worker W1 on T1.
  await call('update_plan', {
    ...fixturePlan,
    tasks: [
      { ...fixturePlan.tasks[0], id: 'T1', depends_on: [] },
      {
        ...fixturePlan.tasks[0],
        id: 'T2',
        title: 'Follow-up work',
        depends_on: ['T1'],
      },
    ],
  });
  await call('start_agent', { ...fixtureStart, task: 'T1', task_text: 'Implement T1 fix' });
  await workerSession.waitForPrompts(1);
  await h.waitForIdle();
  // The fake worker ends without reporting, which wakes the lead. Let that turn end first.
  await leadSession.waitForPrompts(2);
  await t.waitFor(
    () => {
      assert.equal(h.manager.sessionSummary(leadId)?.streaming, false);
      assert.deepEqual(projects.find(projectId)?.inbox, []);
    },
    { timeout: 5000 },
  );

  const recordAfterStart = projects.find(projectId)!;
  const worker = recordAfterStart.tasks.find((task) => task.id === 'T1')!.workers[0];
  assert.ok(worker.worktree && worker.branch);
  assert.equal(recordAfterStart.worktreeRegistrations?.length, 1);

  // Add conditions via bridge: c-test (bound T1), c-merge (bound T1), c-proj (bound initially, then unbound via null).
  const condUpdate1 = await send(handler, events, {
    type: 'project.conditions.update',
    requestId: 'g6a-cond-1',
    projectId,
    expectedRevision: 0,
    conditions: [
      { id: 'c-test', title: 'Unit test pass', kind: 'fix-verification', boundTaskId: 'T1' },
      { id: 'c-merge', title: 'Real Git merge proof', kind: 'merge-proof', boundTaskId: 'T1' },
      { id: 'c-proj', title: 'Project release checklist', kind: 'custom', boundTaskId: 'T1' },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(condUpdate1.type, 'project.result');
  assert.equal(condUpdate1.ok, true);

  // Unbind c-proj to project-level using boundTaskId: null.
  const condUpdate2 = await send(handler, events, {
    type: 'project.conditions.update',
    requestId: 'g6a-cond-2',
    projectId,
    expectedRevision: 1,
    conditions: [
      { id: 'c-test', title: 'Unit test pass', kind: 'fix-verification', boundTaskId: 'T1' },
      { id: 'c-merge', title: 'Real Git merge proof', kind: 'merge-proof', boundTaskId: 'T1' },
      { id: 'c-proj', title: 'Project release checklist', kind: 'custom', boundTaskId: null },
    ],
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(condUpdate2.type, 'project.result');
  assert.equal(condUpdate2.ok, true);
  assert.equal(projects.conditionRevision(projectId), 2);

  // Make a real commit in W1's worktree and merge it into the Project's integration branch.
  await writeFile(join(worker.worktree, 'fix.ts'), 'export const fixed = true;\n');
  await runGit(worker.worktree, ['add', 'fix.ts']);
  await runGit(worker.worktree, ['commit', '-m', 'T1 fix']);
  const sourceCommit = await runGit(worker.worktree, ['rev-parse', 'HEAD']);
  const integrationCwd = recordAfterStart.cwd;
  const targetBranch = recordAfterStart.integrationBranch!;
  const targetParent = await runGit(integrationCwd, ['rev-parse', 'HEAD']);
  await runGit(integrationCwd, ['merge', '--no-ff', worker.branch, '-m', 'Merge T1 fix']);
  const mergeCommit = await runGit(integrationCwd, ['rev-parse', 'HEAD']);

  // Stop W1 so resolve_task is only gated by conditions.
  await call('interrupt_agent', {
    task: 'T1',
    worker: worker.id,
    mode: 'end',
    reason: 'Work complete',
  });

  // Compaction invalidates lead confirmation -> Lead MCP tools record_task_commit / record_condition_evidence / verify_merge_proof MUST be blocked!
  await runtime.notifyCompaction(leadId);
  await call(
    'record_task_commit',
    {
      task: 'T1',
      commit: sourceCommit,
      contributor: { actorId: worker.id, role: 'author', tool: 'droid', model: 'gpt-5.4' },
    },
    /blocked until lead confirms complete state delivery/,
  );
  await call(
    'record_condition_evidence',
    {
      condition_id: 'c-test',
      kind: 'verified-before-after-test',
      for_task_id: 'T1',
      for_task_revision: 1,
      for_condition_revision: 1,
      source_commit: sourceCommit,
    },
    /blocked until lead confirms complete state delivery/,
  );

  // Deliver a fresh state packet to re-confirm lead state.
  const receipt = await runtime.deliver(projectId, '继续验证 T1', () => true);
  assert.equal(receipt.status, 'accepted');
  const guard = projects.isLeadStateConfirmed(projectId, leadId);
  assert.ok(guard.confirmed, guard.reason);
  await h.waitForIdle();

  // Record task commit via Lead MCP tool.
  const commitRes = JSON.parse(
    await call('record_task_commit', {
      task: 'T1',
      commit: sourceCommit,
      contributor: { actorId: worker.id, role: 'author', tool: 'droid', model: 'gpt-5.4' },
    }),
  ) as { commit: string };
  assert.equal(commitRes.commit, sourceCommit);

  // Bridge legacy v1 client MUST be blocked on project.evidence.record / project.task_commit.record when conditions protect the project.
  const legacyEvidence = await send(handler, events, {
    type: 'project.evidence.record',
    requestId: 'g6a-legacy-ev',
    projectId,
    conditionId: 'c-test',
    evidence: {
      kind: 'verified-before-after-test',
      forTaskId: 'T1',
      forTaskRevision: 1,
      forConditionRevision: 1,
      sourceCommit,
    },
    clientProtocolVersion: 1,
  });
  assert.equal(legacyEvidence.type, 'project.result');
  assert.equal(legacyEvidence.ok, false);
  assert.match(legacyEvidence.error, /LEGACY_CLIENT_BLOCKED_BY_ACTIVE_RESTRICTIONS/);

  // Bridge expectedRevision mismatch MUST fail with REVISION_CONFLICT.
  const revConflict = await send(handler, events, {
    type: 'project.task_commit.record',
    requestId: 'g6a-rev-conflict',
    projectId,
    taskId: 'T1',
    commit: sourceCommit,
    expectedRevision: 99,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(revConflict.type, 'project.result');
  assert.equal(revConflict.ok, false);
  assert.match(revConflict.error, /REVISION_CONFLICT/);

  // Bridge empty evidence (no git anchor, no artifact identity) MUST fail with EVIDENCE_ANCHOR_REQUIRED.
  const emptyEvidence = await send(handler, events, {
    type: 'project.evidence.record',
    requestId: 'g6a-empty-ev',
    projectId,
    conditionId: 'c-test',
    evidence: {
      kind: 'verified-before-after-test',
      forTaskId: 'T1',
      forTaskRevision: 1,
      forConditionRevision: 1,
      note: 'just saying it passed',
    },
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(emptyEvidence.type, 'project.result');
  assert.equal(emptyEvidence.ok, false);
  assert.match(emptyEvidence.error, /EVIDENCE_ANCHOR_REQUIRED/);

  // Bridge fabricated merge proof MUST fail real Git verification (GIT_OBJECT_NOT_FOUND).
  const fakeMerge = await send(handler, events, {
    type: 'project.merge_proof.verify',
    requestId: 'g6a-fake-merge',
    projectId,
    conditionId: 'c-merge',
    forTaskId: 'T1',
    forTaskRevision: 1,
    forConditionRevision: 1,
    mergeProof: {
      expectedRepo: 'local/repo',
      actualRepo: 'local/repo',
      expectedTargetRef: `refs/heads/${targetBranch}`,
      actualTargetRef: `refs/heads/${targetBranch}`,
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
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(fakeMerge.type, 'project.result');
  assert.equal(fakeMerge.ok, false);
  assert.match(fakeMerge.error, /GIT_OBJECT_NOT_FOUND/);

  // Real Git merge proof via Lead MCP tool verify_merge_proof succeeds & links worktree mergeProofRef!
  const mergeRes = JSON.parse(
    await call('verify_merge_proof', {
      condition_id: 'c-merge',
      for_task_id: 'T1',
      for_task_revision: 1,
      for_condition_revision: 1,
      merge_proof: {
        actualTargetRef: `refs/heads/${targetBranch}`,
        expectedSourceCommit: sourceCommit,
        expectedTargetParent: targetParent,
        mergeMethod: 'merge-commit',
        mergeCommit,
      },
    }),
  ) as { allowed: boolean; merge_proof_status: string };
  assert.equal(mergeRes.allowed, true);
  assert.equal(mergeRes.merge_proof_status, 'verified');

  // Record c-test via Bridge project.evidence.record (and confirm idempotent ledger replay).
  const evidenceCmd = {
    type: 'project.evidence.record' as const,
    requestId: 'g6a-real-ev',
    projectId,
    conditionId: 'c-test',
    evidence: {
      kind: 'verified-before-after-test' as const,
      forTaskId: 'T1',
      forTaskRevision: 1,
      forConditionRevision: 1,
      sourceCommit,
      note: 'All tests passed on source commit',
    },
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  };
  const evRes1 = await send(handler, events, evidenceCmd);
  assert.equal(evRes1.type, 'project.result');
  assert.equal(evRes1.ok, true);
  const evRes2 = await send(handler, events, evidenceCmd);
  assert.equal(evRes2.type, 'project.result');
  assert.equal(evRes2.ok, true);
  // Idempotent replay did NOT duplicate the evidence entry.
  const cTest = projects.find(projectId)!.conditions!.find((c) => c.id === 'c-test')!;
  assert.equal(cTest.evidence.length, 1);

  // Now both T1-bound conditions are satisfied (2/2), while project-level c-proj stays pending -> resolve_task(T1) succeeds!
  const resolved = JSON.parse(
    await call('resolve_task', { task: 'T1', summary: 'Verified fix and merged.' }),
  ) as { state: string };
  assert.equal(resolved.state, 'done');

  // A local merge proof can settle a task, but cleanup still needs its published target.
  const cleanup = await send(handler, events, {
    type: 'project.cleanup.preview',
    requestId: 'g6a-cleanup',
    projectId,
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  assert.equal(cleanup.type, 'project.cleanup.preview.result');
  assert.equal(cleanup.ok, true);
  assert.equal(cleanup.readOnly, true);
  assert.deepEqual(
    cleanup.previews.map(({ resourceKind, verdict }) => ({ resourceKind, verdict })),
    [
      { resourceKind: 'worktree', verdict: 'retain' },
      { resourceKind: 'local-branch', verdict: 'retain' },
    ],
  );
  for (const entry of cleanup.previews)
    assert.match(entry.retainReasons[0], /still using this work/);
});
