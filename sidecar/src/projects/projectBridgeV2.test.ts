import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROJECT_PROTOCOL_VERSION, type ServerEvent } from '@droidex/protocol';
import { isServerEvent } from '@droidex/protocol/wire';

import { createProjectCommandHandler } from './bridge.js';
import { ProjectRequestLedger } from './projectRequestLedger.js';
import { ProjectService } from './ProjectService.js';

function stubRuntime(projects: ProjectService) {
  return {
    answerGate: async () => '',
    answerFailure: async () => undefined,
    recordAnswer: () => undefined,
    setLead: (projectId: string, lead: { provider: 'claude' | 'codex' | 'droid'; modelId?: string }) =>
      projects.setLead(projectId, lead),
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
  assert.equal(isServerEvent(event), true, `Event failed wire validation: ${JSON.stringify(event)}`);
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
