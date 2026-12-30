import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { deferred } from '../testing/deferred.js';
import { end, plan, project, start } from '../testing/leadToolFixture.js';
import { projectRuntime } from '../testing/projectRuntimeFixture.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { ProjectRuntime } from './ProjectRuntime.js';
import { PortRanges } from './portRanges.js';

test('restored workers start once, even with a slow first launch and repeated capacity signals', async (t) => {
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
  const slow = deferred();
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
    await t.waitFor(() =>
      assert.equal(restored.read(id).tasks.filter((task) => task.state === 'working').length, 4),
    );
    assert.equal(restored.read(id).tasks[1].state, 'queued');
  } finally {
    slow.resolve();
  }
  await t.waitFor(() => assert.equal(runtime['promoting'].size, 0));
  runtime.capacityChanged();
  assert.deepEqual(fixture.problems, []);
  assert.deepEqual(starts.sort(), ['W2', 'W3', 'W4', 'W5', 'W6']);
  const saved = (await open()).leadRecord(id);
  const active = saved.tasks.flatMap((task) => task.workers).filter((w) => w.state === 'working');
  assert.equal(active.length, 5);
  assert.equal(new Set(active.map((worker) => worker.ports)).size, 5);
  assert.equal(saved.tasks[6].workers[0].state, 'stopped');
});
