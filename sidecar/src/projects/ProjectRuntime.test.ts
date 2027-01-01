import assert from 'node:assert/strict';
import { utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import type { HarnessLimits } from '../providers/harnessLimits.js';
import { PROJECT_WORKER_GUIDE, WORKER_REPORT_GUIDE } from '../sessionGuidance.js';
import { openChildForParent } from '../testing/childSettingsTestSupport.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { fastForward } from '../testing/fastForward.js';
import { writeProviderConversation } from '../testing/historyCharacterizationSupport.js';
import { enableAlt, end, plan, start, testLimits, toolCaller } from '../testing/leadToolFixture.js';
import {
  altWorker,
  initWorktreeRepo,
  leadWithLimits,
  mockWorkerChats,
  projectRuntime,
  queuedWorker,
  runningWorker,
} from '../testing/projectRuntimeFixture.js';
import { errorEvents } from '../testing/sessionManagerTestContext.js';
import { createProjectCommandHandler } from './bridge.js';
import { packText, readProjectContext } from './projectStartPack.js';
import { PortRanges } from './portRanges.js';

test('a worker finishing silently after a rejected interrupt is asked to report', async (t) => {
  const { call, h, projects, runtime, id } = await leadWithLimits(t);
  await initWorktreeRepo(h.home);
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.createQueue.push(worker);
  const { app_session_id: appSessionId }: { app_session_id: string } = JSON.parse(
    await call('start_agent', start),
  );
  await worker.waitForPrompts(2);
  await t.waitFor(() => assert.ok(projects.read(id).tasks[0].workers[0].missingReport));
  const member = await runtime.serve({ id: appSessionId, isCurrent: () => true });
  assert.ok(member);
  await toolCaller(member.server)('report', {
    status: 'working',
    summary: 'Ready for another turn.',
  });
  const before = projects.leadRecord(id).inbox.length;
  const stream = worker.deferNextStream();
  t.mock.method(worker, 'interrupt', async () => {
    throw new Error('Interrupt refused');
  });
  const sending = h.handle({ type: 'session.send', appSessionId, text: 'Check the tests' });
  try {
    await worker.waitForPrompts(3);
    await call('interrupt_agent', { ...end, mode: 'turn' }, /Interrupt refused/);
  } finally {
    stream.resolve();
    await sending;
  }
  await worker.waitForPrompts(4);
  assert.match(worker.prompts[3], /ended without a report/);
  await t.waitFor(() => assert.ok(projects.read(id).tasks[0].workers[0].missingReport));
  const { inbox } = projects.leadRecord(id);
  assert.equal(inbox.length, before + 1);
  assert.match(inbox[before].text, /Report still needed/);
});

test('start_agent and limit-reset use the exhausted window, not an earlier reset', async (t) => {
  const reset = Date.now() + 3_600_000;
  const { call, projects, id } = await leadWithLimits(
    t,
    testLimits(() => ({
      meters: [
        { id: 'five', window: 'five_hour', usedPercent: 12, resetsAt: reset - 600_000 },
        { id: 'week', window: 'weekly', usedPercent: 100, resetsAt: reset },
      ],
    })),
  );
  const refusal = await call('start_agent', start);
  assert.match(refusal, /"state":"waiting for allowance".*Droid allowance.*spent until/);
  const time = new Date(reset).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  assert.ok(refusal.includes(time), refusal);
  const wake: { wake_id: string } = JSON.parse(
    await call('set_wake', { kind: 'limit-reset', harness: 'droid', note: 'Retry' }),
  );
  assert.deepEqual(projects.leadRecord(id).wakes, [
    { id: wake.wake_id, kind: 'time', at: reset + 60_000, note: 'Droid limit reset: Retry' },
  ]);
});

test('limit-reset waits for both exhausted windows to clear, otherwise for the soonest reset', async (t) => {
  const later = Date.now() + 7_200_000;
  const sooner = later - 600_000;
  let usedPercent = 100;
  let [five, week] = [sooner, later];
  const { call } = await leadWithLimits(
    t,
    testLimits(() => ({
      meters: [
        { id: 'five', window: 'five_hour', usedPercent, resetsAt: five },
        { id: 'week', window: 'weekly', usedPercent, resetsAt: week },
      ],
    })),
  );
  const wakeAt = async (): Promise<string> =>
    JSON.parse(await call('set_wake', { kind: 'limit-reset', harness: 'droid', note: 'Retry' })).at;
  assert.equal(await wakeAt(), new Date(later + 60_000).toISOString());

  usedPercent = 20;
  [five, week] = [later, sooner];
  assert.equal(await wakeAt(), new Date(sooner + 60_000).toISOString());
  await call('set_wake', { kind: 'limit-reset', harness: 'devin', note: 'Retry' }, /no reset time/);
});

test('an exhausted window without a reset cannot borrow another window’s reset', async (t) => {
  const reset = Date.now() + 3_600_000;
  let weekly = 50;
  const { call, projects, id } = await leadWithLimits(
    t,
    testLimits(() => ({
      meters: [
        { id: 'five', window: 'five_hour', usedPercent: 100 },
        { id: 'week', window: 'weekly', usedPercent: weekly, resetsAt: reset },
      ],
    })),
  );
  for (weekly of [50, 100]) {
    assert.match(await call('start_agent', start), /Droid allowance for hard work is spent\./);
    await call(
      'set_wake',
      { kind: 'limit-reset', harness: 'droid', note: 'Retry' },
      /no reset time/,
    );
  }
  assert.deepEqual(projects.leadRecord(id).wakes, []);
});

test('a ready Droid can renew an enabled Alt login even when usage is unknown', async (t) => {
  const limits = testLimits();
  const { call, h, runtime, projects, id } = await leadWithLimits(t, limits);
  await initWorktreeRepo(h.home);
  const altStart = { ...start, profile: 'alt' };
  await call('start_agent', altStart, /enabled Droid profile/);
  await enableAlt(t, h.home);
  const { availableModels: models = [] } = altWorker('list', []).initResult;
  t.mock.method(h.runtime, 'readLoginModels', async () => ({ models, defaultModelId: 'alt-only' }));
  const result: Awaited<ReturnType<HarnessLimits['read']>> = JSON.parse(
    await call('check_limits', { harness: 'droid' }),
  );
  assert.deepEqual(
    result.harnesses.map(({ profile, signed_in, state }) => [profile, signed_in, state]),
    [
      ['main', true, 'unknown'],
      ['alt', false, 'unknown'],
    ],
  );
  const catalog = await h.manager.chatLaunches.catalog();
  const notReady = t.mock.method(h.manager.chatLaunches, 'catalog', async () =>
    catalog.map((status) => ({ ...status, readiness: 'unauthenticated' })),
  );
  await call('start_agent', altStart, /not installed or not signed in/);
  notReady.mock.restore();

  h.runtime.createQueue.push(altWorker('alt-worker', h.calls));
  assert.match(await call('start_agent', altStart), /"state":"working"/);
  // Settle the empty worker turn's wake before taking the next plan snapshot.
  await projects.readFile(id, 'TEAM.md');
  assert.equal(h.runtime.createCalls.at(-1)?.droidProfile, 'alt');
  assert.equal(h.runtime.createCalls.at(-1)?.modelId, 'alt-only');

  const logins = async () =>
    (await runtime['desk'].offerings()).map(({ profile, model }) => [profile ?? 'main', model.id]);
  assert.ok(!(await logins()).some(([profile]) => profile === 'alt'));
  await writeFile(join(h.home, '.droid-alt-home', '.factory', 'auth.v2.file'), '');
  assert.ok((await logins()).some(([profile, model]) => profile === 'alt' && model === 'alt-only'));
  h.runtime.createQueue.push(altWorker('next-alt-worker', h.calls));
  await call('start_agent', { ...altStart, task: 'T2', model: 'alt-only', effort: 'low' });
  assert.equal(h.runtime.createCalls.at(-1)?.modelId, 'alt-only');
  assert.equal(h.runtime.createCalls.at(-1)?.reasoningEffort, 'low');
});

test('start_agent runs the Alt default Droid reports, not one only Main has', async (t) => {
  const { call, h } = await leadWithLimits(t);
  await initWorktreeRepo(h.home);
  await enableAlt(t, h.home);
  const factory = join(h.home, '.droid-alt-home', '.factory');
  const settings = { sessionDefaultSettings: { model: 'custom:main-only' } };
  await writeFile(join(factory, 'settings.json'), JSON.stringify(settings));
  await writeFile(join(factory, 'auth.v2.file'), '');
  const custom = { id: 'custom:main-only', displayName: 'Main only', isCustom: true };
  const catalog = await h.manager.chatLaunches.catalog();
  t.mock.method(h.manager.chatLaunches, 'catalog', async () =>
    catalog.map((status) => ({ ...status, models: [custom, ...status.models] })),
  );
  const { availableModels: models = [] } = altWorker('list', []).initResult;
  const listed = async () => ({ models, defaultModelId: 'z-configured' });
  const read = t.mock.method(h.runtime, 'readLoginModels', listed);
  read.mock.mockImplementation(() => Promise.reject(new Error('The login has expired.')));
  await call('start_agent', { ...start, profile: 'alt' }, /unavailable: The login has expired/);

  read.mock.mockImplementation(listed);
  h.runtime.createQueue.push(altWorker('alt-worker', h.calls));
  await call('start_agent', { ...start, profile: 'alt' });
  assert.equal(h.runtime.createCalls.at(-1)?.modelId, 'z-configured');
});

test('dispatch keeps a sealed Main login eligible when its usage probe cannot sign in', async (t) => {
  const limits = testLimits();
  const { h, runtime } = await leadWithLimits(t, limits);
  const { harnesses } = await limits.read('droid');
  t.mock.method(limits, 'read', async () => ({
    harnesses: harnesses.map((row) => ({ ...row, signed_in: false })),
  }));
  await writeFile(join(h.home, '.factory', 'auth.v2.loginkeychain'), '');
  const [main] = await runtime['desk'].offerings();
  assert.equal(main?.profile, undefined);
  assert.equal(main?.allowance.band, 'unknown');
});

test("a closed lead's tools stop working, even once the chat reopens", async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  historyLoaded.resolve();
  await runtime.start();
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  await fastForward(t, lead.waitForPrompts(1));
  t.mock.timers.reset();
  const leadId = projects.find(id)?.lead.appSessionId;
  assert.ok(leadId);
  const list = served.get('lead')?.server.tools.find((tool) => tool.name === 'list_agents');
  assert.ok(list);
  const listed = async () => {
    const reply = await list.handler({});
    assert.ok(typeof reply !== 'string');
    const [block] = reply.content;
    assert.ok(block?.type === 'text');
    return block.text;
  };
  assert.doesNotMatch(await listed(), /no longer active/);

  await h.handle({ type: 'session.close', appSessionId: leadId });
  assert.match(await listed(), /no longer active/);
  writeProviderConversation(h.home, lead.sessionId, 'Ship it');
  h.runtime.loadQueue.set(lead.sessionId, [new FakeFactorySession(lead.sessionId, {}, h.calls)]);
  await h.handle({ type: 'session.resume', appSessionId: leadId });
  assert.ok(h.manager.isSessionLive(leadId));
  assert.match(await listed(), /no longer active/);
});

