import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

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
} from './modelBenchmarkTestSupport.js';
import { ProjectStore } from './projectStore.js';

test(
  'tolerates Library write failures (thrown error and read-only objects dir) without blocking or throwing during dispatch/settlement',
  { timeout: 15_000 },
  async (t) => {
    const clock = createClock(t);
    const env = await createBenchmarkHarness(t, clock);
    const { h, id, library, userDataDir } = env;

    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on('unhandledRejection', onRejection);
    t.after(() => process.off('unhandledRejection', onRejection));

    t.mock.method(h.manager.chatLaunches, 'hasBackgroundWork', () => Promise.resolve(true));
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
            supportedReasoningEfforts: ['high'],
            defaultReasoningEffort: 'high',
          },
        ],
      },
    ]);

    const lead = configuredSession('lead-err', h.calls, {
      modelId: 'model-lead',
      reasoningEffort: 'high',
    });
    const w1 = configuredSession('w1-err', h.calls, {
      modelId: 'model-lead',
      reasoningEffort: 'high',
    });
    const w2 = configuredSession('w2-err', h.calls, {
      modelId: 'model-lead',
      reasoningEffort: 'high',
    });
    h.runtime.createQueue.push(lead, w1, w2);

    // Part A: saveArtifact throws explicitly (and blocks nothing).
    const simulatedPath = ['', 'Users', 'private', 'library', 'objects'].join('/');
    const saveMock = t.mock.method(library, 'saveArtifact', () => {
      throw new Error(`EACCES: simulated Library failure at ${simulatedPath}`);
    });
    const warnMock = t.mock.method(console, 'warn', () => undefined);

    await env.runtime.deliver(id, 'Start tasks', () => true);
    const leadServer = env.served.get('lead')?.server;
    assert.ok(leadServer);
    const callLead = toolCaller(leadServer);
    await callLead('update_plan', {
      reason: 'Two tasks to test write failures',
      tasks: [
        {
          id: 'T1',
          title: 'First resilient task',
          owner: 'builder',
          order: 1,
          depends_on: [],
          done_when: 'Done',
          assumptions: [],
        },
        {
          id: 'T2',
          title: 'Second resilient task',
          owner: 'builder',
          order: 2,
          depends_on: [],
          done_when: 'Done',
          assumptions: [],
        },
      ],
    });

    await callLead('start_agent', {
      task: 'T1',
      kind: 'implement',
      harness: 'droid',
      model: 'model-lead',
      task_text: 'Work despite Library throwing',
      may_touch: ['docs/**'],
    });
    await w1.waitForPrompts(1);
    const w1Id = env.projects.leadRecord(id).tasks[0].workers[0].appSessionId;
    assert.ok(w1Id);
    clock.advance(500);
    await (
      await env.workerCall(w1Id)
    )('report', { status: 'done', message: 'T1 done' });
    await env.runtime.benchmarks.flush();
    await callLead('resolve_task', { task: 'T1', summary: 'Verified T1' });
    assert.equal(env.projects.leadRecord(id).tasks[0].state, 'done');
    assert.equal(saveMock.mock.callCount() >= 1, true);
    // Warning log itself must sanitize local paths.
    for (const call of warnMock.mock.calls) {
      const rendered = call.arguments.map(String).join(' ');
      assert.ok(!rendered.includes(simulatedPath));
    }

    // Part B: Restore saveArtifact, then make objects/ directory read-only on disk.
    saveMock.mock.restore();
    const objectsDir = join(userDataDir, 'library', 'objects');
    chmodSync(objectsDir, 0o500);
    t.after(() => {
      try {
        chmodSync(objectsDir, 0o700);
      } catch {
        // Ignore cleanup failure.
      }
    });

    await callLead('start_agent', {
      task: 'T2',
      kind: 'implement',
      harness: 'droid',
      model: 'model-lead',
      task_text: 'Work despite read-only objects dir',
      may_touch: ['docs/**'],
    });
    await w2.waitForPrompts(1);
    const w2Id = env.projects.leadRecord(id).tasks[1].workers[0].appSessionId;
    assert.ok(w2Id);
    clock.advance(600);
    await (
      await env.workerCall(w2Id)
    )('report', { status: 'done', message: 'T2 done' });
    await env.runtime.benchmarks.flush();
    await callLead('resolve_task', { task: 'T2', summary: 'Verified T2' });
    assert.equal(env.projects.leadRecord(id).tasks[1].state, 'done');

    chmodSync(objectsDir, 0o700);
    assert.deepEqual(rejections, []);
  },
);

