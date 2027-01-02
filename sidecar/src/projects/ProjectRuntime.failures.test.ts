import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { droidexUserDataDir } from '../droidexPaths.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from '../liveRuntimeJournal.js';
import { deferred } from '../testing/deferred.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { goal, plan, toolCaller } from '../testing/leadToolFixture.js';
import {
  initWorktreeRepo,
  projectRuntime,
  queuedWorker,
  runningWorker,
} from '../testing/projectRuntimeFixture.js';
import { chatCommand } from '../testing/sessionManagerTestContext.js';

test(
  'a capacity notification during a refused promotion is not lost',
  { timeout: 15_000 },
  async (t) => {
    const { h, runtime, task, worker, finishDependency } = await queuedWorker(t, false);
    const chats = h.manager.chatLaunches;
    const entered = deferred();
    const refusal = deferred<null>();
    const open = chats.open.bind(chats);
    let attempts = 0;
    t.mock.method(chats, 'open', (...args: Parameters<typeof chats.open>) => {
      attempts++;
      if (attempts === 1) return Promise.resolve(null);
      if (attempts === 2) {
        entered.resolve();
        return refusal.promise;
      }
      return open(...args);
    });
    await finishDependency();
    await entered.promise;
    assert.equal(attempts, 2);
    runtime.capacityChanged();
    refusal.resolve(null);
    await worker.waitForPrompts(1);
    assert.equal(task('T5')?.state, 'working');
    assert.equal(attempts, 3);
    assert.equal(worker.prompts.length, 1);
  },
);

test('a failing queued worker launch does not spin on its own capacity notification', async (t) => {
  const { h, runtime, projects, id, problems, finishDependency } = await queuedWorker(t, false);
  const chats = h.manager.chatLaunches;
  let attempts = 0;
  t.mock.method(chats, 'open', () => {
    attempts += 1;
    runtime.capacityChanged();
    return Promise.reject(new Error('Harness unavailable'));
  });
  await finishDependency();
  await t.waitFor(() => assert.equal(problems.length, 1), { timeout: 1500 });
  await t.waitFor(() => assert.equal(runtime['promoting'].has(id), false), { timeout: 1500 });
  await projects.readFile(id, 'TEAM.md');
  assert.equal(attempts, 1);
  assert.match(problems[0] ?? '', /Harness unavailable/);
});

async function reportingWorker(t: TestContext) {
  const { h, runtime, projects, id, served, problems } = await projectRuntime();
  const worker = new FakeFactorySession('worker', {}, h.calls);
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  const background = t.mock.method(h.manager.chatLaunches, 'hasBackgroundWork', () =>
    Promise.resolve(true),
  );
  await initWorktreeRepo(h.home);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), worker);
  // Leave automatic delivery off so we can inspect wakes before coalescing.
  await runtime.deliver(id, goal, () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const callLead = toolCaller(lead);
  await callLead('update_plan', { ...plan, tasks: plan.tasks.slice(0, 2) });
  const { app_session_id: appSessionId }: { app_session_id: string } = JSON.parse(
    await callLead('start_agent', {
      task: 'T2',
      kind: 'implement',
      harness: 'droid',
      task_text: 'Test the entry.',
      may_touch: ['test/**'],
    }),
  );
  await worker.waitForPrompts(1);
  await t.waitFor(() => assert.equal(background.mock.callCount(), 1));
  background.mock.restore();
  const server = served.get('worker')?.server;
  const summary = h.manager.sessionSummary(appSessionId);
  assert.ok(server && summary);
  const call = toolCaller(server);
  const update = (streaming: boolean) =>
    runtime.observe({
      type: 'session.updated',
      session: { ...summary, phase: 'running', streaming },
    });
  const inbox = async () => {
    await projects.readFile(id, 'TEAM.md');
    assert.deepEqual(problems, []);
    return projects.leadRecord(id).inbox.map(({ text }) => text);
  };
  return { runtime, projects, id, h, callLead, call, worker, appSessionId, update, inbox };
}

