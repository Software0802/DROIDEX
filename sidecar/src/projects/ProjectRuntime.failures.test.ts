import assert from 'node:assert/strict';
import { readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ServerEvent } from '@droidex/protocol';
import { DroidErrorType } from '@factory/droid-sdk';

import { droidexUserDataDir } from '../droidexPaths.js';
import { git } from '../gitWorktrees.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from '../liveRuntimeJournal.js';
import { deferred } from '../testing/deferred.js';
import {
  assistantTextDelta,
  FakeFactorySession,
  fakeProviderSession,
} from '../testing/fakeFactoryRuntime.js';
import { testLimits, toolCaller } from '../testing/leadToolFixture.js';
import {
  initWorktreeRepo,
  projectRuntime,
  queuedWorker,
  runningWorker,
} from '../testing/projectRuntimeFixture.js';
import { chatCommand } from '../testing/sessionManagerTestContext.js';
import { createProjectCommandHandler } from './bridge.js';

const goal = 'Add a CHANGELOG entry and a test for it';
const task = {
  owner: 'builder',
  order: 1,
  assumptions: [],
};
const plan = {
  reason: 'The entry and its test touch different files.',
  tasks: [
    {
      ...task,
      id: 'T1',
      title: 'Add the CHANGELOG entry',
      depends_on: [],
      done_when: 'CHANGELOG.md has the entry',
    },
    {
      ...task,
      id: 'T2',
      title: 'Add a test for the entry',
      depends_on: [],
      done_when: 'npm test passes',
    },
  ],
};

/** A Project whose lead planned T1 on Codex and T2 on Droid, with both workers running. */
async function twoHarnessProject(
  t: TestContext,
  { named = true, knownDroid = true, strongest = false } = {},
) {
  const resetsAt = Date.now() + 3 * 60 * 60_000;
  let codexUsed = 40;
  const fixture = await projectRuntime(
    [],
    testLimits((harness) =>
      harness === 'codex' || (harness === 'droid' && knownDroid)
        ? {
            meters: [
              {
                id: 'five',
                window: 'five_hour',
                usedPercent: harness === 'codex' ? codexUsed : 30,
                resetsAt,
              },
            ],
          }
        : undefined,
    ),
  );
  const { h, runtime, projects, id, historyLoaded, served } = fixture;
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  await git(h.home, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
  const codex: FakeFactorySession[] = [];
  t.mock.method(h.manager['providers'].codex, 'create', async () => {
    const next = codex.shift();
    assert.ok(next, 'No Codex session was queued.');
    return fakeProviderSession(next.sessionId, next);
  });
  t.mock.method(h.manager.chatLaunches, 'catalog', async () => [
    { provider: 'droid', readiness: 'ready', defaultModelId: 'model-default', models: [] },
    { provider: 'codex', readiness: 'ready', defaultModelId: 'test-model', models: [] },
  ]);
  const lead = new FakeFactorySession('lead', {}, h.calls);
  h.runtime.createQueue.push(lead);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, goal, () => true);
  const leadServer = served.get('lead')?.server;
  assert.ok(leadServer);
  const call = toolCaller(leadServer);
  await call('update_plan', plan);
  await projects.dispatch.save({
    review: false,
    levels: {
      premium: strongest ? ['codex/test-model'] : [],
      high: ['droid/model-default'],
      medium: strongest ? [] : ['codex/test-model'],
      low: [],
    },
  });
  const first = new FakeFactorySession('worker-codex', {}, h.calls);
  const second = new FakeFactorySession('worker-droid', {}, h.calls);
  codex.push(first);
  h.runtime.createQueue.push(second);
  await call('start_agent', {
    task: 'T1',
    kind: 'implement',
    level: strongest ? 'high' : 'medium',
    ...(named && { harness: 'codex' }),
    task_text: 'Add the entry under Unreleased.',
    may_touch: ['CHANGELOG.md'],
    effort: 'xhigh',
  });
  await projects.readFile(id, 'TEAM.md');
  await call('start_agent', {
    task: 'T2',
    kind: 'implement',
    harness: 'droid',
    task_text: 'Test that the entry is there.',
    may_touch: ['test/**'],
  });
  for (const member of [first, second])
    await t.waitFor(
      () => assert.ok(member.prompts.length, `${member.sessionId} did not get its brief`),
      { timeout: 6000 },
    );
  await h.waitForIdle();
  // Neither member reports when asked. Their notices can coalesce.
  for (const member of [first, second])
    await t.waitFor(
      () => assert.ok(member.prompts.length >= 2, `${member.sessionId} did not get its follow-up`),
      { timeout: 6000 },
    );
  for (const title of ['Add the CHANGELOG entry', 'Add a test for the entry']) {
    const notice = `${title}\nReport still needed.`;
    await t.waitFor(
      () =>
        assert.ok(
          lead.prompts.some((prompt) => prompt.includes(notice)),
          notice,
        ),
      { timeout: 6000 },
    );
  }
  await h.manager.registry.getLive(lead.sessionId)?.turn.turnPromise;
  const record = () => projects.leadRecord(id);
  const worker = (taskId: string) => {
    const found = record()
      .tasks.find((t) => t.id === taskId)
      ?.workers.at(-1);
    assert.ok(found);
    return found;
  };
  const workerTools = async (appSessionId: string | undefined) => {
    assert.ok(appSessionId);
    const entry = await runtime.serve({ id: appSessionId, isCurrent: () => true });
    assert.ok(entry);
    return toolCaller(entry.server);
  };
  const events: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects, runtime }),
    (event) => events.push(event),
  );
  // Resolves once the runtime has written a failure item for the user to tap.
  const offered = deferred<string>();
  const offerFailure = projects.offerFailure.bind(projects);
  t.mock.method(
    projects,
    'offerFailure',
    async (...args: Parameters<typeof projects.offerFailure>) => {
      const waitingId = await offerFailure(...args);
      offered.resolve(waitingId);
      return waitingId;
    },
  );
  const tap = async (waitingId: string, answer: string) => {
    const requestId = `tap-${String(events.length)}`;
    await handle({ type: 'project.answer', requestId, projectId: id, waitingId, answer });
    const reply = events.at(-1);
    assert.ok(reply?.type === 'project.result' && reply.requestId === requestId);
    return reply.ok ? 'ok' : reply.error;
  };
  return {
    ...fixture,
    call,
    codex,
    lead,
    first,
    record,
    worker,
    workerTools,
    tap,
    failureItem: () => offered.promise,
    spendCodex: () => {
      codexUsed = 100;
    },
  };
}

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

