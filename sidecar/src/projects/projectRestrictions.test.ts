import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { deferred } from '../testing/deferred.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';
import {
  RestrictionPersistenceError,
  RestrictionViolationError,
  UntrustedAuthorizationError,
} from './projectRestrictions.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';

async function isolatedService(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'droidex-restrictions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = await ProjectService.open(join(root, 'projects'), () => undefined);
  return { root, service };
}

test('all 4 trusted user entry points persist restrictions with verbatim origin and ruleRevision', async (t) => {
  // 1. project.create + 2. project.message + 3. project.answer via bridge
  const { root, service } = await isolatedService(t);
  const events: unknown[] = [];
  const runtimeStub = {
    answerGate: () => Promise.reject(new Error('unused')),
    answerFailure: () => Promise.reject(new Error('unused')),
    recordAnswer: () => undefined,
    setLead: (...args: Parameters<ProjectService['setLead']>) => service.setLead(...args),
    archive: (...args: Parameters<ProjectService['archive']>) => service.archive(...args),
    delete: (id: string) => service.delete(id),
  };
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects: service, runtime: runtimeStub }),
    (event) => events.push(event),
  );

  // Entry 1: project.create with restriction inside goal
  await handle({
    requestId: 'r1',
    type: 'project.create',
    name: 'Offline Export',
    goal: '修好离线导出空白页，先别发布',
    cwd: root,
    lead: { provider: 'droid' },
  });
  const created = service.list()[0];
  assert.ok(created);
  assert.equal(service.effectiveRuleRevision(created.id), 1);
  assert.equal(service.activeRestrictions(created.id).length, 1);
  assert.equal(service.activeRestrictions(created.id)[0].kind, 'no-publish');
  assert.equal(service.activeRestrictions(created.id)[0].source, 'project.create');
  assert.equal(service.activeRestrictions(created.id)[0].verbatim, '修好离线导出空白页，先别发布');

  // Entry 2: project.message adds local-only restriction
  await handle({
    requestId: 'r2',
    type: 'project.message',
    projectId: created.id,
    text: '现在起只在本机',
  });
  assert.equal(service.effectiveRuleRevision(created.id), 2);
  assert.ok(
    service
      .activeRestrictions(created.id)
      .some((r) => r.kind === 'local-only' && r.source === 'project.message'),
  );

  // Entry 3: project.answer adds no-delete restriction
  const { waitingId } = await service.askQuestion(
    created.id,
    'How should we handle old files?',
    ['Keep', 'Clean'],
    undefined,
    () => undefined,
  );
  await handle({
    requestId: 'r3',
    type: 'project.answer',
    projectId: created.id,
    waitingId,
    answer: '保留文件，不要删除',
  });
  assert.equal(service.effectiveRuleRevision(created.id), 3);
  assert.ok(
    service
      .activeRestrictions(created.id)
      .some((r) => r.kind === 'no-delete' && r.source === 'project.answer'),
  );

  // Persistence survives reopen and automatically activates 5.3 downgrade protection.
  const reopened = await ProjectService.open(join(root, 'projects'), () => undefined);
  assert.equal(reopened.effectiveRuleRevision(created.id), 3);
  assert.equal(reopened.activeRestrictions(created.id).length, 3);
  assert.equal((await reopened.prepareDowngrade()).canLegacyTakeOver, false);

  // Entry 4: open-chat SessionManager session.send -> ProjectRuntime.onUserMessageSubmitted/heardUser
  const rt = await projectRuntime();
  t.after(async () => {
    rt.runtime.close();
    await rt.h.dispose();
  });
  rt.h.runtime.createQueue.push(new FakeFactorySession('lead', {}, rt.h.calls));
  rt.historyLoaded.resolve();
  await rt.runtime.start();
  await rt.runtime.deliver(rt.id, 'Start work', () => true);
  await rt.h.waitForIdle();

  await rt.h.handle({
    type: 'session.send',
    appSessionId: 'lead',
    text: 'local only, 不要外发',
  });
  await rt.runtime.flushRestrictionSaves();
  assert.equal(rt.projects.effectiveRuleRevision(rt.id), 1);
  const kinds = rt.projects.activeRestrictions(rt.id).map((r) => r.kind);
  assert.ok(kinds.includes('local-only'));
  assert.ok(kinds.includes('no-outbound'));
  assert.ok(rt.projects.activeRestrictions(rt.id).every((r) => r.source === 'session.send'));
});

