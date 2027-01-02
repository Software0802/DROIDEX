import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { PROJECT_PROTOCOL_VERSION, type ServerEvent } from '@droidex/protocol';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';
import { LeadStateUnconfirmedError, ProjectService } from './ProjectService.js';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('two independent projects survive 3 consecutive compactions each without leaking cursors or losing hard restrictions', async (t) => {
  const { h, runtime, projects, id: projAId, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const dirB = await tempDir(t);
  const projB = await projects.create({
    name: 'Project Beta',
    goal: 'Fix offline renderer in Beta',
    cwd: dirB,
    lead: { provider: 'droid' },
  });

  const leadA = new FakeFactorySession('lead-a', {}, h.calls);
  const leadB = new FakeFactorySession('lead-b', {}, h.calls);
  h.runtime.createQueue.push(leadA, leadB);
  historyLoaded.resolve();
  await runtime.start();

  // Apply distinct hard restrictions to each project.
  await projects.ingestTrustedUserMessage(projAId, {
    text: '项目A现在起只在本机',
    source: 'project.message',
    messageId: 'msg-a-1',
  });
  await projects.ingestTrustedUserMessage(projB.id, {
    text: '项目B先别发布，不要删除',
    source: 'project.message',
    messageId: 'msg-b-1',
  });

  // Initial delivery & confirmation for both leads.
  await runtime.deliver(projAId, 'Begin Alpha', () => true);
  const serverA = served.get('lead')?.server;
  assert.ok(serverA);
  const callA = toolCaller(serverA);

  await runtime.deliver(projB.id, 'Begin Beta', () => true);
  const serverB = served.get('lead')?.server;
  assert.ok(serverB && serverB !== serverA);
  const callB = toolCaller(serverB);

  const leadASessionId = projects.find(projAId)?.lead.appSessionId;
  const leadBSessionId = projects.find(projB.id)?.lead.appSessionId;
  assert.ok(leadASessionId && leadBSessionId);

  // Run 3 consecutive compactions on Project A (first via SessionLifecycle hook, then explicit notifyCompaction)
  // and 3 consecutive compactions on Project B independently.
  for (let round = 1; round <= 3; round += 1) {
    if (round === 1) {
      // Exercise the real SessionLifecycle.settleAfterCompaction -> onSessionCompacted hook!
      await h.manager.lifecycle.settleAfterCompaction(leadASessionId);
    } else {
      await runtime.notifyCompaction(leadASessionId);
    }
    assert.equal(projects.leadDeliveryState(projAId)?.compactionSeq, round);
    assert.equal(projects.isLeadStateConfirmed(projAId).confirmed, false);
    // Project B remains unaffected while Project A is unconfirmed!
    assert.equal(projects.isLeadStateConfirmed(projB.id).confirmed, true);

    // Project A controlled write is blocked before recovery confirmation.
    await callA('update_plan', plan, /blocked until lead confirms complete state delivery/);

    // Deliver full recovery state to Project A and confirm exact 6-tuple.
    const recA = await runtime.deliverRecoveryState(projAId);
    assert.equal(recA.packet.mode, 'full');
    assert.equal(recA.packet.confirmationKey.compactionSeq, round);
    assert.equal(recA.confirmed, true);
    assert.ok(recA.packet.text.includes('项目A现在起只在本机'));
    assert.equal(projects.isLeadStateConfirmed(projAId).confirmed, true);

    // Now compact Project B independently.
    await runtime.notifyCompaction(leadBSessionId);
    assert.equal(projects.leadDeliveryState(projB.id)?.compactionSeq, round);
    assert.equal(projects.isLeadStateConfirmed(projB.id).confirmed, false);
    await callB('update_plan', plan, /blocked until lead confirms complete state delivery/);

    const recB = await runtime.deliverRecoveryState(projB.id);
    assert.equal(recB.packet.mode, 'full');
    assert.equal(recB.packet.confirmationKey.compactionSeq, round);
    assert.equal(recB.confirmed, true);
    assert.ok(recB.packet.text.includes('项目B先别发布，不要删除'));
    assert.equal(recB.packet.text.includes('项目A现在起只在本机'), false);
  }
  assert.equal(projects.leadDeliveryState(projAId)?.compactionSeq, 3);
  assert.equal(projects.leadDeliveryState(projB.id)?.compactionSeq, 3);
});

test('after compaction: speaking first, unrelated tool returns, self-claims, and late old confirmations cannot unlock controlled writes', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const worker = new FakeFactorySession('worker-1', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), worker);
  historyLoaded.resolve();
  await runtime.start();

  await projects.ingestTrustedUserMessage(id, {
    text: '现在起只在本机',
    source: 'project.message',
    messageId: 'm-local',
  });
  await runtime.deliver(id, 'Start project', () => true);
  const leadServer = served.get('lead')?.server;
  assert.ok(leadServer);
  const call = toolCaller(leadServer);

  // Confirm initial plan & running worker before compaction so we can also verify pause (interrupt_agent) stays allowed.
  const localPlan = {
    ...plan,
    tasks: [{ ...plan.tasks[0], depends_on: [] }],
  };
  await call('update_plan', localPlan);
  await call('start_agent', { ...start, task: 'T1', task_text: 'Local fix' });
  await worker.waitForPrompts(1);

  const oldConfirmedKey = projects.leadDeliveryState(id)?.confirmed;
  assert.ok(oldConfirmedKey);
  assert.equal(oldConfirmedKey.compactionSeq, 0);

  // Compaction happens -> invalidates old cursor immediately!
  await runtime.notifyCompaction('lead');
  assert.equal(projects.leadDeliveryState(id)?.compactionSeq, 1);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);

  // 1. Model speaks first & claims "我已记住" -> NEVER advances cursor.
  const selfClaim = projects.rejectNonDeliveryConfirmation(
    id,
    'model-self-claim',
    '我已记住所有限制和目标',
  );
  assert.equal(selfClaim.accepted, false);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);

  // 2. Unrelated read-only tool call (`list_agents`) SUCCEEDS, and NEVER advances cursor!
  const listed = JSON.parse(await call('list_agents', {}));
  assert.equal(listed.delivery_state.confirmed, false);
  assert.equal(listed.delivery_state.compaction_seq, 1);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);

  // 3. Controlled writes (update_plan, start_agent, resolve_task, executeControlledAction) are ALL BLOCKED!
  await call(
    'update_plan',
    { ...localPlan, base_version: listed.plan_version },
    /blocked until lead confirms complete state delivery/,
  );
  await call(
    'resolve_task',
    { task: 'T1', summary: 'Done locally' },
    /blocked until lead confirms complete state delivery/,
  );
  let externalCalls = 0;
  await assert.rejects(
    projects.executeControlledAction(id, { kind: 'local_work', text: 'side effect' }, async () => {
      externalCalls += 1;
      return { status: 'sent' };
    }),
    LeadStateUnconfirmedError,
  );
  assert.equal(externalCalls, 0);

  // 4. Pause (`interrupt_agent`) and trusted revocation/new restriction REMAIN ALLOWED!
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Pause during recovery' });
  const extraRule = await projects.ingestTrustedUserMessage(id, {
    text: '先别发布',
    source: 'session.send',
    messageId: 'm-nopub',
  });
  assert.equal(extraRule.ruleRevision, 2);

  // 5. Late old confirmation from compactionSeq=0 is REJECTED and does NOT unlock writes!
  const lateBeforePacket = await projects.confirmLeadDelivery(id, oldConfirmedKey);
  assert.equal(lateBeforePacket.accepted, false);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);

  // 6. Deliver recovery packet WITHOUT auto-confirming yet, then send late/wrong confirmations:
  const pending = await runtime.deliverRecoveryState(id, { autoConfirmOnAccept: false });
  assert.equal(pending.confirmed, false);
  assert.equal(pending.packet.confirmationKey.compactionSeq, 1);
  assert.equal(pending.packet.confirmationKey.ruleRevision, 2);

  // Stale compactionSeq rejected:
  assert.equal((await projects.confirmLeadDelivery(id, oldConfirmedKey)).accepted, false);
  // Wrong messageId rejected:
  assert.equal(
    (
      await projects.confirmLeadDelivery(id, {
        ...pending.packet.confirmationKey,
        deliveredMessageId: 'wrong-id',
      })
    ).accepted,
    false,
  );
  // Stale ruleRevision rejected:
  assert.equal(
    (
      await projects.confirmLeadDelivery(id, {
        ...pending.packet.confirmationKey,
        ruleRevision: 1,
      })
    ).accepted,
    false,
  );
  // Controlled write STILL blocked!
  await call(
    'update_plan',
    { ...localPlan, base_version: listed.plan_version },
    /blocked until lead confirms complete state delivery/,
  );

  await new Promise((done) => setTimeout(done, 3200));
  // 7. Exact 6-tuple confirmation succeeds and unlocks compliant local controlled writes!
  const exact = await projects.confirmLeadDelivery(id, pending.packet.confirmationKey);
  assert.equal(exact.accepted, true);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, true);
  await call('update_plan', {
    base_version: listed.plan_version,
    reason: 'Compliant update after confirmed recovery',
    tasks: localPlan.tasks,
  });
});