test('after two crashes at the strongest level the lead decides how to continue', async (t) => {
  const p = await twoHarnessProject(t, { strongest: true });
  const { h, call, first, worker, workerTools, record } = p;
  await (
    await workerTools(worker('T1').appSessionId)
  )('report', {
    status: 'working',
    summary: 'Drafted the release notes.',
  });
  const retry = new FakeFactorySession('worker-strongest-retry', {}, h.calls);
  p.codex.push(retry);
  first.nextStreamError = new Error('Codex exited with code 1');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Continue.' });
  await t.waitFor(() => assert.ok(retry.prompts.length), { timeout: 6000 });
  await t.waitFor(() => assert.equal(worker('T1').pendingStart, undefined));
  assert.equal(record().dispatch?.routes[worker('T1').id]?.servedLevel, 'premium');
  const opened = h.runtime.createCalls.length;
  retry.nextStreamError = new Error('Codex exited with code 1');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Continue the draft.' });
  await t.waitFor(
    () =>
      assert.ok(
        record().waiting.some(
          (item) => item.kind === 'failure' && item.workerId === worker('T1').id,
        ),
      ),
    { timeout: 6000 },
  );
  const card = record().waiting.find((item) => item.kind === 'failure');
  assert.deepEqual(card?.options, ['Keep it paused']);
  assert.equal(worker('T1').state, 'paused');
  assert.equal(h.runtime.createCalls.length, opened);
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
  await callLead('update_plan', plan);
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

test('a worker that crashes twice retries once, then a stronger model takes over after rescue', async (t) => {
  const p = await twoHarnessProject(t);
  const { h, call, lead, first, record, worker, workerTools } = p;
  const t1 = worker('T1');
  assert.ok(t1.worktree && t1.appSessionId);
  await (
    await workerTools(t1.appSessionId)
  )('report', {
    status: 'working',
    summary: 'Drafting the Unreleased entry.',
  });
  // The first crash restarts T1 once on Codex, in the same worktree.
  const retry = new FakeFactorySession('worker-retry', {}, h.calls);
  p.codex.push(retry);
  // An error the harness retried past comes first; the crash, not it, decides what happens.
  first.queueStreamEvents([
    {
      type: 'error',
      message: '401 Unauthorized: refreshing the token and retrying',
      errorType: DroidErrorType.CONNECTION_ERROR,
      timestamp: new Date().toISOString(),
    },
  ]);
  first.nextStreamError = new Error('Codex exited with code 1');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Mention the export button.' });
  await t.waitFor(() => assert.ok(retry.prompts.length, JSON.stringify(p.problems)), {
    timeout: 6000,
  });
  await t.waitFor(() => assert.equal(worker('T1').pendingStart, undefined), { timeout: 6000 });
  const retried = worker('T1');
  assert.equal(retried.id, 'W1');
  assert.equal(retried.harness, 'codex');
  assert.equal(retried.worktree, t1.worktree);
  assert.ok(retried.appSessionId && retried.appSessionId !== t1.appSessionId);
  assert.equal(h.manager.isSessionLive(t1.appSessionId), false);
  assert.equal(h.manager.sessionSummary(retried.appSessionId)?.reasoningEffort, 'xhigh');
  // The restarted worker changes its worktree after the handoff, then crashes again.
  const changelog = join(t1.worktree, 'CHANGELOG.md');
  await writeFile(changelog, '## Unreleased\n\n- Added the export button.\n');
  const later = new Date(Date.now() + 60_000);
  await utimes(changelog, later, later);
  const rescuer = new FakeFactorySession('rescue', {}, h.calls);
  h.runtime.createQueue.push(rescuer);
  const rescueTurn = rescuer.deferNextStream();
  retry.queueStreamEvents([
    assistantTextDelta('Drafted the export button entry in CHANGELOG.md; committing it next.'),
  ]);
  retry.nextStreamError = new Error('Codex exited with code 1');
  p.spendCodex();
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Continue the draft.' });
  await t.waitFor(() => assert.ok(rescuer.prompts.length, JSON.stringify(p.problems)), {
    timeout: 6000,
  });
  const rescue = record().tasks[0].rescue;
  assert.ok(rescue);
  assert.equal(rescue.workerAppSessionId, retried.appSessionId);
  assert.equal(record().tasks[0].state, 'paused');
  assert.equal(worker('T1').state, 'paused');
  assert.equal(h.manager.isSessionLive(retried.appSessionId), false);
  const rescueSession = h.manager.sessionSummary(rescue.appSessionId);
  assert.equal(rescueSession?.cwd, t1.worktree);
  assert.equal(rescueSession?.autonomy, 'off');
  assert.equal(rescueSession?.projectTools, 'rescue-1');
  assert.match(rescuer.prompts[0], /^You are the rescue agent for T1\./);
  const rescueServer = p.served.get('rescue')?.server;
  assert.ok(rescueServer);
  const rescueTools = toolCaller(rescueServer);
  const page = JSON.parse(await rescueTools('read_transcript', { offset: 0 }));
  assert.match(page.entries_text, /You are continuing T1\/W1\./);
  assert.match(page.entries_text, /committing it next/);
  const moved = new FakeFactorySession('worker-moved', {}, h.calls);
  h.runtime.createQueue.push(moved);
  const reported = JSON.parse(
    await rescueTools('report', {
      status: 'stopped',
      changed: 'CHANGELOG.md has the export button entry, not yet committed.',
      left: 'Commit the entry.',
      message: 'T1 stopped\nCodex crashed twice. The entry is drafted, not committed.',
    }),
  );
  assert.equal(reported.rescued, true);
  rescueTurn.resolve();
  await t.waitFor(() => assert.ok(moved.prompts.length, JSON.stringify(p.problems)), {
    timeout: 6000,
  });
  await t.waitFor(() => assert.equal(worker('T1').pendingStart, undefined));
  assert.equal(record().tasks[0].rescue, undefined);
  const handoff = await p.projects.readHandoff(p.id, 'T1', 'W1');
  assert.match(handoff?.content ?? '', /by the rescue agent \(Droid\), from the transcript/);
  assert.ok(
    moved.prompts[0].startsWith(
      'You are continuing T1 from another agent. Read HANDOFF.md, then run git status and the done-when check before you change anything.',
    ),
  );
  assert.match(moved.prompts[0], /export button entry, not yet committed/);
  const resumed = worker('T1');
  assert.equal(resumed.id, 'W1');
  assert.equal(resumed.harness, 'droid');
  assert.equal(resumed.worktree, t1.worktree);
  assert.equal(resumed.branch, t1.branch);
  assert.match(await readFile(changelog, 'utf8'), /Added the export button/);
  assert.equal(record().dispatch?.routes[resumed.id]?.level, 'high');
  assert.equal(record().dispatch?.routes[resumed.id]?.redo?.count, 1);
  assert.equal(resumed.state, 'working');
  assert.equal(h.manager.sessionSummary(resumed.appSessionId ?? '')?.cwd, t1.worktree);
  assert.deepEqual(record().waiting, []);
  await (
    await workerTools(resumed.appSessionId)
  )('report', {
    status: 'done',
    message: 'T1 done',
  });
  await (
    await workerTools(worker('T2').appSessionId)
  )('report', {
    status: 'done',
    message: 'T2 done',
  });
  await h.waitForIdle();
  // The lead hears the reports in its next turn.
  while (!lead.prompts.some((prompt) => prompt.includes('T2 done')))
    await lead.waitForPrompts(lead.prompts.length + 1);
  await h.waitForIdle();
  await call('resolve_task', { task: 'T1', summary: 'The entry is in CHANGELOG.md.' });
  await call('resolve_task', { task: 'T2', summary: 'The test passes.' });
  assert.deepEqual(
    record().tasks.map(({ id, state }) => [id, state]),
    [
      ['T1', 'done'],
      ['T2', 'done'],
    ],
  );
});

test('running out of allowance continues once in the same checkout even if the old session reports another failure', async (t) => {
  const p = await twoHarnessProject(t, { named: false });
  const { h, runtime, projects, id, call, first, worker, workerTools, record } = p;
  const before = worker('T1');
  const { appSessionId, worktree, branch } = before;
  assert.ok(appSessionId && worktree && branch);
  const old = h.manager.sessionSummary(appSessionId);
  assert.ok(old);
  const path = join(worktree, 'CHANGELOG.md');
  await writeFile(path, 'Uncommitted release notes');
  const previousCall = await workerTools(appSessionId);
  await previousCall('report', { status: 'working', summary: 'Drafted release notes.' });
  const beforeTakeover = await projects.readHandoff(id, 'T1', before.id);
  assert.ok(beforeTakeover);
  const chats = h.manager.chatLaunches;
  const open = chats.open.bind(chats);
  let unconfirmed: string | undefined;
  const confirm = deferred();
  t.mock.method(chats, 'open', async (...args: Parameters<typeof open>) => {
    const result = await open(...args);
    if (args[0].project?.role === 'worker' && result?.receipt.status === 'accepted') {
      unconfirmed = result.session.appSessionId;
      await confirm.promise;
    }
    return result;
  });
  const successor = new FakeFactorySession('worker-continued', {}, h.calls);
  const close = first.deferNextClose();
  h.runtime.createQueue.push(successor);
  const opened = h.runtime.createCalls.length;
  first.nextStreamError = new Error('429 Too Many Requests: usage limit reached');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Continue.' });
  try {
    await close.entered;
    assert.equal(successor.prompts.length, 0);
    assert.equal(h.runtime.createCalls.length, opened);
  } finally {
    close.resolve();
  }
  let firstReport: Promise<PromiseSettledResult<string>[]> | undefined;
  try {
    await t.waitFor(() => assert.ok(unconfirmed), { timeout: 6000 });
    assert.ok(worker('T1').pendingStart);
    const currentCall = await workerTools(unconfirmed);
    firstReport = Promise.allSettled([
      currentCall('report', { status: 'working', summary: 'Continued the release notes.' }),
    ]);
    await previousCall(
      'report',
      { status: 'working', summary: 'Late report from Codex.' },
      /no longer the worker/,
    );
    await previousCall(
      'ask',
      { kind: 'blocker', question: 'A late question from Codex?', options: [] },
      /no longer the worker/,
    );
    assert.equal(
      (await projects.readHandoff(id, 'T1', before.id))?.version,
      beforeTakeover.version,
    );
    runtime.observe({ type: 'error', appSessionId, message: 'Codex exited with code 1' });
    runtime.observe({
      type: 'session.updated',
      session: { ...old, phase: 'failed', streaming: false },
    });
  } finally {
    confirm.resolve();
  }
  const [report] = await firstReport;
  if (report.status === 'rejected') throw report.reason;
  assert.match(report.value, /"sent":false/);
  await successor.waitForPrompts(1);
  await t.waitFor(() => assert.equal(worker('T1').pendingStart, undefined));
  await h.waitForIdle();
  const current = worker('T1');
  assert.equal(current.id, before.id);
  assert.equal(current.worktree, worktree);
  assert.equal(current.branch, branch);
  assert.equal(current.harness, 'droid');
  assert.equal(current.crashRetried, undefined);
  assert.equal(current.reworks, undefined);
  assert.equal(current.pendingQuestion, undefined);
  assert.equal(h.manager.isSessionLive(appSessionId), false);
  assert.equal(h.runtime.createCalls.length, opened + 1);
  assert.equal(await readFile(path, 'utf8'), 'Uncommitted release notes');
  assert.match(
    (await projects.readHandoff(id, 'T1', current.id))?.content ?? '',
    /Continued the release notes\./,
  );
  assert.equal(record().tasks[0].workers.length, 1);
  assert.match(record().dispatch?.routes[current.id]?.modelWhy ?? '', /Codex ran out of allowance/);
  assert.deepEqual(record().waiting, []);
});

test('ending a paused worker while its replacement is being selected cancels the replacement', async (t) => {
  const { h, runtime, call, first, worker, workerTools, record } = await twoHarnessProject(t, {
    named: false,
  });
  const before = worker('T1');
  await (
    await workerTools(before.appSessionId)
  )('report', { status: 'working', summary: 'Draft in progress.' });
  const desk = runtime['desk'];
  const read = desk.offerings.bind(desk);
  const selecting = deferred();
  const proceed = deferred();
  t.mock.method(desk, 'offerings', async () => {
    selecting.resolve();
    await proceed.promise;
    return read();
  });
  const opened = h.runtime.createCalls.length;
  first.nextStreamError = new Error('429 Too Many Requests: usage limit reached');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Continue.' });
  try {
    await selecting.promise;
    assert.equal(worker('T1').state, 'paused');
    await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Cancel recovery.' });
  } finally {
    proceed.resolve();
  }
  await t.waitFor(() => assert.equal(runtime['failing'].size, 0));
  assert.equal(worker('T1').assignmentId, before.assignmentId);
  assert.equal(worker('T1').failure, undefined);
  assert.equal(h.runtime.createCalls.length, opened);
  assert.deepEqual(record().waiting, []);
});

test('a queued restart with spent allowance keeps its branch and starts a single replacement', async (t) => {
  const { h, runtime, projects, id, call, worker, spendCodex, record } = await twoHarnessProject(
    t,
    { named: false },
  );
  const before = worker('T1');
  const { worktree, branch } = before;
  assert.ok(worktree && branch);
  const path = join(worktree, 'CHANGELOG.md');
  await writeFile(path, 'Queued uncommitted release notes');
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Wait for the test.' });
  const { plan_version: baseVersion }: { plan_version: string } = JSON.parse(
    await call('list_agents', {}),
  );
  await call('update_plan', {
    ...plan,
    base_version: baseVersion,
    tasks: [{ ...plan.tasks[0], depends_on: ['T2'] }, plan.tasks[1]],
  });
  assert.match(
    await call('start_agent', {
      task: 'T1',
      worker: before.id,
      task_text: 'Continue the draft.',
      may_touch: ['CHANGELOG.md'],
    }),
    /"state":"queued"/,
  );
  const successor = new FakeFactorySession('worker-after-queue', {}, h.calls);
  h.runtime.createQueue.push(successor);
  const opened = h.runtime.createCalls.length;
  spendCodex();
  await projects.releaseWorker(id, worker('T2').id, 'done');
  await call('resolve_task', { task: 'T2', summary: 'Verified the test.' });
  runtime.capacityChanged();
  await successor.waitForPrompts(1);
  await t.waitFor(() => assert.equal(worker('T1').pendingStart, undefined));
  assert.equal(h.runtime.createCalls.length, opened + 1);
  assert.equal(worker('T1').id, before.id);
  assert.equal(worker('T1').harness, 'droid');
  assert.equal(worker('T1').branch, branch);
  assert.equal(worker('T1').worktree, worktree);
  assert.equal(await readFile(path, 'utf8'), 'Queued uncommitted release notes');
  assert.equal(record().tasks[0].workers.length, 1);
});

test('a rescue that ends its turn without a report is closed, and a move that cannot start leaves the worker as it was', async (t) => {
  const p = await twoHarnessProject(t);
  const { h, call, first, record, worker, workerTools } = p;
  const t1 = worker('T1');
  assert.ok(t1.worktree && t1.appSessionId);
  await (
    await workerTools(t1.appSessionId)
  )('report', {
    status: 'working',
    summary: 'Drafting the Unreleased entry.',
  });
  const changelog = join(t1.worktree, 'CHANGELOG.md');
  await writeFile(changelog, '## Unreleased\n');
  const later = new Date(Date.now() + 60_000);
  await utimes(changelog, later, later);
  const rescuer = new FakeFactorySession('rescue', {}, h.calls);
  h.runtime.createQueue.push(rescuer);
  p.spendCodex();
  first.nextStreamError = new Error('429 Too Many Requests: usage limit reached');
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Mention the export button.' });
  const offeredId = await p.failureItem();
  assert.equal(worker('T1').failure, undefined);
  await h.waitForIdle();
  assert.equal(rescuer.prompts.length, 1);
  assert.equal(record().tasks[0].rescue, undefined);
  const [item] = record().waiting;
  assert.ok(item.kind === 'failure');
  assert.equal(item.id, offeredId);
  assert.match(
    item.text,
    /HANDOFF\.md may be behind its worktree, and no rescue could rewrite it\.$/,
  );
  // A move whose new chat cannot start leaves T1 paused on Codex, still offered.
  const moveTo = item.options.find((option) => /Droid/.test(option));
  assert.ok(moveTo);
  h.runtime.createQueue.push(new Error('Droid could not start.'));
  assert.match(await p.tap(item.id, moveTo), /could not start/);
  assert.deepEqual(
    record().waiting.map(({ id }) => id),
    [item.id],
  );
  assert.equal(worker('T1').state, 'paused');
  assert.equal(worker('T1').harness, 'codex');
});
test("the user's own words on a failed lead's item reach that lead in its chat", async (t) => {
  const { id, runtime, lead, record, tap, failureItem } = await twoHarnessProject(t);
  lead.nextStreamError = new Error('401 Unauthorized: sign in again');
  await runtime.deliver(id, 'How is it going?', () => true);
  const waitingId = await failureItem();
  const chat = record().lead.appSessionId;
  const prompts = lead.prompts.length;
  assert.equal(await tap(waitingId, 'Signed in again, carry on'), 'ok');
  await lead.waitForPrompts(prompts + 1);
  assert.match(lead.prompts.at(-1) ?? '', /The user said: Signed in again, carry on/);
  assert.equal(record().lead.appSessionId, chat);
  assert.equal(record().heldLead, undefined);
  assert.deepEqual(record().waiting, []);
});

test('unattended waits for the worker reset when no other harness has a known allowance', async (t) => {
  const { id, runtime, projects, call, lead, first, record, worker, workerTools } =
    await twoHarnessProject(t, { named: false, knownDroid: false });
  await projects.setPreferences(id, { kind: 'unattended', enabled: true });
  const time = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
  const failure = () => new Error(`429 Too Many Requests: usage limit reached, resets at ${time}`);
  const appSessionId = worker('T1').appSessionId;
  assert.ok(appSessionId);
  await (
    await workerTools(appSessionId)
  )('report', {
    status: 'working',
    summary: 'Draft in progress.',
  });
  first.nextStreamError = failure();
  await call('message_agent', { task: 'T1', sender: 'lead', text: 'Continue work.' });
  await t.waitFor(() =>
    assert.ok(record().wakes.some((wake) => wake.kind === 'time' && wake.resumes === appSessionId)),
  );
  assert.equal(worker('T1').state, 'paused');

  const leadId = record().lead.appSessionId;
  assert.ok(leadId);
  lead.nextStreamError = failure();
  await runtime.deliver(id, 'Check the task.', () => true);
  await t.waitFor(() =>
    assert.ok(record().wakes.some((wake) => wake.kind === 'time' && wake.resumes === leadId)),
  );
  const at = Date.parse(time) + 120_000;
  await projects.offerFailure(id, {
    text: 'Reset time from the model catalog.',
    options: ['Wait'],
    choices: [{ kind: 'wait', at }],
  });
  const waits = record().wakes.filter((wake) => wake.kind === 'time' && wake.resumes === leadId);
  assert.equal(waits.length, 1);
  assert.ok(waits[0].kind === 'time' && waits[0].at === at);
  assert.equal(record().waiting.length, 0);
});

test('a failed lead leaves its workers running, queues their reports, and one tap restarts it from the files', async (t) => {
  const { h, id, runtime, lead, record, worker, workerTools, tap, failureItem, served } =
    await twoHarnessProject(t);
  lead.nextStreamError = new Error('401 Unauthorized: sign in again');
  await runtime.deliver(id, 'How is it going?', () => true);
  const offeredId = await failureItem();
  const [item] = record().waiting;
  assert.equal(item.id, offeredId);
  assert.ok(item.kind === 'failure' && item.taskId === undefined);
  assert.match(
    item.text,
    /^The lead stopped on Droid: .* Workers keep running and their reports wait\./,
  );
  assert.equal(item.options.at(-1), 'Keep it paused');
  const restartOn = item.options.find((option) => /Droid/.test(option));
  assert.ok(restartOn, item.options.join(' | '));
  for (const taskId of ['T1', 'T2']) {
    const running = worker(taskId);
    assert.equal(running.state, 'working');
    assert.ok(running.appSessionId && h.manager.isSessionLive(running.appSessionId));
  }
  const leadPrompts = lead.prompts.length;
  await (
    await workerTools(worker('T2').appSessionId)
  )('report', {
    status: 'done',
    message: 'T2 done\nThe test for the entry passes.',
  });
  await h.waitForIdle();
  assert.equal(lead.prompts.length, leadPrompts);
  assert.equal(record().inbox.length, 1);
  const next = new FakeFactorySession('next-lead', {}, h.calls);
  h.runtime.createQueue.push(next);
  assert.equal(await tap(item.id, restartOn), 'ok');
  await next.waitForPrompts(1);
  await h.waitForIdle();
  const [prompt] = next.prompts;
  assert.match(prompt, /Use read_team to open the current lead state/);
  assert.doesNotMatch(prompt, /^(?:LEAD|TEAM|PLAN)\.md$/m);
  const server = served.get('lead')?.server;
  assert.ok(server);
  const read = toolCaller(server);
  assert.match(await read('read_team', { file: 'plan' }), /CHANGELOG/);
  assert.match(await read('read_team', { file: 'lead' }), /Add the CHANGELOG entry/);
  assert.match(prompt, /You are the Project's lead now, in place of a lead that stopped\./);
  assert.match(prompt, /T2 done\nThe test for the entry passes\./);
  const restarted = record().lead.appSessionId;
  assert.ok(restarted && restarted !== 'lead');
  assert.equal(h.manager.sessionSummary(restarted)?.projectTools, 'lead-13');
  assert.deepEqual(record().waiting, []);
  assert.deepEqual(record().inbox, []);
  assert.equal(worker('T1').state, 'working');
});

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