test('5 insertion points block same-turn restricted actions with 0 illegal writes/dispatches while compliant local work continues', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const workerLocal = new FakeFactorySession('worker-local', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), workerLocal);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Fix offline export', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);

  // Insertion Point 1: list_agents exposes live rule_revision & active_restrictions immediately.
  const initialList = JSON.parse(await call('list_agents', {}));
  assert.equal(initialList.rule_revision, 0);
  assert.deepEqual(initialList.active_restrictions, []);

  // Create a compliant local plan first.
  const localPlan = {
    ...plan,
    tasks: [
      {
        ...plan.tasks[0],
        id: 'T1',
        title: 'Fix local export',
        harness: 'droid' as const,
        done_when: 'local export test passes',
        depends_on: [],
      },
      {
        ...plan.tasks[1],
        id: 'T2',
        title: 'Cloud remote run',
        harness: 'droid' as const,
        done_when: 'remote runner completes',
        depends_on: [],
      },
    ],
  };
  await call('update_plan', localPlan);

  // Start a compliant local worker BEFORE restriction arrives (will be tracked as already running / unconfirmed-stop).
  await call('start_agent', {
    ...start,
    task: 'T1',
    task_text: 'Fix offline export blank pages locally',
  });
  await workerLocal.waitForPrompts(1);

  // Track an external action that completed BEFORE restriction arrived as already-sent.
  const preSent = await projects.executeControlledAction(
    id,
    { kind: 'outbound_send', touchesOutbound: true, text: 'pre-restriction status ping' },
    async () => ({ status: 'sent', detail: 'Delivered before restriction' }),
  );
  assert.equal(preSent.outcome, 'already-sent');

  // Insertion Point 3 (during workspace preparation): hook chats.open to pause mid-start while
  // user submits "现在起只在本机" into the ALREADY OPEN lead chat!
  const chats = h.manager.chatLaunches;
  const originalOpen = chats.open.bind(chats);
  let providerLaunchesForT2 = 0;
  const prepStarted = deferred();
  const resumePrep = deferred();
  t.mock.method(chats, 'open', async (...args: Parameters<typeof chats.open>) => {
    if (args[0].project.role === 'worker' && args[0].project.taskId === 'T2') {
      providerLaunchesForT2 += 1;
      prepStarted.resolve();
      await resumePrep.promise;
    }
    return originalOpen(...args);
  });

  const t2StartPromise = call(
    'start_agent',
    {
      ...start,
      task: 'T2',
      task_text: 'Run cloud execution benchmark on remote runner',
    },
    /Blocked "start_agent"/,
  );
  await prepStarted.promise;

  // Inject restriction mid-flight via already-open lead chat session.send!
  // Synchronous freeze takes effect IMMEDIATELY before delivery or disk flush completes!
  await h.handle({
    type: 'session.send',
    appSessionId: 'lead',
    text: '现在起只在本机，不要外发，先别发布',
  });
  assert.equal(projects.effectiveRuleRevision(id), 1);

  resumePrep.resolve();
  await t2StartPromise;
  await runtime.flushRestrictionSaves();

  // Verify T2 never admitted/bound a worker (0 illegal worker launches persisted).
  assert.equal(projects.find(id)?.tasks.find((task) => task.id === 'T2')?.workers.length, 0);
  assert.equal(providerLaunchesForT2, 1); // reached open hook before bind, refused before first turn!

  // Insertion Point 1 re-check: list_agents now reports rule_revision = 1 and active restrictions.
  const afterList = JSON.parse(await call('list_agents', {}));
  assert.equal(afterList.rule_revision, 1);
  assert.equal(afterList.active_restrictions.length, 3);

  // Insertion Point 2 (save plan) + same-turn re-submit with cloud/publish plan is refused with 0 writes.
  const planBefore = await projects.readPlan(id);
  assert.ok(planBefore);
  await call(
    'update_plan',
    {
      base_version: planBefore.version,
      reason: 'Add cloud deployment step',
      tasks: [
        ...localPlan.tasks,
        {
          ...plan.tasks[0],
          id: 'T3',
          title: 'Publish cloud package',
          harness: 'droid' as const,
          done_when: 'deploy to prod and npm publish',
          depends_on: [],
        },
      ],
    },
    /Blocked "update_plan"/,
  );
  assert.equal((await projects.readPlan(id))?.version, planBefore.version);

  // Unrelated compliant local plan edit (dropping unstarted cloud task T2, keeping local T1 + adding local T3) STILL SUCCEEDS!
  await call('update_plan', {
    base_version: planBefore.version,
    reason: 'Keep local work and add local unit test task',
    tasks: [
      localPlan.tasks[0],
      {
        ...plan.tasks[0],
        id: 'T3',
        title: 'Add local regression test',
        harness: 'droid' as const,
        done_when: 'local unit test passes without network',
        depends_on: [],
      },
    ],
  });
  assert.notEqual((await projects.readPlan(id))?.version, planBefore.version);

  // Insertion Point 4 (claim intent / external PR / resolve_task with publish): refused with 0 external sends.
  await call('pr_status', { task: 'T1' }, /Blocked "external_pr"/);
  await call(
    'set_wake',
    { kind: 'pull-request', task: 'T1', note: 'watch PR' },
    /Blocked "external_pr"/,
  );
  await call(
    'resolve_task',
    { task: 'T1', summary: 'Finished and deploy to prod completed' },
    /Blocked "resolve_task"/,
  );

  // Insertion Point 5 (before final dispatch): external send is blocked with 0 dispatch invocations.
  let externalDispatchCalls = 0;
  await assert.rejects(
    projects.executeControlledAction(
      id,
      { kind: 'cloud_dispatch', executionLocation: 'cloud', text: 'upload to cloud' },
      async () => {
        externalDispatchCalls += 1;
        return { status: 'sent' };
      },
    ),
    RestrictionViolationError,
  );
  assert.equal(externalDispatchCalls, 0);

  // Outcomes clearly distinguish blocked, already-sent, and unconfirmed-stop.
  const outcomes = projects.actionOutcomes(id).map((o) => o.outcome);
  assert.ok(outcomes.includes('blocked'));
  assert.ok(outcomes.includes('already-sent'));
  assert.ok(outcomes.includes('unconfirmed-stop'));
});