test(
  'a Project worker can report after launch and resume, but the closed server cannot write',
  { timeout: 15_000 },
  async (t) => {
    const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
    t.after(async () => {
      runtime.close();
      await projects.rename(id, 'Release');
      await h.dispose();
    });
    await initWorktreeRepo(h.home);

    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const lead = new FakeFactorySession('lead', {}, h.calls);
    const worker = new FakeFactorySession('worker', {}, h.calls);
    h.runtime.createQueue.push(lead, worker);
    historyLoaded.resolve();
    await runtime.start();
    await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
    await fastForward(t, lead.waitForPrompts(1));
    const leadServer = served.get('lead')?.server;
    assert.ok(leadServer);
    const callLead = toolCaller(leadServer);
    await callLead('update_plan', {
      ...plan,
      tasks: plan.tasks.slice(0, 2),
    });
    const {
      app_session_id: workerId,
      worktree,
      ports,
    }: {
      app_session_id: string;
      worktree: string;
      ports: string;
    } = JSON.parse(await callLead('start_agent', start));
    const registration = projects
      .find(id)
      ?.worktreeRegistrations?.find((entry) => entry.workerId === 'W1');
    assert.ok(registration?.resourceRoot);
    const env = {
      DROIDEX_PORT_RANGE: '4100-4109',
      DROIDEX_PORT_START: '4100',
      DROIDEX_PORT_END: '4109',
    };
    const workerEnv = { ...env, DROIDEX_PROJECT_CLEANUP_ROOT: registration.resourceRoot.path };
    assert.equal(ports, '4100-4109');
    const brief = (await projects.readFile(id, 'tasks/T1/BRIEF.md')).content;
    assert.match(brief, /^ports: 4100-4109$/m);
    assert.ok(brief.includes(WORKER_REPORT_GUIDE));
    assert.deepEqual(h.runtime.createCalls.at(-1)?.extraEnv, workerEnv);
    assert.equal(h.runtime.createCalls.at(-1)?.systemPrompt, PROJECT_WORKER_GUIDE);
    await worker.waitForPrompts(1);
    // The brief, then the only thing this Project's tasks start with: what they can open.
    assert.equal(
      worker.prompts[0],
      [
        brief,
        '',
        '## Open only when your task needs it',
        '',
        'Use read_team with file "plan", or file "note" and the path as name.',
        '- PLAN.md, about 55 tokens',
      ].join('\n'),
    );
    // The fake ignores the follow-up. Let its notice reach the lead before asking a question.
    await fastForward(t, lead.waitForPrompts(2));
    assert.match(
      lead.prompts[1],
      /Report still needed\. The worker ended the follow-up without reporting/,
    );
    assert.equal(h.manager.sessionSummary(workerId)?.projectTools, 'worker-5');
    const questions = [
      { index: 2, question: 'Which example?', options: [{ label: 'First' }] },
      { index: 5, question: 'Which color?', options: [] },
    ];
    const pending = h.manager['interactions']
      .interactionsFor({ id: workerId })
      .requestQuestion(questions);
    await fastForward(t, lead.waitForPrompts(3));
    t.mock.timers.reset();
    assert.match(lead.prompts[2], /1\. Which example.*First.*\n2\. Which color/);
    const requested = h.events.findLast((event) => event.type === 'question.requested');
    assert.ok(requested?.type === 'question.requested');
    const input = { task: 'T1', request_id: requested.question.requestId };
    const listed = await callLead('list_agents', {});
    assert.ok(listed.includes(input.request_id));
    assert.match(
      await callLead('list_agents', { task: 'T1' }),
      /1\. Which example.*First.*2\. Which color/,
    );
    await callLead('answer_agent', { ...input, text: 'First' }, /one non-empty line/);
    await callLead('answer_agent', { ...input, text: 'First\nBlue' });
    assert.deepEqual((await pending).answers, [
      { index: 2, question: 'Which example?', selected: [], custom: 'First' },
      { index: 5, question: 'Which color?', selected: [], custom: 'Blue' },
    ]);
    const workerServer = served.get('worker')?.server;
    assert.ok(workerServer);
    const callWorker = toolCaller(workerServer);
    await callWorker('report', { status: 'working', summary: 'First handoff' });
    const handoff = () => callLead('read_handoff', { task: 'T1' });
    assert.match(await handoff(), /"stale":false/);
    const changed = join(worktree, 'a dirty file.txt');
    await writeFile(changed, 'dirty');
    const newest = Date.now() / 1_000 + 1;
    await utimes(changed, newest, newest);
    assert.match(await handoff(), /An uncommitted change is newer/);

    await h.handle({ type: 'session.close', appSessionId: workerId });
    writeProviderConversation(h.home, worker.sessionId, 'Implement the change');
    h.runtime.loadQueue.set(worker.sessionId, [
      new FakeFactorySession(worker.sessionId, {}, h.calls),
    ]);
    await h.handle({ type: 'session.resume', appSessionId: workerId });
    assert.deepEqual(h.runtime.loadCalls.at(-1)?.handlers.extraEnv, workerEnv);
    await openChildForParent(h, workerId, {
      childSessionId: 'child-logical',
      providerSessionId: 'child-backend',
      role: 'worker',
      modelId: 'worker-model',
    });
    assert.deepEqual(h.runtime.loadCalls.at(-1)?.handlers.extraEnv, workerEnv);
    const resumedServer = served.get('worker')?.server;
    assert.ok(resumedServer && resumedServer !== workerServer);
    await callWorker(
      'report',
      { status: 'working', summary: 'Stale write' },
      /no longer the worker/,
    );
    await toolCaller(resumedServer)('report', { status: 'working', summary: 'Resumed handoff' });
    assert.match(await handoff(), /Resumed handoff/);

    await callLead('interrupt_agent', end);
    h.runtime.createQueue.push(new Error('Fixture refused the start'));
    await callLead('start_agent', { ...start, task: 'T2' }, /Fixture refused the start/);
    const refusedEnv = h.runtime.createCalls.at(-1)?.extraEnv;
    assert.ok(refusedEnv?.DROIDEX_PROJECT_CLEANUP_ROOT);
    assert.notEqual(
      refusedEnv.DROIDEX_PROJECT_CLEANUP_ROOT,
      workerEnv.DROIDEX_PROJECT_CLEANUP_ROOT,
    );
    assert.deepEqual(refusedEnv, {
      ...env,
      DROIDEX_PROJECT_CLEANUP_ROOT: refusedEnv.DROIDEX_PROJECT_CLEANUP_ROOT,
    });
    assert.match(await callLead('start_agent', { ...start, task: 'T2' }), /"ports":"4100-4109"/);
  },
);

