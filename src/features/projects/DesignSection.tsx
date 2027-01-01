import { useState } from 'react';
import type { ProjectTaskView, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { formatRelativeTime } from '../../lib/time';
import { useOpenCanvas } from '../canvas/useOpenCanvas';
import { PanelSection, PanelText } from './PanelSection';
import { approveDesign } from './projectCommands';

/* The screens a task drew: the user opens them on their canvas, changes them
   there, and approves. Nothing that builds them starts before that. */
export function DesignSection({ project, task }: { project: ProjectView; task: ProjectTaskView }) {
  const { showCanvasInChat } = useOpenCanvas();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { design } = task;
  if (!design) return null;
  const { canvasId, approvedAt } = design;
  const chat = task.workers.find(({ id }) => id === design.workerId)?.appSessionId;
  const approve = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await approveDesign(project.id, task.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PanelSection title="Design">
      <PanelText muted>{statusLine(canvasId, approvedAt, task.cancelled)}</PanelText>
      <div className="flex flex-wrap gap-2 px-3 py-1">
        <Button
          size="sm"
          disabled={!canvasId || !chat}
          onClick={() => {
            if (canvasId && chat) showCanvasInChat(chat, canvasId);
          }}
        >
          Open design
        </Button>
        {!task.cancelled && approvedAt === undefined && project.archivedAt === undefined && (
          <Button
            size="sm"
            variant="primary"
            disabled={!canvasId || saving}
            onClick={() => void approve()}
          >
            {saving ? 'Saving the screens…' : 'Approve design'}
          </Button>
        )}
      </div>
      {error && !task.cancelled && (
        <p role="alert" className="break-words px-3 text-caption text-danger">
          {error}
        </p>
      )}
    </PanelSection>
  );
}

function statusLine(
  canvasId: string | undefined,
  approvedAt: number | undefined,
  cancelled: boolean | undefined,
) {
  if (cancelled) return 'This task was cancelled.';
  if (!canvasId) return 'Nothing is drawn yet.';
  if (approvedAt === undefined)
    return 'Open it to change or comment. What builds on it waits for your approval.';
  return `You approved it ${formatRelativeTime(approvedAt)}. A change to the screens asks again.`;
}