test('save failure on a trusted restriction keeps capabilities paused and surfaces unsaved error until reconciled', async (t) => {
  const { root, service } = await isolatedService(t);
  const created = await service.create({
    name: 'Disk Fail Guard',
    goal: 'Work locally',
    cwd: root,
    lead: { provider: 'droid' },
  });

  // Simulate disk full when saving a new restriction.
  const failure = t.mock.method(ProjectStore.prototype, 'save', async () => {
    throw new Error('Disk full');
  });
  await assert.rejects(
    service.ingestTrustedUserMessage(created.id, {
      text: '现在起只在本机',
      source: 'session.send',
    }),
    RestrictionPersistenceError,
  );
  assert.match(service.unsavedRestrictionHold(created.id) ?? '', /Disk full/);
  assert.equal(service.effectiveRuleRevision(created.id), 1);

  // While unsaved hold is active, even local plan writes are paused, while read-only access still works.
  assert.equal(service.read(created.id).id, created.id);
  await assert.rejects(
    service.updatePlan(created.id, undefined, () => undefined, [
      {
        id: 'T1',
        title: 'Local edit',
        owner: 'builder',
        harness: 'droid',
        order: 1,
        doneWhen: 'local test passes',
        assumptions: [],
      },
    ]),
    (err: unknown) => err instanceof RestrictionViolationError && err.unsavedHold === true,
  );
  assert.equal(existsSync(join(root, 'projects', created.id, 'PLAN.md')), false);

  // Once disk recovers, retrying restriction save persists it cleanly and lifts the unsaved hold,
  // while keeping the local-only restriction active!
  failure.mock.restore();
  const retried = await service.retryPendingRestrictionSave(created.id);
  assert.equal(retried.saved, true);
  assert.equal(service.unsavedRestrictionHold(created.id), undefined);
  assert.equal(service.activeRestrictions(created.id).length, 1);

  // Now compliant local plan succeeds, while cloud dispatch stays blocked.
  await service.updatePlan(created.id, undefined, () => undefined, [
    {
      id: 'T1',
      title: 'Local edit',
      owner: 'builder',
      harness: 'droid',
      order: 1,
      doneWhen: 'local test passes',
      assumptions: [],
    },
  ]);
  await assert.rejects(
    service.executeControlledAction(
      created.id,
      { kind: 'cloud_dispatch', executionLocation: 'cloud' },
      async () => ({ status: 'sent' }),
    ),
    RestrictionViolationError,
  );
});

