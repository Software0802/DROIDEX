import type { ProjectTaskView, ProjectView, ProjectWorkerView } from '@droidex/protocol';
import { PanelSection, PanelText } from './PanelSection';
import { pausedReason } from './statusWords';
import { shownTaskState } from './taskGroups';
import { WorkerSteps } from './WorkerSteps';

/* What a task's row shows on hover: its worker's to-do list as the worker's own
   page has it, under why the task stopped when it is paused. */
export function TaskStepsCard({
  project,
  task,
  worker,
  live,
}: {
  project: ProjectView;
  task: ProjectTaskView;
  worker: ProjectWorkerView | undefined;
  live: boolean;
}) {
  const paused = shownTaskState(task) === 'paused';
  const reason = paused ? pausedReason(project, task) : undefined;
  return (
    <div className="w-80 px-2 pb-3">
      {paused && (
        <PanelSection title="Paused">
          {reason && <PanelText clamped>{reason}</PanelText>}
        </PanelSection>
      )}
      {worker?.appSessionId ? (
        <WorkerSteps
          key={worker.appSessionId}
          projectId={project.id}
          appSessionId={worker.appSessionId}
          live={live}
          hovering
        />
      ) : (
        <PanelSection title="Todo list">
          <PanelText muted>No steps yet</PanelText>
        </PanelSection>
      )}
    </div>
  );
}
