import { useEffect, useState } from 'react';
import { desktopApi } from '../../lib/desktop';
import type { ProfileImport } from '../../lib/desktopContract';
import { Button } from '../ui/Button';
import { StepHeader } from './StepHeader';

const POLL_MS = 1500;

/** Copies another installed DROIDEX's data here, then restarts into it. */
export function ImportStep({ onBack }: { onBack: () => void }) {
  const [state, setState] = useState<ProfileImport | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The other app can be quit, or opened again, while this waits.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const read = async () => {
      const next = await desktopApi()?.getProfileImport();
      if (closed || !next) return;
      setState(next);
      timer = setTimeout(() => void read(), POLL_MS);
    };
    void read();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, []);

  const running = state?.available === true && state.running;
  const start = async () => {
    setImporting(true);
    setError(null);
    const result = await desktopApi()?.startProfileImport();
    if (!result?.error) return;
    setError(result.error);
    setImporting(false);
  };

  return (
    <div className="flex h-full max-w-md flex-col justify-center gap-6 pb-20">
      <StepHeader
        title="Import from DROIDEX"
        sub="Copies your projects, tasks, chats, drafts, settings and Library. The other app’s data stays as it is."
      />
      <ul className="flex list-disc flex-col gap-2 pl-4 text-body text-secondary">
        <li>Repositories and worktrees stay where they are.</li>
        <li>Projects wait, paused, until you continue each one.</li>
        <li>Saved keys and sign-ins can’t be copied. You get a list of what to connect again.</li>
        {state?.available && state.replaces && (
          <li>What you did in this app so far is set aside in a folder of its own.</li>
        )}
      </ul>
      <div className="flex flex-col gap-3">
        <div role="status" className="text-body text-warning empty:hidden">
          {running &&
            !importing &&
            'DROIDEX is still open. Quit it first, so that both apps never work on the same project.'}
        </div>
        {error && (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        )}
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            data-primary
            loading={importing}
            disabled={importing || !state?.available || running}
            onClick={() => void start()}
          >
            {importing ? 'Importing…' : 'Import and restart'}
          </Button>
          <Button variant="ghost" data-back disabled={importing} onClick={onBack}>
            Back
          </Button>
        </div>
      </div>
    </div>
  );
}
