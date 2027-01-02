import assert from 'node:assert/strict';
import test from 'node:test';

import { git } from '../gitWorktrees.js';
import { type FakeFactorySession, fakeProviderSession } from '../testing/fakeFactoryRuntime.js';
import { toolCaller } from '../testing/leadToolFixture.js';
import {
  MODEL_BENCHMARK_TAG,
  modelBenchmarkArtifactId,
  readModelBenchmarkLedger,
} from './modelBenchmark.js';
import {
  configuredSession,
  createBenchmarkHarness,
  createClock,
  waitForProjectState,
} from './modelBenchmarkTestSupport.js';

test(
  'records all 5 worker outcomes, lead performance, exact timing/difficulty/rework, and leaks zero secrets or chat text',
  { timeout: 20_000 },
  async (t) => {
    const clock = createClock(t);
    const env = await createBenchmarkHarness(t, clock);
    const { h, id, library } = env;

    // Prevent unrelated silent-turn recovery prompts from running during controlled timing steps.
    t.mock.method(h.manager.chatLaunches, 'hasBackgroundWork', () => Promise.resolve(true));

    const codexQueue: FakeFactorySession[] = [];
    t.mock.method(h.manager['providers'].codex, 'create', async () => {
      const next = codexQueue.shift();
      assert.ok(next, 'Expected queued fake Codex session');
      return fakeProviderSession(next.sessionId, next);
    });
    t.mock.method(h.manager.chatLaunches, 'catalog', async () => [
      {
        provider: 'droid',
        readiness: 'ready',
        defaultModelId: 'model-lead',
        models: [
          {
            id: 'model-lead',
            displayName: 'Model Lead',
            isCustom: false,
            supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
            defaultReasoningEffort: 'high',
          },
          {
            id: 'model-no-effort',
            displayName: 'Model No Effort',
            isCustom: false,
            supportedReasoningEfforts: [],
          },
        ],
      },
      {
        provider: 'codex',
        readiness: 'ready',
        defaultModelId: 'gpt-6.2-sol',
        models: [
          {
            id: 'gpt-6.2-sol',
            displayName: 'GPT 6.2 Sol',
            isCustom: false,
            supportedReasoningEfforts: ['medium', 'high', 'xhigh'],
            defaultReasoningEffort: 'high',
          },
          {
            id: 'codex-no-effort',
            displayName: 'Codex No Effort',
            isCustom: false,
            supportedReasoningEfforts: [],
          },
        ],
      },
    ]);

    const chatSecretCanary = 'CHAT_BODY_CANARY_DO_NOT_RECORD_9981';
    const apiSecretCanary = 'sk-canarysecretvalue1234567890';
    const emailCanary = 'private.person@corp.example';
    const pathCanary = ['', 'Users', 'privateperson', 'secret-worktree', 'secrets.env'].join('/');

    // ── Lead Turn #1 (Success, with queue wait + active duration) ──
    const leadSession = configuredSession('lead-1', h.calls, {
      modelId: 'model-lead',
      reasoningEffort: 'high',
    });
    const leadGate1 = leadSession.deferTurnFinish();
    h.runtime.createQueue.push(leadSession);

    const leadWakeQueuedAt = clock.now();
    clock.advance(500); // 500ms wake queue wait
    const leadReceipt1 = await env.runtime.deliver(
      id,
      `User prompt ${chatSecretCanary}`,
      () => true,
      false,
      [
        {
          id: 'wake-lead-1',
          kind: 'message',
          text: `User prompt ${chatSecretCanary}`,
          at: leadWakeQueuedAt,
        },
      ],
    );
    assert.equal(leadReceipt1.status, 'accepted');
    clock.advance(1_200); // 1200ms active lead execution
    leadGate1.resolve();
    await leadReceipt1.settled;
    await h.waitForIdle();

    const leadServer = env.served.get('lead')?.server;
    assert.ok(leadServer);
    const callLead = toolCaller(leadServer);

    await callLead('update_plan', {
      reason: 'Plan all 5 benchmark scenarios',
      tasks: [
        {
          id: 'T1',
          title: 'Build success task',
          owner: 'builder',
          order: 1,
          depends_on: [],
          done_when: 'T1 verified',
          assumptions: [],
        },
        {
          id: 'T2',
          title: 'Build failure task',
          owner: 'builder',
          order: 2,
          depends_on: [],
          done_when: 'T2 verified',
          assumptions: ['Needs external auth', 'Touches wire schema'],
        },
        {
          id: 'T3',
          title: 'Build interrupt task',
          owner: 'builder',
          order: 3,
          depends_on: [],
          done_when: 'T3 verified',
          assumptions: [],
        },
        {
          id: 'T4',
          title: 'Build restart task',
          owner: 'builder',
          order: 4,
          depends_on: [],
          done_when: 'T4 verified',
          assumptions: [],
        },
        {
          id: 'T5',
          title: 'Build rework task',
          owner: 'builder',
          order: 5,
          depends_on: [],
          done_when: 'T5 verified',
          assumptions: [],
        },
        {
          id: 'T6',
          title: 'Build queued cancel task',
          owner: 'builder',
          order: 6,
          depends_on: ['T2'],
          done_when: 'T6 verified',
          assumptions: [],
        },
      ],
    });

    // ── Scenario 1: Worker 成功 (approval wait + active time + explicit difficulty) ──
    const w1Session = configuredSession('w1-codex', h.calls, {
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'xhigh',
    });
    const w1Gate = w1Session.deferTurnFinish();
    codexQueue.push(w1Session);

    const t1Start = clock.now();
    await callLead('start_agent', {
      task: 'T1',
      kind: 'implement',
      harness: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'xhigh',
      difficulty: { scope: 2, cross_process: 1, unknown: 2, risk: 1 },
      task_text: `Implement T1 ${chatSecretCanary}`,
      may_touch: ['sidecar/src/projects/**'],
    });
    const w1Id = env.projects.leadRecord(id).tasks[0].workers[0].appSessionId;
    assert.ok(w1Id);

    clock.advance(2_000); // 2000ms active
    env.runtime.observe({
      type: 'approval.requested',
      request: {
        requestId: 'req-w1-1',
        appSessionId: w1Id,
        kind: 'exec',
        title: 'Run test',
        detail: 'npm test',
        canAlwaysAllow: false,
        raw: {},
      },
    });
    clock.advance(1_500); // 1500ms waiting on approval
    env.runtime.observe({
      type: 'interaction.cancelled',
      appSessionId: w1Id,
      requestId: 'req-w1-1',
      answeredByUser: true,
    });
    clock.advance(1_000); // 1000ms more active
    const t1End = clock.now();
    await (
      await env.workerCall(w1Id)
    )('report', {
      status: 'done',
      message: `T1 done\nFinished cleanly ${chatSecretCanary}`,
    });
    w1Gate.resolve();
    await h.waitForIdle();

    // ── Scenario 2: Worker 失败 (derived 3/3/3/3 difficulty + secret/path redaction) ──
    const w2Session = configuredSession('w2-codex', h.calls, {
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'high',
    });
    const w2Gate = w2Session.deferTurnFinish();
    w2Session.nextStreamError = new Error(
      `401 Unauthorized: api_key=${apiSecretCanary} for ${emailCanary} at ${pathCanary}`,
    );
    codexQueue.push(w2Session);

    const t2Start = clock.now();
    await callLead('start_agent', {
      task: 'T2',
      kind: 'implement',
      harness: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      task_text: 'Implement cross-process T2',
      may_touch: [
        'packages/protocol/src/**',
        'sidecar/src/projects/**',
        'src/features/projects/**',
      ],
    });
    clock.advance(1_200); // 1200ms active before failing
    const t2End = clock.now();
    const t2Settled = waitForProjectState(env.projects, id, () => {
      const record = env.projects.leadRecord(id);
      assert.equal(record.tasks[1].workers[0].state, 'paused');
      assert.ok(record.waiting.some((item) => item.kind === 'failure' && item.taskId === 'T2'));
    });
    w2Gate.resolve();
    await t2Settled;
    await h.waitForIdle();

    // ── Scenario 3a: Worker 中断 (streaming worker interrupted via interrupt_agent mode=end) ──
    const w3Session = configuredSession('w3-codex', h.calls, {
      modelId: 'codex-no-effort',
    });
    const w3Gate = w3Session.deferTurnFinish();
    codexQueue.push(w3Session);

    const t3Start = clock.now();
    await callLead('start_agent', {
      task: 'T3',
      kind: 'chore',
      harness: 'codex',
      model: 'codex-no-effort',
      task_text: 'Tidy docs',
      may_touch: ['CHANGELOG.md'],
    });
    clock.advance(800); // 800ms active before interrupt
    const t3End = clock.now();
    void w3Gate;
    await callLead('interrupt_agent', { task: 'T3', mode: 'end', reason: 'Scope narrowed' });
    await h.waitForIdle();

    // ── Scenario 3b: Queued worker cancelled before ever starting ──
    const t6Start = clock.now();
    const qRes = JSON.parse(
      await callLead('start_agent', {
        task: 'T6',
        kind: 'implement',
        harness: 'codex',
        model: 'gpt-6.2-sol',
        effort: 'medium',
        task_text: 'Queued work behind T2',
        may_touch: ['docs/**'],
      }),
    ) as { state: string };
    assert.equal(qRes.state, 'queued');
    clock.advance(900); // 900ms queued wait
    const t6End = clock.now();
    await callLead('interrupt_agent', { task: 'T6', mode: 'end', reason: 'No longer needed' });

    // ── Scenario 5: Worker 返工 (crash auto-retry + post-done in-place restart -> reworkCount = 1) ──
    const w5Attempt1 = configuredSession('w5-a1', h.calls, {
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'xhigh',
    });
    const w5Gate1 = w5Attempt1.deferTurnFinish();
    w5Attempt1.nextStreamError = new Error('Codex exited with code 1');

    const w5Attempt2 = configuredSession('w5-a2', h.calls, {
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'xhigh',
    });
    const w5Gate2 = w5Attempt2.deferTurnFinish();
    codexQueue.push(w5Attempt1, w5Attempt2);

    const t5Start = clock.now();
    await callLead('start_agent', {
      task: 'T5',
      kind: 'fix',
      harness: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'xhigh',
      task_text: 'Fix flaky parser',
      may_touch: ['sidecar/src/projects/formats.ts'],
    });
    const w5FirstSessionId = env.projects.leadRecord(id).tasks[4].workers[0].appSessionId;
    assert.ok(w5FirstSessionId);
    const w5WorkerId = env.projects.leadRecord(id).tasks[4].workers[0].id;
    const releaseWorker = env.projects.releaseWorker.bind(env.projects);
    t.mock.method(
      env.projects,
      'releaseWorker',
      async (
        projectId: Parameters<typeof env.projects.releaseWorker>[0],
        workerId: Parameters<typeof env.projects.releaseWorker>[1],
        state: Parameters<typeof env.projects.releaseWorker>[2],
        ended: Parameters<typeof env.projects.releaseWorker>[3],
        options: Parameters<typeof env.projects.releaseWorker>[4],
      ) => {
        if (projectId === id && workerId === w5WorkerId && state === 'paused') {
          await env.projects.setLook(id, { pinned: true });
        }
        return releaseWorker(projectId, workerId, state, ended, options);
      },
    );
    clock.advance(600); // 600ms active before crash
    const w5Relaunched = waitForProjectState(env.projects, id, () => {
      const worker = env.projects.leadRecord(id).tasks[4].workers[0];
      assert.equal(worker.state, 'working');
      assert.equal(worker.pendingStart, undefined);
      assert.ok(worker.appSessionId);
      assert.notEqual(worker.appSessionId, w5FirstSessionId);
    });
    w5Gate1.resolve();
    await w5Relaunched;
    const w5SecondSessionId = env.projects.leadRecord(id).tasks[4].workers[0].appSessionId;
    assert.ok(w5SecondSessionId);
    clock.advance(700); // 700ms active on auto-retry attempt
    const w5SecondClosed = env.waitForSessionClosed(w5SecondSessionId);
    await (
      await env.workerCall(w5SecondSessionId)
    )('report', {
      status: 'done',
      message: 'T5 done\nFirst pass complete.',
    });
    w5Gate2.resolve();
    await w5SecondClosed;
    await h.waitForIdle();

    const afterCrash = env.runtime.benchmarks.entries(id).find((entry) => entry.taskId === 'T5');
    assert.equal(afterCrash?.outcome, 'success');
    assert.equal(afterCrash?.reworkCount, 0);
    assert.equal(afterCrash?.qualityReworkCount, 0);

    // Settled gap while done (must NOT inflate waitMs when later restarted for rework).
    clock.advance(5_000);

    // Lead sends W5 back for rework in place.
    const w5Attempt3 = configuredSession('w5-a3', h.calls, {
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'xhigh',
    });
    const w5Gate3 = w5Attempt3.deferTurnFinish();
    codexQueue.push(w5Attempt3);
    await callLead('start_agent', {
      task: 'T5',
      worker: w5WorkerId,
      effort: 'xhigh',
      task_text: 'Address review findings on parser',
      may_touch: ['sidecar/src/projects/formats.ts'],
    });
    const w5ThirdSessionId = env.projects.leadRecord(id).tasks[4].workers[0].appSessionId;
    assert.ok(w5ThirdSessionId);
    clock.advance(900); // 900ms active on review-rework attempt
    const t5End = clock.now();
    await (
      await env.workerCall(w5ThirdSessionId)
    )('report', {
      status: 'done',
      message: 'T5 done\nRework complete.',
    });
    w5Gate3.resolve();
    const leadAppSessionIdAtT5 = env.projects.leadRecord(id).lead.appSessionId;
    assert.ok(leadAppSessionIdAtT5);
    await t.waitFor(
      () => {
        assert.equal(h.manager.sessionSummary(leadAppSessionIdAtT5)?.streaming, false);
        assert.deepEqual(env.projects.find(id)?.inbox, []);
      },
      { timeout: 5000 },
    );

    // ── Lead Turn #2: Lead failure + Lead rework retry on the same wake ──
    await h.waitForIdle();
    const leadFailGate = leadSession.deferTurnFinish();
    leadSession.nextStreamError = new Error(
      `401 Unauthorized: token=${apiSecretCanary} at ${pathCanary}`,
    );
    const leadFailWakeAt = clock.now();
    clock.advance(300);
    const failReceipt = await env.runtime.deliver(id, 'Check status', () => true, false, [
      { id: 'wake-lead-retry', kind: 'report', text: 'T2 failed', at: leadFailWakeAt },
    ]);
    assert.equal(failReceipt.status, 'accepted');
    clock.advance(400);
    leadFailGate.resolve();
    await failReceipt.settled;
    await h.waitForIdle();

    const leadRetryGate = leadSession.deferTurnFinish();
    clock.advance(1_000);
    const retryReceipt = await env.runtime.deliver(id, 'Check status retry', () => true, false, [
      { id: 'wake-lead-retry', kind: 'report', text: 'T2 failed', at: leadFailWakeAt },
    ]);
    assert.equal(retryReceipt.status, 'accepted');
    clock.advance(600);
    leadRetryGate.resolve();
    await retryReceipt.settled;
    await h.waitForIdle();

    // ── Lead Turn #3: Interrupted mid-turn ──
    const leadInterruptGate = leadSession.deferTurnFinish();
    const leadInterruptWakeAt = clock.now();
    clock.advance(200);
    const interruptReceipt = await env.runtime.deliver(id, 'Long lead review', () => true, false, [
      {
        id: 'wake-lead-interrupt',
        kind: 'message',
        text: 'Long lead review',
        at: leadInterruptWakeAt,
      },
    ]);
    assert.equal(interruptReceipt.status, 'accepted');
    clock.advance(350);
    void leadInterruptGate;
    const leadAppSessionId = env.projects.leadRecord(id).lead.appSessionId;
    assert.ok(leadAppSessionId);
    await h.manager.interruptProjectTurn(leadAppSessionId);
    await interruptReceipt.settled;
    await h.waitForIdle();

    // ── Scenario 4: Worker 重启续做 (start in sidecar #1, restart runtime, finish in sidecar #2) ──
    const w4Session = configuredSession('w4-codex', h.calls, {
      modelId: 'gpt-6.2-sol',
      reasoningEffort: 'high',
    });
    const w4Gate = w4Session.deferTurnFinish();
    codexQueue.push(w4Session);

    const t4Start = clock.now();
    await callLead('start_agent', {
      task: 'T4',
      kind: 'implement',
      harness: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      difficulty: { scope: 1, cross_process: 2, unknown: 1, risk: 2 },
      task_text: 'Survive sidecar restart',
      may_touch: ['sidecar/src/projects/**', 'src/features/projects/**'],
    });
    const w4AppSessionId = env.projects.leadRecord(id).tasks[3].workers[0].appSessionId;
    assert.ok(w4AppSessionId);
    clock.advance(1_000); // 1000ms active before sidecar restarts

    w4Gate.resolve();
    await env.runtime.benchmarks.flush();
    await env.restartRuntime();
    clock.advance(3_000); // 3000ms downtime across restart -> counts as waitMs

    const w4Summary = h.manager.sessionSummary(w4AppSessionId);
    assert.ok(w4Summary);
    env.runtime.observe({
      type: 'session.updated',
      session: { ...w4Summary, phase: 'running', streaming: true },
    });
    clock.advance(1_500);
    const t4End = clock.now();
    await (
      await env.workerCall(w4AppSessionId)
    )('report', {
      status: 'done',
      message: 'T4 done\nResumed and finished after restart.',
    });
    await env.runtime.benchmarks.flush();

    // ── Assertions ──
    const ledger = readModelBenchmarkLedger(library, id);
    assert.ok(ledger, 'Expected persisted model benchmark ledger in Library');

    const byTask = (taskId: string) =>
      ledger.entries.filter((entry) => entry.role === 'worker' && entry.taskId === taskId);

    // 1. Success (T1)
    assert.equal(byTask('T1').length, 1);
    const [e1] = byTask('T1');
    assert.equal(e1.outcome, 'success');
    assert.equal(e1.agent, 'codex');
    assert.equal(e1.model, 'gpt-6.2-sol');
    assert.equal(e1.effort, 'xhigh');
    assert.deepEqual(e1.difficulty, { scope: 2, crossProcess: 1, unknown: 2, risk: 1 });
    assert.equal(e1.startedAt, t1Start);
    assert.equal(e1.endedAt, t1End);
    assert.equal(e1.waitMs, 1_500);
    assert.equal(e1.activeMs, 3_000);
    assert.equal((e1.waitMs ?? 0) + (e1.activeMs ?? 0), t1End - t1Start);
    assert.equal(e1.reworkCount, 0);
    assert.deepEqual(e1.mistakes, []);

    // 2. Failure (T2)
    assert.equal(byTask('T2').length, 1);
    const [e2] = byTask('T2');
    assert.equal(e2.outcome, 'failed');
    assert.equal(e2.agent, 'codex');
    assert.equal(e2.model, 'gpt-6.2-sol');
    assert.equal(e2.effort, 'high');
    assert.deepEqual(e2.difficulty, { scope: 3, crossProcess: 3, unknown: 3, risk: 3 });
    assert.equal(e2.startedAt, t2Start);
    assert.equal(e2.endedAt, t2End);
    assert.equal(e2.waitMs, 0);
    assert.equal(e2.activeMs, 1_200);
    assert.equal(e2.reworkCount, 0);
    assert.equal(e2.mistakes.length, 1);
    assert.match(e2.mistakes[0], /sign in again/i);

    // 3a. Interrupted running worker (T3) — model has no effort, so effort MUST stay null.
    assert.equal(byTask('T3').length, 1);
    const [e3] = byTask('T3');
    assert.equal(e3.outcome, 'interrupted');
    assert.equal(e3.agent, 'codex');
    assert.equal(e3.model, 'codex-no-effort');
    assert.equal(e3.effort, null);
    assert.deepEqual(e3.difficulty, { scope: 0, crossProcess: 0, unknown: 0, risk: 0 });
    assert.equal(e3.startedAt, t3Start);
    assert.equal(e3.endedAt, t3End);
    assert.equal(e3.waitMs, 0);
    assert.equal(e3.activeMs, 800);
    assert.equal(e3.reworkCount, 0);
    assert.deepEqual(e3.mistakes, []);

    // 3b. Cancelled queued worker (T6)
    assert.equal(byTask('T6').length, 1);
    const [e6] = byTask('T6');
    assert.equal(e6.outcome, 'interrupted');
    assert.equal(e6.effort, 'medium');
    assert.equal(e6.startedAt, t6Start);
    assert.equal(e6.endedAt, t6End);
    assert.equal(e6.waitMs, 900);
    assert.equal(e6.activeMs, 0);
    assert.equal(e6.reworkCount, 0);

    // 4. Restart-continue worker (T4)
    assert.equal(byTask('T4').length, 1);
    const [e4] = byTask('T4');
    assert.equal(e4.outcome, 'success');
    assert.equal(e4.agent, 'codex');
    assert.equal(e4.model, 'gpt-6.2-sol');
    assert.equal(e4.effort, 'high');
    assert.deepEqual(e4.difficulty, { scope: 1, crossProcess: 2, unknown: 1, risk: 2 });
    assert.equal(e4.startedAt, t4Start);
    assert.equal(e4.endedAt, t4End);
    assert.equal(e4.waitMs, 3_000);
    assert.equal(e4.activeMs, 2_500);
    assert.equal((e4.waitMs ?? 0) + (e4.activeMs ?? 0), t4End - t4Start);
    assert.equal(e4.reworkCount, 0);
    assert.deepEqual(e4.mistakes, []);

    // 5. Crash retry is not rework; the post-done restart is one rework.
    assert.equal(byTask('T5').length, 1);
    const [e5] = byTask('T5');
    assert.equal(e5.outcome, 'success');
    assert.equal(e5.startedAt, t5Start);
    assert.equal(e5.endedAt, t5End);
    assert.equal(e5.activeMs, 2_200);
    assert.equal(e5.waitMs, 0);
    assert.equal(e5.reworkCount, 1);
    assert.equal(e5.qualityReworkCount, 1);
    assert.equal(e5.mistakes.length, 1);
    assert.match(e5.mistakes[0], /Codex crashed/);

    // 6. Lead performance records (success + failed/rework retry + interrupted)
    const leadEntries = ledger.entries.filter((entry) => entry.role === 'lead');
    assert.ok(
      leadEntries.length >= 3,
      `Expected at least 3 lead records, got ${String(leadEntries.length)}`,
    );
    const leadFirst = leadEntries[0];
    const leadRetried = leadEntries.find((entry) => entry.reworkCount === 1);
    const leadInterrupted = leadEntries.find((entry) => entry.outcome === 'interrupted');
    assert.ok(leadFirst && leadRetried && leadInterrupted);

    assert.equal(leadFirst.outcome, 'success');
    assert.equal(leadFirst.agent, 'droid');
    assert.equal(leadFirst.model, 'model-lead');
    assert.equal(leadFirst.effort, 'high');
    assert.equal(leadFirst.waitMs, 500);
    assert.equal(leadFirst.activeMs, 1_200);
    assert.equal(leadFirst.reworkCount, 0);
    assert.deepEqual(leadFirst.difficulty, {
      scope: null,
      crossProcess: null,
      unknown: null,
      risk: null,
    });

    assert.equal(leadRetried.outcome, 'success');
    assert.equal(leadRetried.reworkCount, 1);
    assert.equal(leadRetried.mistakes.length, 1);
    assert.match(leadRetried.mistakes[0], /sign in again/i);
    assert.equal(leadRetried.activeMs, 1_000);

    assert.equal(leadInterrupted.agent, 'droid');
    assert.equal(leadInterrupted.model, 'model-lead');
    assert.equal(leadInterrupted.effort, 'high');
    assert.equal(leadInterrupted.waitMs, 200);
    assert.equal(leadInterrupted.activeMs, 350);
    assert.equal(leadInterrupted.reworkCount, 0);
    assert.deepEqual(leadInterrupted.difficulty, {
      scope: null,
      crossProcess: null,
      unknown: null,
      risk: null,
    });

    // 7. Single Library artifact, zero duplicates, zero leaks, zero git repo writes
    const benchmarkArtifacts = library.searchArtifacts({
      projectId: id,
      tag: MODEL_BENCHMARK_TAG,
    });
    assert.equal(benchmarkArtifacts.length, 1);
    assert.equal(benchmarkArtifacts[0].id, modelBenchmarkArtifactId(id));

    const content = library.readArtifact(benchmarkArtifacts[0].id).content ?? '';
    assert.ok(content.includes('# Model Performance Benchmark'));
    assert.ok(content.includes('Build success task'));
    assert.ok(content.includes('Build restart task'));
    assert.ok(content.includes('Build rework task'));
    assert.ok(content.includes('Lead · wake'));

    const serializedLedger = JSON.stringify(ledger);
    for (const surface of [content, serializedLedger]) {
      assert.ok(!surface.includes(chatSecretCanary), 'Must not leak chat body');
      assert.ok(!surface.includes(apiSecretCanary), 'Must not leak API secret');
      assert.ok(!surface.includes(emailCanary), 'Must not leak email address');
      assert.ok(!surface.includes(pathCanary), 'Must not leak local absolute path');
    }

    // Repo stays completely clean (benchmark lives only in local Library).
    const repoStatus = await git(env.repoDir, ['status', '--porcelain']);
    assert.equal(repoStatus.trim(), '');
  },
);