test('OpenCode and Devin briefs, lead messages and forwarded user captions stay unchanged', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  historyLoaded.resolve();
  await runtime.start();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  await projects.queueWake(id, { kind: 'message', text: 'Keep the examples.' });
  await fastForward(t, lead.waitForPrompts(1));
  t.mock.timers.reset();
  await h.waitForIdle();
  const server = served.get('lead')?.server;
  assert.ok(server);
  const callLead = toolCaller(server);
  const providers = ['opencode', 'devin'] as const;
  const chats = h.manager.chatLaunches;
  const { summaries, firstPrompts, followUps } = mockWorkerChats(t, chats);
  t.mock.method(chats, 'catalog', async () =>
    providers.map((provider) => ({
      provider,
      readiness: 'ready',
      defaultModelId: 'test-model',
      models:
        provider === 'devin' ? [] : [{ id: 'test-model', displayName: 'Test', isCustom: false }],
    })),
  );
  await callLead('update_plan', { ...plan, tasks: plan.tasks.slice(0, providers.length) });
  for (const [index, provider] of providers.entries()) {
    const task = `T${index + 1}`;
    const appSessionId = `worker-${provider}`;
    await callLead('start_agent', { ...start, task, harness: provider });
    assert.equal(summaries.get(appSessionId)?.modelId, 'test-model');
    const brief = (await projects.readFile(id, `tasks/${task}/BRIEF.md`)).content;
    const { every } = await readProjectContext(projects, id);
    assert.equal(firstPrompts.get(appSessionId), `${brief}\n\n${packText(every)}`);
    await callLead('message_agent', { task, sender: 'lead', text: 'Run the check.' });
    assert.equal(followUps.get(appSessionId), 'From the lead:\n\nRun the check.');
    await callLead('message_agent', { task, sender: 'user', text: 'Keep the examples.' });
    assert.match(
      followUps.get(appSessionId) ?? '',
      /^Forwarded from project chat \(user message [^)]+\):\n\nKeep the examples\.$/,
    );
  }
});

