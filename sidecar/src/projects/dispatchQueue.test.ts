import assert from 'node:assert/strict';
import test from 'node:test';
import { queuedWorkers } from './projectStateHelpers.js';
import type { ProjectTask, ProjectWorker } from './types.js';

test('queued tasks start by plan order, then arrival time', () => {
  const worker = (id: string, queuedAt: number): ProjectWorker => ({
    id,
    label: id,
    harness: 'codex',
    state: 'queued',
    queuedAt,
    queuedLaunch: { harness: 'codex', model: 'test', restart: false },
  });
  const task = (id: string, order: number, workers: ProjectWorker[]): ProjectTask => ({
    id,
    order,
    state: 'planned',
    workers,
  });
  assert.deepEqual(
    queuedWorkers([
      task('T1', 2, [worker('W1', 1)]),
      task('T2', 1, [worker('W2', 3), worker('W3', 2)]),
    ]),
    ['W3', 'W2', 'W1'],
  );
});