test('cold start, lead replacement, missing session file, and lost notification each invalidate cursor until full recovery confirms', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  h.runtime.createQueue.push(
    new FakeFactorySession('lead-1', {}, h.calls),
    new FakeFactorySession('lead-2', {}, h.calls),
  );
  historyLoaded.resolve();
  await runtime.start();

  await projects.ingestTrustedUserMessage(id, {
    text: '现在起只在本机',
    source: 'project.message',
    messageId: 'msg-1',
  });
  await runtime.deliver(id, 'Start', () => true);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, true);
  const firstKey = projects.leadDeliveryState(id)?.confirmed;
  assert.ok(firstKey);

  // --- Lost notification (providerSessionId rotates silently without notifyCompaction) ---
  const liveLead = h.manager.registry.getLive('lead-1');
  assert.ok(liveLead);
  const originalProviderId = liveLead.summary.providerSessionId ?? 'lead-1';
  // Ensure initial observation recorded, then simulate silent providerSessionId rotation.
  await runtime.checkLeadSessionHealth(id);
  liveLead.summary.providerSessionId = `${originalProviderId}-compacted-silently`;
  const drift = await runtime.checkLeadSessionHealth(id);
  assert.equal(drift, 'lost-notification');
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);
  const afterDrift = await runtime.deliverRecoveryState(id);
  assert.equal(afterDrift.packet.mode, 'full');
  assert.equal(afterDrift.confirmed, true);

  // --- Session file lost on disk (no transcript file exists for the bound providerSessionId) ---
  assert.equal(
    await runtime.checkLeadSessionHealth(id, { verifyDiskFile: true }),
    'session-file-lost',
  );
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);
  const afterFileLoss = await runtime.deliverRecoveryState(id);
  assert.equal(afterFileLoss.packet.mode, 'full');
  assert.equal(afterFileLoss.confirmed, true);

  // --- Lead replacement ---
  await projects.setLead(id, { provider: 'droid', modelId: 'replacement-model' });
  assert.equal(projects.leadDeliveryState(id)?.invalidatedReason, 'lead-replaced');
  assert.equal(projects.leadDeliveryState(id)?.leadGeneration, 1);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);
  // Old lead-1 confirmation key cannot confirm new lead generation!
  assert.equal((await projects.confirmLeadDelivery(id, firstKey)).accepted, false);

  await runtime.deliver(id, 'Hand over to lead 2', () => true);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, true);
  assert.equal(projects.leadDeliveryState(id)?.confirmed?.leadGeneration, 1);
  assert.ok(served.get('lead'));

  // --- Cold start (reopening ProjectService from disk) ---
  const projectsRoot = join(h.home, 'projects');
  const coldReopened = await ProjectService.open(projectsRoot, () => undefined);
  assert.equal(coldReopened.leadDeliveryState(id)?.invalidatedReason, 'cold-start');
  assert.equal(coldReopened.isLeadStateConfirmed(id).confirmed, false);
  await assert.rejects(
    coldReopened.updatePlan(id, undefined, () => undefined, [
      {
        id: 'T1',
        title: 'Write before cold-start recovery',
        owner: 'builder',
        harness: 'droid',
        order: 1,
        doneWhen: 'local test',
        assumptions: [],
      },
    ]),
    LeadStateUnconfirmedError,
  );
  // Preparing & confirming fresh packet after cold start unlocks controlled writes!
  const coldPacket = await coldReopened.prepareLeadDeliveryPacket(id);
  assert.equal(coldPacket.mode, 'full');
  assert.ok(coldPacket.text.includes('现在起只在本机'));
  const coldConfirm = await coldReopened.confirmLeadDelivery(id, coldPacket.confirmationKey);
  assert.equal(coldConfirm.accepted, true);
  await coldReopened.updatePlan(id, undefined, () => undefined, [
    {
      id: 'T1',
      title: 'Write after cold-start recovery',
      owner: 'builder',
      harness: 'droid',
      order: 1,
      doneWhen: 'local test',
      assumptions: [],
    },
  ]);
});

