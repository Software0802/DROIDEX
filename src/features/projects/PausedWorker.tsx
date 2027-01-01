import { useState } from 'react';
import type { ProjectTaskView, ProjectView, ProjectWorkerView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { PanelSection, PanelText } from './PanelSection';
import { continueProjectWorker, messageProject } from './projectCommands';
import { pausedReason } from './statusWords';

export function PausedWorker({
  project,
  task,
  worker,
}: {
  project: ProjectView;
  task: ProjectTaskView;
  worker: ProjectWorkerView;
}) {
  const [sending, setSending] = useState(false);
  const [sentToLead, setSentToLead] = useState(false);
  const [error, setError] = useState<string>();
  const canContinue = worker.canContinue === true;
  const action = canContinue ? 'Continue worker' : 'Ask the lead to restart';
  const retry = async () => {
    setSending(true);
    setError(undefined);
    try {
      if (canContinue) await continueProjectWorker(project.id, worker.id);
      else {
        await messageProject(project.id, `Please restart the paused task “${task.title}”.`);
        setSentToLead(true);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  return (
    <PanelSection title={task.workers.length > 1 ? `Paused · ${worker.title}` : 'Paused'}>
      <PanelText>{pausedReason(project, task, worker)}</PanelText>
      {project.archivedAt === undefined && (
        <>
          <PanelText muted>
            {canContinue
              ? 'Continue when the issue is resolved.'
              : 'Ask the lead to start this task again.'}
          </PanelText>
          <div className="px-3 py-1">
            <Button
              size="sm"
              busy={sending}
              loading={sending}
              disabled={sentToLead}
              onClick={() => void retry()}
            >
              {sentToLead ? 'Asked the lead' : action}
            </Button>
          </div>
          {error && (
            <p role="alert" className="break-words px-3 py-1 text-caption text-danger">
              {error}
            </p>
          )}
        </>
      )}
    </PanelSection>
  );
}