test(
  'a terminal report closes the worker and gives its port block to the next queued worker',
  { timeout: 15_000 },
  async (t) => {
    const { h, runtime, projects, id, historyLoaded, served, problems } = await projectRuntime();
    t.after(async () => {
      runtime.close();
      await h.dispose();
    });
    await initWorktreeRepo(h.home);
    const lead = new FakeFactorySession('lead', {}, h.calls);
    const workers = ['T1', 'T2', 'T3', 'T4', 'T5'].map(
      (id) => new FakeFactorySession(id, {}, h.calls),
    );
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    h.runtime.createQueue.push(lead, ...workers);
    historyLoaded.resolve();
    await runtime.start();
    await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
    await fastForward(t, lead.waitForPrompts(1));
    t.mock.timers.reset();
    const leadServer = served.get('lead')?.server;
    assert.ok(leadServer);
    const callLead = toolCaller(leadServer);
    await callLead('update_plan', {
      ...plan,
      tasks: [...plan.tasks, { ...plan.tasks[0], id: 'T5' }].map((task) => ({
        ...task,
        depends_on: task.id === 'T4' ? ['T1'] : task.id === 'T5' ? ['T2'] : [],
      })),
    });
    await callLead('start_agent', start);
    const firstServer = served.get('worker')?.server;
    assert.ok(firstServer);
    for (const task of ['T2', 'T3']) await callLead('start_agent', { ...start, task });
    for (const task of ['T4', 'T5'])
      assert.match(await callLead('start_agent', { ...start, task }), /"state":"queued"/);
    assert.equal(h.runtime.createCalls.length, 4);
    const queued = projects.leadRecord(id).tasks.find(({ id }) => id === 'T4')?.workers[0];
    assert.equal(queued?.ports, undefined);
    const brief = await projects.readFile(id, 'tasks/T4/workers/W4/BRIEF.md');
    await projects.writeFile(
      id,
      'tasks/T4/workers/W4/BRIEF.md',
      brief.content.replace('context: none', 'context: none\nports: 65520-65529'),
      brief.version,
    );

    const waitForWorker = (taskId: string) =>
      new Promise<void>((resolve) => {
        const unsubscribe = projects.onChange((projectId) => {
          if (projectId !== id) return;
          const task = projects.find(id)?.tasks.find(({ id }) => id === taskId)?.workers[0];
          if (task?.state === 'working' && !task.pendingStart) {
            unsubscribe();
            resolve();
          }
        });
      });
    const contender = new PortRanges(join(h.home, 'port-leases'));
    const firstRange = { start: 4100, end: 4109 };
    const thirdRange = { start: 4120, end: 4129 };
    const fourth = waitForWorker('T4');
    const stop = workers[0].deferNextClose();
    await toolCaller(firstServer)('report', { status: 'done', message: 'T1 done' });
    await stop.entered;
    try {
      const prompts = workers[0].prompts.length;
      assert.equal(await contender.reserve('first', firstRange), false);
      assert.equal(h.runtime.createCalls.length, 4);
      await h.handle({ type: 'session.send', appSessionId: 'T1', text: 'One more thing' });
      assert.match(errorEvents(h.events).at(-1)?.message ?? '', /W1 has finished/);
      assert.equal(workers[0].prompts.length, prompts);
    } finally {
      stop.resolve();
    }
    await h.manager['lifecycle'].waitForPendingClose('T1');
    await callLead('resolve_task', { task: 'T1', summary: 'Verified' });
    await fourth;
    assert.match(workers[3].prompts[0] ?? '', /^ports: 4100-4109$/m);
    assert.equal(h.runtime.createCalls.at(-1)?.extraEnv?.DROIDEX_PORT_RANGE, '4100-4109');
    assert.equal(h.manager.isSessionLive('T1'), false);

    const fifth = waitForWorker('T5');
    const secondServer = await runtime.serve({ id: 'T2', isCurrent: () => true });
    assert.ok(secondServer);
    // A worker whose processes survive its close keeps its range but must not hold the queue.
    const processes = h.manager['agentProcesses'];
    const killSession = processes.killSession.bind(processes);
    const survives = t.mock.method(processes, 'killSession', (appSessionId: string) =>
      appSessionId === 'T2'
        ? Promise.reject(new Error('Processes survived'))
        : killSession(appSessionId),
    );
    await toolCaller(secondServer.server)('report', { status: 'stopped' });
    await t.waitFor(() => assert.equal(problems.length, 1));
    await callLead('resolve_task', { task: 'T2', summary: 'Verified' });
    await fifth;
    survives.mock.restore();
    assert.equal(h.runtime.createCalls.at(-1)?.extraEnv?.DROIDEX_PORT_RANGE, '4130-4139');
    assert.equal(h.manager.isSessionLive('T2'), true);
    await projects.delete(id);
    assert.equal(await contender.reserve('third', thirdRange), false);
    workers[2].nextCloseError = new Error('Provider close failed');
    await assert.rejects(
      h.handle({ type: 'session.close', appSessionId: 'T3' }),
      /Provider close failed/,
    );
    assert.equal(h.manager.isSessionLive('T3'), false);
    assert.equal(await contender.reserve('third', thirdRange), true);
    assert.deepEqual(problems, ['Could not close W2: Error: Processes survived']);
  },
);

