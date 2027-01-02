import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { plan, project, projectLibrary, start, tasks } from '../testing/leadToolFixture.js';
import { ProjectDesigns, type DesignStudio } from './designTasks.js';
import { ProjectService } from './ProjectService.js';

test('explicit basis records spec docs and design canvases while ordinary depends_on records none', async (t) => {
  const { root, id, service, open, port, call } = await project(t);
  const library = projectLibrary(t, root, port);

  await call('update_plan', {
    ...plan,
    tasks: [
      { ...tasks[0], title: 'Draft export spec' },
      { ...tasks[1], title: 'Implement export', depends_on: ['T1'] },
      { ...tasks[2], title: 'Order-only follow-up', depends_on: ['T1'] },
    ],
  });

  // T1 runs a plan step and saves a spec document to Library.
  const startedPlan = JSON.parse(
    await call('start_agent', { ...start, task: 'T1', kind: 'plan', task_text: 'Draft the spec' }),
  );
  const specDoc = library.saveArtifact({
    title: 'T1 Offline Export Spec',
    kind: 'doc',
    content: '# Offline Export Spec\n\nShip fonts inline.',
    authorKind: 'agent',
    appSessionId: startedPlan.app_session_id,
    projectId: id,
    projectTitle: 'Release',
    threadTitle: 'Draft export spec',
  });
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Spec saved' });
  await call('resolve_task', { task: 'T1', summary: 'Spec approved' });

  // T2 explicitly names T1 as its basis -> records the spec doc (with task ID prefix stripped).
  await call('start_agent', {
    ...start,
    task: 'T2',
    kind: 'implement',
    basis: 'T1',
    task_text: 'Implement according to spec',
  });

  // T3 only depends_on T1 without basis -> never gets a basis entry.
  await call('start_agent', {
    ...start,
    task: 'T3',
    kind: 'implement',
    skipped_plan_because: 'Small follow-up',
    task_text: 'Clean up docs after T1',
  });

  const view = service.list()[0];
  const t2 = view.tasks.find((task) => task.id === 'T2');
  const t3 = view.tasks.find((task) => task.id === 'T3');
  assert.deepEqual(t2?.basis, [
    {
      kind: 'artifact',
      artifactId: specDoc.id,
      title: 'Offline Export Spec',
      taskId: 'T1',
    },
  ]);
  assert.equal(t3?.basis, undefined);

  // Persists across restart and stays intact even if the spec is deleted from Library later.
  library.deleteArtifact(specDoc.id);
  const reopened = await open();
  assert.deepEqual(reopened.list()[0].tasks.find((task) => task.id === 'T2')?.basis, [
    {
      kind: 'artifact',
      artifactId: specDoc.id,
      title: 'Offline Export Spec',
      taskId: 'T1',
    },
  ]);
});

test('explicit basis on a design task records its canvas and rolls back when worker start fails', async (t) => {
  const { root, id, service, open, port, call } = await project(t);
  const library = projectLibrary(t, root, port);
  const studio: DesignStudio = {
    canvasOf: async () => 'canvas-settings',
    frames: async () => [
      {
        designId: 'frame-1',
        name: 'Settings Screen',
        width: 720,
        height: 480,
        revisionId: 'rev-1',
        ready: true,
      },
    ],
    source: async () => ({ 'main.tsx': 'export default () => null;' }),
    picture: async () => Buffer.from('png'),
    watch: () => undefined,
  };
  const designs = new ProjectDesigns(service, studio, library);
  port.designs = designs;

  await call('update_plan', {
    ...plan,
    tasks: [
      { ...tasks[0], title: 'Design settings screen' },
      { ...tasks[1], title: 'Build settings screen', depends_on: ['T1'] },
      { ...tasks[2], title: 'Depend on design without basis', depends_on: ['T1'] },
    ],
  });

  const designStart = JSON.parse(
    await call('start_agent', { ...start, task: 'T1', kind: 'plan', design: true }),
  );
  await designs.approve(id, 'T1');
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Approved' });
  await call('resolve_task', { task: 'T1', summary: 'Design approved' });

  // Failed start must roll back task.basis so no partial reference leaks.
  const realStart = port.startWorker;
  port.startWorker = async (input, bind) => {
    await bind({
      appSessionId: 'failed-session',
      worktree: join(root, 'wt-failed'),
      branch: 'thread/failed',
      ports: null,
    });
    throw new Error('spawn failed');
  };
  await assert.rejects(
    call('start_agent', {
      ...start,
      task: 'T2',
      kind: 'implement',
      basis: 'T1',
      task_text: 'Build from design',
    }),
    /spawn failed/,
  );
  assert.equal(service.list()[0].tasks.find((task) => task.id === 'T2')?.basis, undefined);

  port.startWorker = realStart;
  await call('start_agent', {
    ...start,
    task: 'T2',
    kind: 'implement',
    basis: 'T1',
    task_text: 'Build from design',
  });
  await call('start_agent', {
    ...start,
    task: 'T3',
    kind: 'implement',
    skipped_plan_because: 'Unrelated chore',
    task_text: 'Run after T1',
  });

  const reopened = await open();
  assert.deepEqual(reopened.list()[0].tasks.find((task) => task.id === 'T2')?.basis, [
    {
      kind: 'canvas',
      canvasId: 'canvas-settings',
      title: 'Design settings screen',
      taskId: 'T1',
      appSessionId: designStart.app_session_id,
    },
  ]);
  assert.equal(reopened.list()[0].tasks.find((task) => task.id === 'T3')?.basis, undefined);
});

test('legacy Project tasks saved without basis or dispatch fields still open normally', async (t) => {
  const { root, id, service } = await project(t);
  const current = service.leadRecord(id);
  const legacyRecord = {
    id: current.id,
    name: current.name,
    goal: current.goal,
    cwd: current.cwd,
    lead: current.lead,
    tasks: [
      {
        id: 'T1',
        title: 'Legacy task without basis',
        dependsOn: [],
        state: 'done',
        workers: [
          {
            id: 'W1',
            title: 'Legacy builder',
            label: 'builder',
            harness: 'claude',
            state: 'done',
            appSessionId: 'legacy-worker-1',
          },
        ],
        resolvedSummary: 'Completed before basis existed',
        resolvedAt: 1_700_000_000_000,
      },
    ],
    wakes: [],
    inbox: [],
    waiting: [],
    createdAt: current.createdAt,
    updatedAt: current.updatedAt + 1,
  };
  await writeFile(join(root, 'records.json'), JSON.stringify([legacyRecord], null, 2));

  const reopened = await ProjectService.open(root, () => undefined);
  const loaded = reopened.list().find((entry) => entry.id === id);
  assert.ok(loaded);
  assert.equal(loaded.tasks.length, 1);
  assert.equal(loaded.tasks[0].title, 'Legacy task without basis');
  assert.equal(loaded.tasks[0].basis, undefined);
});
