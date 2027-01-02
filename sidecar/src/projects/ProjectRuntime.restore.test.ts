import assert from 'node:assert/strict';
import { readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { deferred } from '../testing/deferred.js';
import { end, plan, project, start, testLimits } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { ProjectRuntime } from './ProjectRuntime.js';
import { PortRanges } from './portRanges.js';
import { workerFolder } from './projectFolder.js';

test(
  'restored workers start once, even with a slow first launch and repeated capacity signals',
  { timeout: 20_000 },
  async (t) => {
    const { call, open, id, pullRequests } = await project(t);
    const tasks = Array.from({ length: 7 }, (_, i) => ({
      ...plan.tasks[0],
      id: `T${String(i + 1)}`,
      depends_on: i ? ['T1'] : [],
    }));
    await call('update_plan', { ...plan, tasks });
    await call('start_agent', start);
    for (const task of tasks.slice(1)) {
      assert.match(await call('start_agent', { ...start, task: task.id }), /"state":"queued"/);
    }
    await call('interrupt_agent', { ...end, task: 'T7' });
    await call('interrupt_agent', end);
    await call('resolve_task', { task: 'T1', summary: 'Verified' });

    const restored = await open();
    const fixture = await projectRuntime();
    fixture.runtime.close();
    const runtime = new ProjectRuntime(
      restored,
      fixture.runtime['manager'],
      pullRequests,
      (_, message) => fixture.problems.push(message),
      new PortRanges(join(fixture.h.home, 'leases')),
    );
    t.after(async () => {
      runtime.close();
      await fixture.h.dispose();
    });
    const chats = fixture.h.manager.chatLaunches;
    t.mock.method(chats, 'catalog', async () => [
      { provider: 'codex', readiness: 'ready', defaultModelId: 'test', models: [] },
    ]);
    const promote = runtime['promoteWorker'].bind(runtime);
    const promotions: Promise<void>[] = [];
    runtime['promoteWorker'] = (...args) => {
      const promoted = promote(...args);
      promotions.push(promoted);
      return promoted;
    };
    const slow = deferred();
    const peersStarted = deferred();
    const workingCount = () =>
      restored.read(id).tasks.filter((task) => task.state === 'working').length;
    t.after(
      restored.onChange(() => {
        if (workingCount() === 4) peersStarted.resolve();
      }),
    );
    const starts: string[] = [];
    t.mock.method(chats, 'open', async (...[input, bind]: Parameters<typeof chats.open>) => {
      assert.equal(input.project.role, 'worker');
      const { workerId } = input.project;
      starts.push(workerId);
      if (workerId === 'W2') await slow.promise;
      const session = sessionSummary({ appSessionId: workerId });
      await bind(session);
      return { session, receipt: { status: 'accepted', settled: Promise.resolve() } };
    });
    fixture.historyLoaded.resolve();
    await runtime.start();
    try {
      runtime.capacityChanged();
      runtime.capacityChanged();
      await peersStarted.promise;
      assert.equal(workingCount(), 4);
      assert.equal(restored.read(id).tasks[1].state, 'queued');
    } finally {
      slow.resolve();
    }
    await Promise.all(promotions);
    assert.equal(runtime['promoting'].size, 0);
    runtime.capacityChanged();
    assert.deepEqual(fixture.problems, []);
    assert.deepEqual(starts.sort(), ['W2', 'W3', 'W4', 'W5', 'W6']);
    const saved = (await open()).leadRecord(id);
    const active = saved.tasks.flatMap((task) => task.workers).filter((w) => w.state === 'working');
    assert.equal(active.length, 5);
    assert.equal(new Set(active.map((worker) => worker.ports)).size, 5);
    assert.equal(saved.tasks[6].workers[0].state, 'stopped');
  },
);

test('a restart between closing a spent worker and its takeover recovers the saved assignment once', async (t) => {
  const { call, service, open, id, root, port, pullRequests } = await project(t);
  await service.dispatch.save({
    review: false,
    levels: { premium: [], high: ['codex/test', 'claude/test'], medium: [], low: [] },
  });
  port.offerings = async () => [
    {
      harness: 'codex',
      model: { id: 'test', displayName: 'Test', isCustom: false },
      isDefault: true,
      allowance: { band: 'room', spent: false, left: 50, priority: 0 },
    },
  ];
  await call('update_plan', plan);
  await call('start_agent', start);
  await call('interrupt_agent', end);
  const before = service.leadRecord(id).tasks[0].workers[0];
  assert.ok(before.worktree);
  await initWorktreeRepo(before.worktree);
  const draft = join(before.worktree, 'draft.txt');
  await writeFile(draft, 'Uncommitted work.');
  const draftTime = new Date(Date.now() - 60_000);
  await utimes(draft, draftTime, draftTime);
  await writeFile(join(root, id, workerFolder('T1', before.id), 'HANDOFF.md'), 'Draft is on disk.');
  await service.setWorkerFailure(
    id,
    'T1',
    before,
    {
      harness: 'codex',
      summary: 'Codex hit its usage limit',
      recovery: 'allowance',
    },
    () => true,
  );

  const restored = await open();
  const fixture = await projectRuntime(
    [],
    testLimits((harness) =>
      harness === 'claude'
        ? {
            meters: [
              { id: 'five', window: 'five_hour', usedPercent: 30, resetsAt: Date.now() + 3600_000 },
            ],
          }
        : undefined,
    ),
  );
  fixture.runtime.close();
  const runtime = new ProjectRuntime(
    restored,
    fixture.runtime['manager'],
    pullRequests,
    (_, message) => fixture.problems.push(message),
    new PortRanges(join(fixture.h.home, 'leases')),
  );
  t.after(async () => {
    runtime.close();
    await fixture.h.dispose();
  });
  const chats = fixture.h.manager.chatLaunches;
  t.mock.method(chats, 'catalog', async () => [
    { provider: 'claude', readiness: 'ready', defaultModelId: 'test', models: [] },
  ]);
  const opening = t.mock.method(
    chats,
    'open',
    async (...[input, bind, current]: Parameters<typeof chats.open>) => {
      assert.equal(input.project.role, 'worker');
      assert.equal(input.provider, 'claude');
      assert.equal(input.cwd, before.worktree);
      const session = sessionSummary({ appSessionId: 'replacement' });
      assert.match(await bind(session), /Draft is on disk/);
      assert.ok(current());
      return { session, receipt: { status: 'accepted', settled: Promise.resolve() } };
    },
  );
  fixture.historyLoaded.resolve();
  await runtime.start();
  runtime.capacityChanged();
  runtime.capacityChanged();
  await t.waitFor(() => assert.equal(runtime['failing'].size, 0));
  assert.equal(opening.mock.callCount(), 1);
  assert.deepEqual(fixture.problems, []);
  const [recovered] = (await open()).leadRecord(id).tasks[0].workers;
  assert.equal(recovered.id, before.id);
  assert.equal(recovered.branch, before.branch);
  assert.equal(recovered.appSessionId, 'replacement');
  assert.equal(recovered.failure, undefined);
  assert.equal(await readFile(draft, 'utf8'), 'Uncommitted work.');
});