test('a queued task without launch settings does not reserve a slot or prevent a fresh start', async (t) => {
  const { h, projects, id, task, call, worker, finishDependency } = await queuedWorker(t, true);
  await finishDependency();
  await t.waitFor(() => assert.equal(task('T5')?.state, 'working'), { timeout: 1500 });
  await worker.waitForPrompts(1);
  assert.equal(task('T4')?.state, 'queued');

  const restarted = new FakeFactorySession('restarted', {}, h.calls);
  h.runtime.createQueue.push(restarted);
  await projects.releaseWorker(id, 'W2', 'done');
  assert.match(await call('start_agent', { ...start, task: 'T4' }), /"state":"working"/);
  await restarted.waitForPrompts(1);
});

test('a queued worker whose allowance ran out while it waited joins the stopped starts', async (t) => {
  let usedPercent = 50;
  const limits = testLimits(() => ({ meters: [{ id: 'five', window: 'five_hour', usedPercent }] }));
  const { h, runtime, projects, id, problems, task, call, finishDependency } = await queuedWorker(
    t,
    false,
    limits,
  );
  const opened = h.runtime.createCalls.length;
  usedPercent = 100;
  await finishDependency();
  await t.waitFor(() => assert.equal(runtime['promoting'].has(id), false), { timeout: 1500 });
  assert.deepEqual(problems, []);
  assert.equal(h.runtime.createCalls.length, opened);
  assert.equal(task('T5')?.state, 'stopped');
  assert.deepEqual(projects.leadRecord(id).dispatch?.stops[0].tasks, ['T5']);
  assert.equal(projects.find(id)?.tasks.find((entry) => entry.id === 'T5')?.state, 'planned');
  await call('resolve_task', { task: 'T5', summary: 'Verified' }, /No worker has worked/);
});

