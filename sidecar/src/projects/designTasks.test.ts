import assert from 'node:assert/strict';
import test from 'node:test';
import { plan, project, projectLibrary, start, tasks } from '../testing/leadToolFixture.js';
import { ProjectDesigns, type DesignStudio } from './designTasks.js';
import { deferred } from '../testing/deferred.js';

test('nothing builds on screens until the user approves the ones on the canvas', async (t) => {
  const { root, id, service, open, port, call } = await project(t);
  let revision = 'r1';
  let deleted = false;
  const studio: DesignStudio = {
    canvasOf: () => Promise.resolve('canvas-1'),
    frames: () =>
      Promise.resolve(
        deleted
          ? null
          : [
              {
                designId: 'd1',
                name: 'Home',
                width: 720,
                height: 480,
                revisionId: revision,
                ready: true,
              },
            ],
      ),
    source: () => Promise.resolve({ 'main.tsx': 'export default () => null;' }),
    picture: () => Promise.resolve(Buffer.from('png')),
    watch: () => undefined,
  };
  const designs = new ProjectDesigns(service, studio, projectLibrary(t, root, port));
  port.designs = designs;
  await call('update_plan', {
    ...plan,
    tasks: [tasks[0], { ...tasks[1], depends_on: ['T1'] }],
  });
  await call('start_agent', { ...start, design: true, kind: 'plan' });
  assert.match(await call('start_agent', { ...start, task: 'T2' }), /"state":"queued"/);

  const waitsFor = (from = service) =>
    from.list()[0].tasks.find((task) => task.id === 'T2')?.waitsFor ?? [];
  // The lead finishing the drawing is not a yes.
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Drawn' });
  await call('resolve_task', { task: 'T1', summary: 'Drawn' }, /approve/i);
  assert.deepEqual(waitsFor(), ['T1']);

  // Neither is taking the wait out of the plan.
  const base = (await service.readFile(id, 'PLAN.md')).version;
  await call(
    'update_plan',
    { reason: 'Unblock', base_version: base, tasks: [{ ...tasks[1], depends_on: [] }] },
    /not approved/,
  );
  await call('update_plan', {
    reason: 'Rename',
    base_version: base,
    tasks: [{ ...tasks[0], title: 'Draw home' }],
  });
  assert.deepEqual(waitsFor(), ['T1']);

  await designs.approve(id, 'T1');
  const design = service.find(id)?.tasks.find((task) => task.id === 'T1')?.design;
  assert.deepEqual(
    design?.approval?.files.map(({ title }) => title),
    ['Draw home — approved design', 'Home'],
  );
  assert.deepEqual(waitsFor(), []);
  assert.deepEqual(waitsFor(await open()), []);

  revision = 'r2';
  await designs.revalidate(id);
  assert.deepEqual(waitsFor(), ['T1']);
  assert.deepEqual(waitsFor(await open()), ['T1']);

  // A deleted canvas takes the approval with it and stops nothing else.
  await designs.approve(id, 'T1');
  deleted = true;
  await designs.revalidate(id);
  assert.deepEqual(waitsFor(), ['T1']);
});

test('a cancelled design cannot be approved even when cancellation happens during a capture', async (t) => {
  const { root, id, service, port, call } = await project(t);
  const capturing = deferred();
  const captured = deferred();
  const studio: DesignStudio = {
    canvasOf: async () => 'canvas-1',
    frames: async () => [
      {
        designId: 'd1',
        name: 'Home',
        width: 720,
        height: 480,
        revisionId: 'rev',
        ready: true,
      },
    ],
    source: async () => ({ 'main.tsx': 'export default () => null;' }),
    picture: async () => {
      capturing.resolve();
      await captured.promise;
      return Buffer.from('png');
    },
    watch: () => undefined,
  };
  const designs = new ProjectDesigns(service, studio, projectLibrary(t, root, port));
  port.designs = designs;
  await call('update_plan', plan);
  await call('start_agent', { ...start, design: true, kind: 'plan' });
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Drawn' });

  const approval = designs.approve(id, 'T1');
  const rejection = assert.rejects(approval, /design task was cancelled/);
  await capturing.promise;
  try {
    await call('resolve_task', { task: 'T1', summary: 'Cancelled', cancelled: true });
  } finally {
    captured.resolve();
  }
  await rejection;
  assert.equal(service.find(id)?.tasks[0].design?.approval, undefined);
  await assert.rejects(designs.approve(id, 'T1'), /design task was cancelled/);
});