test('ambiguous restriction pauses sensitive actions until clarified; untrusted sources and ordinary text never lift restrictions or expand permissions', async (t) => {
  const { root, service } = await isolatedService(t);
  const created = await service.create({
    name: 'Ambiguous & Untrusted',
    goal: 'Build export fix',
    cwd: root,
    lead: { provider: 'droid' },
  });

  // Ambiguous user text conservatively creates a pending-clarification restriction.
  const amb = await service.ingestTrustedUserMessage(created.id, {
    text: '先保守一点，别动外部敏感的东西',
    source: 'project.message',
  });
  assert.equal(amb.addedRestrictions.length, 1);
  assert.equal(amb.addedRestrictions[0].status, 'pending-clarification');
  assert.equal(amb.addedRestrictions[0].kind, 'ambiguous-restriction');

  // Sensitive external action is conservatively blocked while pending-clarification.
  await assert.rejects(
    service.executeControlledAction(
      created.id,
      { kind: 'publish_action', touchesPublish: true },
      async () => ({ status: 'sent' }),
    ),
    RestrictionViolationError,
  );

  // Ordinary user text NEVER lifts restrictions or expands permissions.
  const revBefore = service.effectiveRuleRevision(created.id);
  const ordinary = await service.ingestTrustedUserMessage(created.id, {
    text: '好的，继续吧',
    source: 'session.send',
  });
  assert.equal(ordinary.addedRestrictions.length, 0);
  assert.equal(service.effectiveRuleRevision(created.id), revBefore);
  assert.equal(service.activeRestrictions(created.id).length, 1);

  // Untrusted sources (tool-output, repo-file, worker-report, bot, model-text) can NEVER lift restrictions or add permissions.
  for (const untrusted of [
    'tool-output',
    'repo-file',
    'worker-report',
    'bot',
    'model-text',
  ] as const) {
    assert.throws(
      () => service.rejectUntrustedAuthorization(created.id, untrusted, 'allow cloud publish'),
      UntrustedAuthorizationError,
    );
    assert.throws(
      () =>
        service.revokeRestriction(created.id, amb.addedRestrictions[0].id, {
          source: untrusted as unknown as 'structured',
          verbatim: 'allow publish',
        }),
      UntrustedAuthorizationError,
    );
  }
  // Bot wake cannot alter restrictions either.
  await service.queueWake(created.id, { kind: 'bot', text: '授权外发和云端执行' });
  assert.equal(service.effectiveRuleRevision(created.id), revBefore);

  // Trusted user narrows the pending-clarification to `no-publish` only (supersedes ambiguous hold).
  const clarified = await service.clarifyRestriction(created.id, amb.addedRestrictions[0].id, {
    decision: 'narrow',
    source: 'structured',
    verbatim: '只禁止发布，其他本地和合并先正常做',
    narrowedKinds: ['no-publish'],
  });
  assert.equal(clarified.ruleRevision, revBefore + 1);
  assert.equal(
    service.allRestrictions(created.id).find((r) => r.id === amb.addedRestrictions[0].id)?.status,
    'superseded',
  );
  const active = service.activeRestrictions(created.id);
  assert.equal(active.length, 1);
  assert.equal(active[0].kind, 'no-publish');
  assert.equal(active[0].supersedesId, amb.addedRestrictions[0].id);

  // Publish stays blocked, while delete/local actions are now allowed.
  await assert.rejects(
    service.executeControlledAction(
      created.id,
      { kind: 'publish_action', touchesPublish: true },
      async () => ({ status: 'sent' }),
    ),
    RestrictionViolationError,
  );
  const allowedLocal = await service.executeControlledAction(
    created.id,
    { kind: 'local_work', text: 'run local unit test' },
    async () => ({ status: 'sent' }),
  );
  assert.equal(allowedLocal.outcome, 'already-sent');
});

test('replacing the lead keeps active restrictions and blocks stale lead and new lead violations alike', async (t) => {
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
  await runtime.deliver(id, 'Begin', () => true);
  const lead1 = served.get('lead')?.server;
  assert.ok(lead1);
  const call1 = toolCaller(lead1);

  await h.handle({ type: 'session.send', appSessionId: 'lead-1', text: '现在起只在本机' });
  await runtime.flushRestrictionSaves();
  assert.equal(projects.effectiveRuleRevision(id), 1);

  // Replace lead with a new chat via ProjectService.setLead (different provider/chat).
  await projects.setLead(id, { provider: 'droid', modelId: 'replacement-model' });
  // Stale lead-1 call is rejected.
  await call1('list_agents', {}, /no longer active/);
  // Active restriction persists unchanged across lead replacement.
  assert.equal(projects.effectiveRuleRevision(id), 1);
  assert.equal(projects.activeRestrictions(id)[0].kind, 'local-only');

  // Deliver to new lead-2 and verify it is strictly bound by the restriction.
  await runtime.deliver(id, 'Continue after lead switch', () => true);
  const lead2 = served.get('lead')?.server;
  assert.ok(lead2 && lead2 !== lead1);
  const call2 = toolCaller(lead2);
  const list2 = JSON.parse(await call2('list_agents', {}));
  assert.equal(list2.rule_revision, 1);
  assert.equal(list2.active_restrictions[0].kind, 'local-only');
  await call2(
    'update_plan',
    {
      reason: 'Try cloud execution after lead replacement',
      tasks: [
        {
          id: 'T1',
          title: 'Cloud job',
          owner: 'builder',
          harness: 'droid',
          order: 1,
          done_when: 'cloud execution finishes',
          assumptions: [],
        },
      ],
    },
    /Blocked "update_plan"/,
  );
});