test('a ready worker starts past an exhausted harness without retrying it', async (t) => {
  let usedPercent = 50;
  const limits = testLimits(() => ({ meters: [{ id: 'five', window: 'five_hour', usedPercent }] }));
  const { h, runtime, id, problems, task, call, finishDependency } = await queuedWorker(
    t,
    false,
    limits,
  );
  const chats = h.manager.chatLaunches;
  const catalog = await chats.catalog();
  t.mock.method(chats, 'catalog', async () => [
    { provider: 'devin', readiness: 'ready', defaultModelId: 'auto', models: [] },
    ...catalog,
  ]);
  assert.match(
    await call('start_agent', { ...start, task: 'T6', harness: 'devin' }),
    /"queue_position":2/,
  );
  mockWorkerChats(t, chats);
  usedPercent = 100;
  await finishDependency();
  await t.waitFor(() => assert.equal(runtime['promoting'].has(id), false), { timeout: 1500 });
  assert.equal(task('T6')?.state, 'working');
  assert.equal(task('T6')?.appSessionId, 'worker-devin');
  assert.equal(task('T5')?.state, 'stopped');
  assert.deepEqual(problems, []);
});

test('a failed queued start exposes its reason and can be continued as the same worker', async (t) => {
  const { h, runtime, projects, id, problems, task, lead, worker, finishDependency } =
    await queuedWorker(t, false);
  const unavailable = t.mock.method(h.manager.chatLaunches, 'open', () =>
    Promise.reject(new Error('Harness unavailable')),
  );
  await finishDependency();
  await t.waitFor(() => assert.equal(runtime['promoting'].has(id), false), { timeout: 1500 });
  assert.match(problems[0], /Harness unavailable/);
  assert.equal(task('T5')?.state, 'paused');
  await lead.waitForPrompts(2);
  assert.match(lead.prompts[1], /T5.*could not start: Harness unavailable/);
  const paused = projects.read(id).tasks.find((entry) => entry.id === 'T5')?.workers[0];
  assert.ok(paused);
  assert.match(paused.pauseReason ?? '', /Harness unavailable/);
  assert.equal(paused.canContinue, true);

  unavailable.mock.restore();
  const replies: unknown[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects, runtime }),
    (reply) => replies.push(reply),
  );
  await handle({
    type: 'project.worker.continue',
    projectId: id,
    workerId: paused.id,
    requestId: 'continue-worker',
  });
  assert.deepEqual(replies, [{ type: 'project.result', requestId: 'continue-worker', ok: true }]);
  await worker.waitForPrompts(1);
  await t.waitFor(() => assert.equal(runtime['promoting'].has(id), false));
  assert.equal(task('T5')?.id, paused.id);
  assert.equal(task('T5')?.state, 'working');
  assert.equal(task('T5')?.pauseReason, undefined);
});

