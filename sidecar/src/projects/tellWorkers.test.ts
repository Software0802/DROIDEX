import assert from 'node:assert/strict';
import test from 'node:test';

import { createTeller, type TellRuntime } from './tellWorkers.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectRecord, ProjectWorker } from './types.js';

function worker(id: string, state: ProjectWorker['state']): ProjectWorker {
  return {
    id,
    title: id,
    harness: 'claude',
    state,
    appSessionId: `session-${id}`,
    assignmentId: `assignment-${id}`,
  } as ProjectWorker;
}

function record(...workers: ProjectWorker[]): ProjectRecord {
  return { tasks: [{ id: 'T1', title: 'Task', workers }] } as ProjectRecord;
}

test('words for every worker stay in their project and reach each worker once', async () => {
  const records: Record<string, ProjectRecord> = {
    one: record(
      worker('busy', 'working'),
      worker('flaky', 'working'),
      worker('queued', 'queued'),
      worker('paused', 'paused'),
      worker('done', 'done'),
    ),
    two: record(worker('other', 'working')),
  };
  const projects = { find: (id: string) => records[id] } as unknown as ProjectService;
  const reached: string[] = [];
  let flakyFails = true;
  const runtime: TellRuntime = {
    currentAssignment: () => true,
    keepInLeadChat: () => undefined,
    messageWorker: async (appSessionId) => {
      if (appSessionId === 'session-flaky' && flakyFails) throw new Error('offline');
      reached.push(appSessionId);
      return 'now';
    },
  };
  const tell = createTeller();
  const send = () => tell(projects, runtime, 'one', 'message-1', 'Main is frozen.');

  const [first, repeated] = await Promise.all([send(), send()]);
  assert.deepEqual(
    first.map(({ workerId, outcome }) => [workerId, outcome]),
    [
      ['busy', 'sent'],
      ['flaky', 'failed'],
    ],
  );
  assert.deepEqual(repeated, first);
  assert.deepEqual(reached, ['session-busy']);

  flakyFails = false;
  const retried = await send();
  assert.deepEqual(
    retried.map(({ outcome }) => outcome),
    ['sent', 'sent'],
  );
  assert.deepEqual(reached, ['session-busy', 'session-flaky']);
});
