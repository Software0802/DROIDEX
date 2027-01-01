import { useState } from 'react';
import type { ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { toast } from '../../lib/toast';
import { archiveProject } from './projectCommands';

/** In the composer's place while an imported Project waits for the user. */
export function ContinueProject({ project }: { project: ProjectView }) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await archiveProject(project.id, false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The project could not continue.');
      setBusy(false);
    }
  };
  return (
    <Card padded className="flex items-center gap-4">
      <div className="min-w-0 flex-1">
        <p className="text-body-strong text-primary">Paused after the import</p>
        <p className="text-body text-secondary">
          Continuing starts its queued tasks and reminders. Quit the DROIDEX it came from first.
        </p>
      </div>
      <Button variant="primary" loading={busy} disabled={busy} onClick={() => void start()}>
        Continue
      </Button>
    </Card>
  );
}
