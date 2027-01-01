import { useState } from 'react';
import type { ProjectContextChange, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { useBusyAction } from '../../hooks/useBusyAction';
import { Instructions } from './ContextDocView';
import { changeProjectContext } from './projectCommands';
import { useProjectContext } from './projectContext';

/** The Project's instructions, the same words its Context tab shows and edits. */
export function ProjectInstructions({ project }: { project: ProjectView }) {
  const context = useProjectContext(project, true);
  const { busy, run } = useBusyAction();
  const [error, setError] = useState<string>();
  const save = async (change: ProjectContextChange, saved?: () => void) => {
    await run(async () => {
      setError(undefined);
      try {
        await changeProjectContext(project.id, change);
        context.retry();
        saved?.();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };
  const value = context.value;
  return (
    <section aria-label="Instructions">
      <h3 className="text-body font-medium text-primary">Instructions</h3>
      <p className="pb-2 text-caption text-muted">
        Your rules for this project. The lead and every new task read them first.
      </p>
      {(error ?? context.error) && (
        <div role="alert" className="flex items-center gap-2 pb-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">{error ?? context.error}</span>
          {!error && (
            <Button size="sm" onClick={context.retry}>
              Retry
            </Button>
          )}
        </div>
      )}
      {value?.teamVersion !== undefined ? (
        <div className="text-body">
          <Instructions
            text={value.instructions}
            version={value.teamVersion}
            busy={busy}
            save={save}
          />
        </div>
      ) : (
        !context.error && (
          <p className="text-caption text-muted">
            {value ? 'DROIDEX cannot read TEAM.md, so it cannot edit them here.' : 'Reading…'}
          </p>
        )
      )}
    </section>
  );
}
