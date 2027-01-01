import { isDeepStrictEqual } from 'node:util';
import type { ProjectPlan } from '@droidex/protocol';
import { parsePlan } from './formats.js';
import type { ProjectTask } from './types.js';

export function planChanges(
  rendered: string,
  planned: ProjectPlan['tasks'],
  before: ProjectTask[],
  result: { version: string; tasks: ProjectTask[] },
  remove: readonly string[],
) {
  const next = parsePlan(rendered);
  if (!next.ok) throw new Error(next.problems.join('\n'));
  const changed = new Set(
    next.value.tasks
      .filter(
        (task) =>
          !isDeepStrictEqual(
            task,
            planned.find(({ id }) => id === task.id),
          ),
      )
      .map(({ id }) => id),
  );
  return {
    version: result.version,
    tasks: result.tasks.filter(
      (task) =>
        changed.has(task.id) || before.find((old) => old.id === task.id)?.state !== task.state,
    ),
    removed: remove.filter((id) => before.some((task) => task.id === id)),
  };
}