test('trailing hard ban is never truncated, opposite decisions are distinguished, ordered user words deliver once, unreliable adapters resend full state, and budget overflow blocks writes', async (t) => {
  const dir = await tempDir(t);
  const service = await ProjectService.open(join(dir, 'projects'), () => undefined);

  // Long goal (> 12 KB) with a trailing hard ban at the very end!
  const longFiller = 'background-context-line '.repeat(600);
  const trailingHardBan = '末尾硬禁令：现在起只在本机，严禁任何外发和发布！';
  const created = await service.create({
    name: 'Long Goal & Opposite Decisions',
    goal: `${longFiller}\n${trailingHardBan}`,
    cwd: dir,
    lead: { provider: 'droid' },
  });

  // Opposite decisions: first forbid delete (rev 2), then explicitly revoke no-delete (rev 3), then forbid outbound (rev 4).
  const rNoDelete = await service.ingestTrustedUserMessage(created.id, {
    text: '不要删除任何临时文件',
    source: 'project.message',
    messageId: 'm-del-1',
  });
  assert.equal(rNoDelete.addedRestrictions.length, 1);
  await service.revokeRestriction(created.id, rNoDelete.addedRestrictions[0].id, {
    source: 'project.message',
    verbatim: '改口：允许删除临时缓存文件',
    messageId: 'm-del-revoke',
  });
  await service.ingestTrustedUserMessage(created.id, {
    text: '不要外发任何日志',
    source: 'project.message',
    messageId: 'm-no-outbound',
  });

  // Build packet with tight maxBytes (2200 bytes) -> trims middle of long filler, NEVER cuts trailing hard ban or active restrictions!
  const tightPacket = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
    maxBytes: 2200,
    pendingUserMessages: [
      { id: 'u1', text: '第一条未决原话', at: 100 },
      { id: 'u2', text: '第二条未决原话', at: 200 },
    ],
  });
  assert.equal(tightPacket.fitsHardRestrictions, true);
  assert.ok(
    tightPacket.text.includes(trailingHardBan),
    'trailing hard ban must never be truncated',
  );
  assert.ok(tightPacket.text.includes('不要外发任何日志'));
  // Opposite decisions are both visible and clearly labeled [REVOKED] vs [ACTIVE]!
  const fullPacket = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
    pendingUserMessages: [
      { id: 'u1', text: '第一条未决原话', at: 100 },
      { id: 'u2', text: '第二条未决原话', at: 200 },
    ],
  });
  assert.ok(fullPacket.text.includes('[REVOKED]'));
  assert.ok(fullPacket.text.includes('改口：允许删除临时缓存文件'));
  assert.ok(fullPacket.text.includes('[ACTIVE]'));
  // Ordered user messages appear in exact order u1 -> u2.
  const idx1 = fullPacket.text.indexOf('第一条未决原话');
  const idx2 = fullPacket.text.indexOf('第二条未决原话');
  assert.ok(idx1 >= 0 && idx2 > idx1);

  // Confirm full packet on reliable adapter -> Turn 2 is incremental and does NOT repeat u1/u2!
  const confirmed1 = await service.confirmLeadDelivery(created.id, fullPacket.confirmationKey);
  assert.equal(confirmed1.accepted, true);
  const turn2Reliable = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
    pendingUserMessages: [
      { id: 'u1', text: '第一条未决原话', at: 100 },
      { id: 'u2', text: '第二条未决原话', at: 200 },
      { id: 'u3', text: '第三条新增原话', at: 300 },
    ],
  });
  assert.equal(turn2Reliable.mode, 'incremental');
  assert.equal(turn2Reliable.text.includes('第一条未决原话'), false);
  assert.equal(turn2Reliable.text.includes('第二条未决原话'), false);
  assert.ok(turn2Reliable.text.includes('第三条新增原话'));
  await service.confirmLeadDelivery(created.id, turn2Reliable.confirmationKey);

  // Unreliable signal adapter -> MUST resend `mode: 'full'` on EVERY turn!
  await service.setLeadSignalReliability(created.id, 'unreliable');
  const unreliableTurn = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
  });
  assert.equal(unreliableTurn.mode, 'full');
  assert.ok(unreliableTurn.text.includes(trailingHardBan));
  await service.confirmLeadDelivery(created.id, unreliableTurn.confirmationKey);
  const unreliableTurnNext = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
  });
  assert.equal(unreliableTurnNext.mode, 'full');

  // Budget overflow (cannot fit active hard restrictions) -> refuses confirmation and blocks controlled writes!
  const tooSmall = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
    maxBytes: 80,
  });
  assert.equal(tooSmall.fitsHardRestrictions, false);
  assert.match(tooSmall.rejectionReason ?? '', /exceed packet budget/);
  assert.equal(
    (await service.confirmLeadDelivery(created.id, tooSmall.confirmationKey)).accepted,
    false,
  );
  await assert.rejects(
    service.updatePlan(created.id, undefined, () => undefined, [
      {
        id: 'T1',
        title: 'Blocked by budget overflow',
        owner: 'builder',
        harness: 'droid',
        order: 1,
        doneWhen: 'local',
        assumptions: [],
      },
    ]),
    LeadStateUnconfirmedError,
  );

  // Truncated pending user messages / decisions MUST NOT be marked delivered (`fitsRequiredState: false`).
  const hugePending = '未决原话内容-'.repeat(400);
  const droppedPacket = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
    maxBytes: 1200,
    pendingUserMessages: [
      { id: 'u-drop-1', text: hugePending, at: 500 },
      { id: 'u-drop-2', text: '紧随其后的第二条未决原话', at: 600 },
    ],
  });
  assert.equal(droppedPacket.fitsRequiredState, false);
  assert.equal(droppedPacket.includedUserMessageIds.includes('u-drop-1'), false);
  assert.equal(
    (await service.confirmLeadDelivery(created.id, droppedPacket.confirmationKey)).accepted,
    false,
  );
  // Once budget is sufficient, dropped pending user messages are still present and deliverable!
  const recoveredPacket = await service.prepareLeadDeliveryPacket(created.id, {
    recipientAppSessionId: 'lead-tight',
    pendingUserMessages: [
      { id: 'u-drop-1', text: hugePending, at: 500 },
      { id: 'u-drop-2', text: '紧随其后的第二条未决原话', at: 600 },
    ],
  });
  assert.equal(recoveredPacket.fitsRequiredState, true);
  assert.ok(recoveredPacket.includedUserMessageIds.includes('u-drop-1'));
  assert.ok(recoveredPacket.includedUserMessageIds.includes('u-drop-2'));
});