test('late streaming updates during Stop cannot wake the lead again after a blocked report', async (t) => {
  const { h, callLead, call, appSessionId, update, inbox } = await reportingWorker(t);
  const chats = h.manager.chatLaunches;
  const get = chats.get.bind(chats);
  t.mock.method(chats, 'get', (id: string) => {
    const summary = get(id);
    return summary && id === appSessionId ? { ...summary, streaming: true } : summary;
  });
  update(true);
  await call('report', { status: 'blocked', message: 'Waiting for CI.' });
  const reported = await inbox();
  assert.match(reported.at(-1) ?? '', /reported blocked/);
  t.mock.method(h.manager, 'interruptProjectTurn', async () => {
    update(true);
    update(false);
    await inbox();
  });
  await callLead('interrupt_agent', { task: 'T2', mode: 'turn', reason: 'Wait' });
  assert.deepEqual(await inbox(), reported);
});

test('a follow-up cannot start while provider close is pending', async (t) => {
  const { h, worker, appSessionId, update, inbox } = await reportingWorker(t);
  const initial = await inbox();
  const gate = worker.deferNextClose();
  update(true);
  update(false);
  const closing = h.handle({ type: 'session.close', appSessionId });
  try {
    await gate.entered;
    update(true);
    update(false);
    assert.deepEqual(await inbox(), initial);
  } finally {
    gate.resolve();
    await closing;
  }
  assert.deepEqual(await inbox(), initial);
  assert.equal(worker.prompts.length, 1);
});

test('a report in flight or a question suppresses automatic follow-up', async (t) => {
  const { call, update, inbox, projects, worker } = await reportingWorker(t);
  update(true);
  const report = projects.report.bind(projects);
  const race = t.mock.method(projects, 'report', (...args: Parameters<typeof report>) => {
    update(false);
    return report(...args);
  });
  await call('report', { status: 'blocked', message: 'Waiting for CI.' });
  race.mock.restore();
  const reported = await inbox();
  assert.deepEqual(reported, [
    'T2 (W1, builder, Droid) reported blocked: T2 blocked\nWaiting for CI.',
  ]);
  update(true);
  await call('ask', { kind: 'choice', question: 'Which target?', options: ['A', 'B'] });
  update(false);
  const questions = await inbox();
  assert.equal(questions.length, 2);
  assert.match(questions[1], /Which target\?/);
  assert.equal(worker.prompts.length, 1);
});

test('a replaced assignment is left alone while its background work is checked', async (t) => {
  const { h, id, projects, update, worker, inbox } = await reportingWorker(t);
  const background = deferred<boolean>();
  const sample = t.mock.method(
    h.manager.chatLaunches,
    'hasBackgroundWork',
    () => background.promise,
  );
  update(true);
  update(false);
  assert.equal(sample.mock.callCount(), 1);
  const member = projects.leadRecord(id).tasks[1].workers[0];
  await projects.releaseWorker(id, member.id, 'paused', member);
  background.resolve(false);
  await h.waitForIdle();
  assert.deepEqual(await inbox(), []);
  assert.equal(projects.read(id).tasks[1].workers[0].missingReport, undefined);
  assert.equal(worker.prompts.length, 1);
});

test('an unavailable member leaves a reason for the lead without completing the task', async (t) => {
  const { h, projects, id, worker, update, inbox } = await reportingWorker(t);
  t.mock.method(h.manager.chatLaunches, 'deliver', () =>
    Promise.resolve({ status: 'unavailable', error: 'The original chat disconnected.' } as const),
  );
  update(true);
  update(false);
  const member = () => projects.read(id).tasks[1].workers[0];
  await t.waitFor(() => assert.match(member().missingReport ?? '', /original chat disconnected/));
  assert.equal(member().state, 'working');
  assert.equal(worker.prompts.length, 1);
  assert.equal((await inbox()).length, 1);
});

test(
  'a silent turn asks the same member once and accepts their normal report',
  { timeout: 10_000 },
  async (t) => {
    const { call, h, inbox, worker, update, projects, id } = await reportingWorker(t);
    const followUp = worker.deferNextStream();
    t.after(() => followUp.resolve());
    update(true);
    update(false);
    await worker.waitForPrompts(2);
    assert.match(worker.prompts[1], /ended without a report/);
    assert.deepEqual(await inbox(), []);
    await call('report', { status: 'done', message: 'Verified the result.' });
    followUp.resolve();
    await h.waitForIdle();
    assert.equal(worker.prompts.length, 2);
    assert.deepEqual(await inbox(), [
      'T2 (W1, builder, Droid) reported done: T2 done\nVerified the result.',
    ]);
    assert.equal(projects.find(id)?.reportFollowUps?.W1, undefined);
  },
);

