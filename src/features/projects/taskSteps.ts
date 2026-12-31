import type {
  ProjectPlan,
  ProjectPlanTask,
  ProjectTaskView,
  ProjectView,
  ProjectWorkerView,
} from '@droidex/protocol';

export interface TaskSteps {
  /** Workers that build the task; a review task has none. */
  builders: ProjectWorkerView[];
  /** Workers that review it: its own reviewers and those of the plan tasks that review it. */
  reviewers: ProjectWorkerView[];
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
  const isReviewer = (worker: ProjectWorkerView) =>
    spec?.reviews !== undefined || worker.label.toLowerCase() === 'reviewer';
  const reviewers = task.workers.filter(isReviewer);
  const plannedReviews: ProjectPlanTask[] = [];
  for (const other of plan?.tasks ?? []) {
    if (other.reviews !== task.id) continue;
    const workers = project.tasks.find(({ id }) => id === other.id)?.workers ?? [];
    if (workers.length) reviewers.push(...workers);
    else plannedReviews.push(other);
  }
  return {
    builders: task.workers.filter((worker) => !isReviewer(worker)),
    reviewers,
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