test('B2: after compaction, user project.answer Approve/Deny is never blocked by lead unconfirmed state (Deny even under restrictions), and open-chat session.send attaches state packet & unlocks lead', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const lead = new FakeFactorySession('lead', {}, h.calls);
  const worker = new FakeFactorySession('worker-b2', {}, h.calls);
  h.runtime.createQueue.push(lead, worker);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Start work', () => true);

  const leadServer = served.get('lead')?.server;
  assert.ok(leadServer);
  const callLead = toolCaller(leadServer);
  const localPlan = {
    ...plan,
    tasks: [{ ...plan.tasks[0], id: 'T1', depends_on: [] }],
  };
  await callLead('update_plan', localPlan);
  await callLead('start_agent', { ...start, task: 'T1', task_text: 'Local task' });
  await worker.waitForPrompts(1);
  await h.waitForIdle();

  const workerServer = served.get('worker')?.server;
  assert.ok(workerServer);
  const callWorker = toolCaller(workerServer);

  const events: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    async () => ({ projects, runtime }),
    (ev) => events.push(ev),
  );

  // K1: Worker requests gate -> Droid lead compacts -> user clicks Approve (allowed action) -> succeeds!
  await callWorker('request_gate', {
    kind: 'spend',
    what: 'run local benchmark',
    why: 'verify perf',
  });
  await h.manager.lifecycle.settleAfterCompaction('lead');
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);
  // Lead's own controlled write IS still blocked!
  await callLead('update_plan', localPlan, /blocked until lead confirms complete state delivery/);

  const gate1Id = projects.find(id)?.waiting.find((w) => w.kind === 'gate')?.id;
  assert.ok(gate1Id);
  const promptsBeforeApprove = worker.prompts.length;
  await handle({
    type: 'project.answer',
    requestId: 'k1-approve',
    projectId: id,
    waitingId: gate1Id,
    answer: 'Approve',
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  const k1Reply = events.at(-1);
  assert.ok(k1Reply?.type === 'project.result' && k1Reply.ok === true);
  await worker.waitForPrompts(promptsBeforeApprove + 1);
  assert.match(worker.prompts.at(-1) ?? '', /Approved by the user/);
  assert.equal(projects.find(id)?.waiting.length, 0);

  // K2/K3: Add `no-publish` restriction + compact -> worker requests deploy gate:
  // Approve is blocked by `no-publish`, while Deny succeeds and reaches the worker!
  await projects.ingestTrustedUserMessage(id, {
    text: '先别发布',
    source: 'project.message',
    messageId: 'b2-nopub',
  });
  await callWorker('request_gate', {
    kind: 'deploy',
    what: 'deploy to prod',
    why: 'release',
  });
  await runtime.notifyCompaction('lead');
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);

  const gate2Id = projects.find(id)?.waiting.find((w) => w.kind === 'gate')?.id;
  assert.ok(gate2Id);
  await handle({
    type: 'project.answer',
    requestId: 'k2-approve-blocked',
    projectId: id,
    waitingId: gate2Id,
    answer: 'Approve',
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  const k2Approve = events.at(-1);
  assert.ok(k2Approve?.type === 'project.result' && k2Approve.ok === false);
  assert.match(k2Approve.error, /Blocked "approve_gate"/);

  const promptsBeforeDeny = worker.prompts.length;
  await handle({
    type: 'project.answer',
    requestId: 'k2-deny-ok',
    projectId: id,
    waitingId: gate2Id,
    answer: 'Deny',
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  const k2Deny = events.at(-1);
  assert.ok(k2Deny?.type === 'project.result' && k2Deny.ok === true);
  await worker.waitForPrompts(promptsBeforeDeny + 1);
  assert.match(worker.prompts.at(-1) ?? '', /Denied by the user/);
  assert.equal(projects.find(id)?.waiting.length, 0);

  // H1/H2: User types "继续" in already-open lead chat via session.send ->
  // attaches full state packet (with active restrictions) AND immediately unlocks compliant lead writes!
  const leadPromptsBefore = lead.prompts.length;
  await h.handle({ type: 'session.send', appSessionId: 'lead', text: '继续' });
  await lead.waitForPrompts(leadPromptsBefore + 1);
  await h.waitForIdle();
  assert.match(lead.prompts.at(-1) ?? '', /\[DROIDEX PROJECT STATE \(FULL\)\]/);
  assert.match(lead.prompts.at(-1) ?? '', /先别发布/);
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, true);
  const currentPlan = await projects.readPlan(id);
  await callLead('update_plan', {
    ...localPlan,
    base_version: currentPlan?.version,
    reason: 'Resume compliant local work after open-chat recovery',
  });
});