test(
  'a silent follow-up keeps the task open and records its existing handoff and checkout',
  { timeout: 10_000 },
  async (t) => {
    const { call, update, inbox, worker, projects, id } = await reportingWorker(t);
    await call('report', { status: 'working', summary: 'Saved progress.' });
    const handoff = await projects.readHandoff(id, 'T2', 'W1');
    assert.ok(handoff);
    update(true);
    update(false);
    await worker.waitForPrompts(2);
    const task = () => projects.read(id).tasks[1];
    await t.waitFor(() =>
      assert.match(task().workers[0].missingReport ?? '', /ended the follow-up/),
    );
    assert.equal(task().workers[0].state, 'working');
    assert.ok(task().workers[0].missingReport?.includes(handoff.version));
    assert.match(task().workers[0].missingReport ?? '', /starting commit [a-f0-9]{40}/);
    const notices = await inbox();
    assert.equal(notices.length, 1);
    assert.ok(notices[0].includes(task().workers[0].missingReport ?? 'missing note'));
    update(false);
    assert.deepEqual(await inbox(), notices);
    assert.equal(worker.prompts.length, 2);
  },
);

test('a normal quit keeps a worker’s unfinished turn for the next run, and no ordinary chat’s', async (t) => {
  const { h, worker, appSessionId } = await runningWorker(t);
  const journal = new LiveRuntimeJournal(liveRuntimeJournalPath(droidexUserDataDir()));
  await h.create(chatCommand('ordinary', { cwd: h.home, goal: 'Say hello' }));
  await h.waitForIdle();
  const ordinary = h.manager.appSessionIds().find((id) => /provider/.test(id));
  assert.ok(ordinary);
  const ordinaryTurn = h.provider.deferNextStream(ordinary);
  const workerTurn = worker.deferNextStream();
  t.after(() => {
    ordinaryTurn.resolve();
    workerTurn.resolve();
  });
  for (const id of [appSessionId, ordinary])
    void h.handle({ type: 'session.send', appSessionId: id, text: 'Keep working' });
  await worker.waitForPrompts(2);
  await h.provider.waitForPrompts(ordinary, 2);
  await h.shutdown();
  assert.deepEqual(
    journal.read().sessions.map((session) => [session.appSessionId, session.streaming]),
    [[appSessionId, true]],
  );
});

test('after a restart the lead hears of a working worker with no turn, unless its limit reset continues it', async (t) => {
  const worker = (id: string, appSessionId: string) => ({
    id,
    label: 'builder',
    harness: 'droid' as const,
    state: 'working' as const,
    appSessionId,
  });
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime([
    { id: 'T1', title: 'Add the entry', state: 'working', workers: [worker('W1', 'cut-off')] },
    { id: 'T2', title: 'Test the entry', state: 'working', workers: [worker('W2', 'limited')] },
    {
      id: 'T3',
      title: 'Verify the handoff',
      state: 'working',
      workers: [{ ...worker('W3', 'follow-up'), assignmentId: 'follow-up-run' }],
    },
    {
      id: 'T4',
      title: 'Keep the saved progress',
      state: 'working',
      workers: [{ ...worker('W4', 'reported'), assignmentId: 'reported-run' }],
    },
  ]);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await projects.setWake(id, {
    kind: 'time',
    at: Date.now() + 3_600_000,
    note: 'The limit resets.',
    resumes: 'limited',
  });
  await projects.updateReportFollowUp(
    id,
    'W3',
    { state: 'requested', assignmentId: 'follow-up-run' },
    () => true,
  );
  await projects.updateReportFollowUp(
    id,
    'W4',
    { state: 'reported', assignmentId: 'reported-run' },
    () => true,
  );
  historyLoaded.resolve();
  await runtime.start();
  await runtime.reportStoppedWorkers();
  await runtime.reportStoppedWorkers();
  assert.deepEqual(
    projects.leadRecord(id).inbox.map(({ text }) => text.split('\n')[0]),
    ['Add the entry', 'Verify the handoff'],
  );
  assert.match(projects.read(id).tasks[0].workers[0].missingReport ?? '', /DROIDEX restarted/);
  assert.equal(projects.read(id).tasks[1].workers[0].missingReport, undefined);
  assert.match(projects.read(id).tasks[2].workers[0].missingReport ?? '', /DROIDEX restarted/);
  assert.equal(projects.read(id).tasks[3].workers[0].missingReport, undefined);
});
