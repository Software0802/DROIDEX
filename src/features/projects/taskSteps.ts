import type {
  ProjectPlan,
  ProjectPlanTask,
  ProjectTaskView,
  ProjectView,
  ProjectWorkerView,
} from '@droidex/protocol';

export interface TaskSteps {
  /** The task's workers in the order they started, then those of the plan tasks that review it. */
  runs: { title: string; worker: ProjectWorkerView }[];
  /** One of the runs is a review. */
  reviewed: boolean;
  /** The task this one reviews, by title, when the plan says so. */
  reviews: string | undefined;
  /** Plan tasks that are to review this one and have no worker yet. */
  plannedReviews: ProjectPlanTask[];
}

/** Who works on a task's steps, by the sidecar's own rule for what makes a reviewer. */
export function taskSteps(
  project: ProjectView,
  plan: ProjectPlan | null | undefined,
  task: ProjectTaskView,
): TaskSteps {
  const spec = plan?.tasks.find(({ id }) => id === task.id);
  const runs = task.workers.map((worker) => {
    const reviewer = spec?.reviews !== undefined || worker.label.toLowerCase() === 'reviewer';
    return { title: reviewer ? 'Review' : 'Build', worker };
  });
  const plannedReviews: ProjectPlanTask[] = [];
  for (const other of plan?.tasks ?? []) {
    if (other.reviews !== task.id) continue;
    const workers = project.tasks.find(({ id }) => id === other.id)?.workers ?? [];
    if (workers.length) runs.push(...workers.map((worker) => ({ title: 'Review', worker })));
    else plannedReviews.push(other);
  }
  return {
    runs,
    reviewed: runs.some(({ title }) => title === 'Review'),
    reviews:
      spec?.reviews === undefined
        ? undefined
        : (project.tasks.find(({ id }) => id === spec.reviews)?.title ?? 'another task'),
    plannedReviews,
  };
}

/** A report's first line, in the worker's own words. */
export function reportLine(worker: ProjectWorkerView): string | undefined {
  return worker.lastReport?.split('\n').find((line) => line.trim());
}