test(
  'deduplicates repeated settlements idempotently and updates the single benchmark artifact without creating duplicates',
  { timeout: 15_000 },
  async (t) => {
    const clock = createClock(t);
    const env = await createBenchmarkHarness(t, clock);
    const { h, id, library } = env;

    t.mock.method(h.manager.chatLaunches, 'hasBackgroundWork', () => Promise.resolve(true));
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
            supportedReasoningEfforts: ['high'],
            defaultReasoningEffort: 'high',
          },
        ],
      },
    ]);

    const lead = configuredSession('lead-idem', h.calls, {
      modelId: 'model-lead',
      reasoningEffort: 'high',
    });
    const w1 = configuredSession('w1-idem', h.calls, {
      modelId: 'model-lead',
      reasoningEffort: 'high',
    });
    h.runtime.createQueue.push(lead, w1);

    await env.runtime.deliver(id, 'Run idempotent task', () => true);
    await h.waitForIdle();
    const leadServer = env.served.get('lead')?.server;
    assert.ok(leadServer);
    const callLead = toolCaller(leadServer);
    await callLead('update_plan', {
      reason: 'Idempotency check',
      tasks: [
        {
          id: 'T1',
          title: 'Idempotent task',
          owner: 'builder',
          order: 1,
          depends_on: [],
          done_when: 'Done',
          assumptions: [],
        },
      ],
    });
    await callLead('start_agent', {
      task: 'T1',
      kind: 'implement',
      harness: 'droid',
      model: 'model-lead',
      task_text: 'Complete once',
      may_touch: ['docs/**'],
    });
    await w1.waitForPrompts(1);
    const w1Id = env.projects.leadRecord(id).tasks[0].workers[0].appSessionId;
    assert.ok(w1Id);
    clock.advance(1_000);
    await (
      await env.workerCall(w1Id)
    )('report', { status: 'done', message: 'T1 done' });
    await env.runtime.benchmarks.flush();

    const artifactId = modelBenchmarkArtifactId(id);
    const beforeLedger = readModelBenchmarkLedger(library, id);
    assert.ok(beforeLedger);
    const beforeArtifact = library.readArtifact(artifactId);
    const beforeCount = beforeLedger.entries.length;
    const beforeVersion = beforeArtifact.artifact.versionCount;

    // Replay duplicate session idle events AND duplicate recordEntry settlements (before & after restart).
    const leadSummary = h.manager.sessionSummary(lead.sessionId);
    const workerSummary = h.manager.sessionSummary(w1Id);
    assert.ok(leadSummary && workerSummary);
    for (let i = 0; i < 3; i++) {
      env.runtime.observe({
        type: 'session.updated',
        session: { ...leadSummary, phase: 'running', streaming: false },
      });
      env.runtime.observe({
        type: 'session.updated',
        session: { ...workerSummary, phase: 'running', streaming: false },
      });
      for (const entry of beforeLedger.entries) {
        env.runtime.benchmarks.recordEntry(id, { ...entry });
      }
    }
    await env.runtime.benchmarks.flush();

    await env.restartRuntime();
    for (const entry of beforeLedger.entries) {
      env.runtime.benchmarks.recordEntry(id, { ...entry });
    }
    await env.runtime.benchmarks.flush();

    const afterLedger = readModelBenchmarkLedger(library, id);
    assert.ok(afterLedger);
    assert.equal(afterLedger.entries.length, beforeCount);
    assert.deepEqual(afterLedger.entries, beforeLedger.entries);

    const artifacts = library.searchArtifacts({ projectId: id, tag: MODEL_BENCHMARK_TAG });
    assert.equal(artifacts.length, 1);
    assert.equal(artifacts[0].id, artifactId);
    assert.equal(artifacts[0].versionCount, beforeVersion);
  },
);

test(
  'leaves missing fields blank (null) for legacy pre-existing workers without fabricating metrics',
  { timeout: 15_000 },
  async (t) => {
    const clock = createClock(t);
    const env = await createBenchmarkHarness(t, clock);
    const { id, root, library } = env;

    const store = new ProjectStore(join(root, 'records.json'));
    const [record] = await store.load();
    assert.ok(record);
    await store.save([
      {
        ...record,
        tasks: [
          {
            id: 'T9',
            title: 'Legacy task',
            state: 'working',
            workers: [
              {
                id: 'W9',
                label: 'builder',
                harness: 'droid',
                state: 'working',
                assignmentId: 'legacy-assign-9',
                started: true,
              },
            ],
          },
        ],
      },
    ]);

    await env.restartRuntime();
    const endedAt = clock.advance(2_000);
    await env.projects.releaseWorker(id, 'W9', 'done');
    await env.runtime.benchmarks.flush();

    const ledger = readModelBenchmarkLedger(library, id);
    assert.ok(ledger);
    assert.equal(ledger.entries.length, 1);
    const [legacy] = ledger.entries;
    assert.equal(legacy.taskId, 'T9');
    assert.equal(legacy.workerId, 'W9');
    assert.equal(legacy.agent, 'droid');
    assert.equal(legacy.model, null);
    assert.equal(legacy.effort, null);
    assert.equal(legacy.startedAt, null);
    assert.equal(legacy.endedAt, endedAt);
    assert.equal(legacy.waitMs, null);
    assert.equal(legacy.activeMs, null);
    assert.deepEqual(legacy.difficulty, {
      scope: null,
      crossProcess: null,
      unknown: null,
      risk: null,
    });
    assert.equal(legacy.outcome, 'success');
    assert.equal(legacy.reworkCount, 0);

    const content = library.readArtifact(modelBenchmarkArtifactId(id)).content ?? '';
    assert.ok(
      content.includes(
        '| worker | T9 · Legacy task (W9) | — | — | — | — | droid | — | — | — | 2023-11-14T22:13:22.000Z | — | — | success | 0 | — |',
      ),
    );
  },
);