test('a queued worker skips a port block another owner takes before promotion', async (t) => {
  const { h, task, worker, finishDependency } = await queuedWorker(t, false);
  assert.equal(task('T5')?.ports, undefined);
  assert.equal(task('T5')?.worktree, undefined);
  const contender = new PortRanges(join(h.home, 'port-leases'));
  t.after(() => contender.release('other'));
  assert.equal(await contender.reserve('other', { start: 4100, end: 4109 }), true);

  await finishDependency();
  await t.waitFor(() => assert.equal(task('T5')?.state, 'working'), { timeout: 1500 });
  await worker.waitForPrompts(1);
  assert.equal(task('T5')?.ports, '4110-4119');
  assert.equal(h.runtime.createCalls.at(-1)?.extraEnv?.DROIDEX_PORT_RANGE, task('T5')?.ports);
});

test('native worker interactions wake the lead once and retire unanswered deliveries when the request ends', async (t) => {
  const { h, runtime, projects, id } = await projectRuntime([
    {
      id: 'T1',
      title: 'Update the examples',
      state: 'working',
      workers: [
        {
          id: 'W1',
          label: 'builder',
          harness: 'droid',
          state: 'working',
          appSessionId: 'worker',
          assignmentId: 'attempt',
        },
      ],
    },
  ]);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  writeProviderConversation(h.home, 'worker', 'Worker');
  await h.manager.whenSessionsKnown();
  const question = {
    index: 0,
    question: 'Which example should I keep?',
    options: [{ label: 'First' }],
  };
  const flush = () => projects.readFile(id, 'TEAM.md');
  const inbox = () => projects.leadRecord(id).inbox;
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.loadQueue.set(worker.sessionId, [worker]);
  await h.handle({ type: 'session.resume', appSessionId: 'worker' });
  assert.ok(h.manager.isSessionLive('worker'));
  const summary = h.manager.sessionSummary('worker');
  assert.ok(summary && summary.projectTools === 'worker-5');
  await h.handle({ type: 'session.send', appSessionId: 'worker', text: 'Continue' });
  assert.match(errorEvents(h.events).at(-1)?.message ?? '', /no reserved port range/);
  assert.deepEqual(worker.prompts, []);
  const interactions = h.manager['interactions'].interactionsFor({ id: 'worker' });
  const update = (streaming: boolean) =>
    runtime.observe({
      type: 'session.updated',
      session: { ...summary, phase: 'running', streaming },
    });
  update(true);
  const multi = interactions.requestQuestion([
    question,
    { ...question, index: 1, question: 'Which color?' },
  ]);
  update(false);
  await flush();
  assert.match(inbox()[0].text, /1\. Which example.*\(First\)\n2\. Which color/);
  interactions.cancelPending();
  await multi;
  const pending = interactions.requestQuestion([question]);
  const requested = h.events.findLast((event) => event.type === 'question.requested');
  assert.ok(requested?.type === 'question.requested');
  runtime.observe(requested);
  await flush();
  const { requestId } = requested.question;
  assert.deepEqual(
    inbox().map(({ nativeRequest }) => nativeRequest?.requestId),
    [requestId],
  );
  assert.match(inbox()[0].text, /T1 \(W1\) is asking a question .*Which example/);
  assert.equal(projects.find(id)?.tasks[0]?.workers[0].pendingQuestion, undefined);
  await h.handle({
    type: 'question.respond',
    appSessionId: 'worker',
    requestId,
    cancelled: false,
    answers: [{ index: 0, question: question.question, selected: ['First'] }],
  });
  assert.equal((await pending).cancelled, false);
  await flush();
  assert.deepEqual(inbox(), []);
  assert.equal(
    runtime['leadToolPort'](id, { id: 'lead', isCurrent: () => true }).answeredRequest(
      'worker',
      requestId,
    )?.by,
    'user',
  );

  const unclaimed = interactions.requestQuestion([question]);
  interactions.cancelPending();
  assert.equal((await unclaimed).cancelled, true);
  await flush();
  assert.deepEqual(inbox(), []);
  const claimed = interactions.requestQuestion([question]);
  const [wake] = await projects.claimLeadWake(id);
  assert.ok(wake);
  assert.match(wake.id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const claimedRequest = wake.nativeRequest?.requestId;
  assert.ok(claimedRequest);
  await h.handle({
    type: 'question.respond',
    appSessionId: 'worker',
    requestId: claimedRequest,
    cancelled: false,
    answers: [{ index: 0, question: question.question, selected: ['First'] }],
  });
  assert.equal((await claimed).cancelled, false);
  await flush();
  assert.deepEqual(inbox(), []);
  await projects.settleLeadWake(id, [wake.id], false);
  assert.deepEqual(await projects.claimLeadWake(id), []);

  // A provider that closes without individual cancellation events still
  // invalidates every request tied to that worker chat.
  void interactions.requestQuestion([question]);
  void interactions.requestQuestion([{ ...question, question: 'Which color?' }]);
  await flush();
  assert.equal(inbox().length, 2);
  await h.handle({ type: 'session.close', appSessionId: 'worker' });
  await flush();
  assert.deepEqual(inbox(), []);
});

for (const putAway of ['archive', 'delete'] as const)
  test(`a Project's running worker and its approval request end on ${putAway}`, async (t) => {
    const { h, runtime, projects, id, worker, appSessionId, server } = await runningWorker(t);
    const stream = worker.deferNextStream();
    const sending = h.handle({ type: 'session.send', appSessionId, text: 'Check the tests' });
    await worker.waitForPrompts(2);
    await toolCaller(server)('request_gate', {
      kind: 'deploy',
      what: 'release v2',
      why: 'Ready',
      command: 'vercel --prod',
    });
    assert.equal(projects.find(id)?.waiting.length, 1);
    const interrupted = new Promise<void>((resolve) => {
      t.mock.method(worker, 'interrupt', () => {
        resolve();
        stream.resolve();
        return Promise.resolve();
      });
    });
    await (putAway === 'archive' ? runtime.archive(id, true) : runtime.delete(id));
    await interrupted;
    await sending;
    await h.waitForIdle();
    assert.equal(h.manager.chatLaunches.get(appSessionId)?.streaming, false);
    const left = putAway === 'archive' ? [] : undefined;
    await t.waitFor(() => assert.deepEqual(projects.find(id)?.waiting, left));
  });
