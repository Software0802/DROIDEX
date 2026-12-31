import { useEffect, useState, type ReactNode } from 'react';
import { desktopApi } from '../../lib/desktop';
import type { ProfileImportResult } from '../../lib/desktopContract';
import { Button } from '../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../ui/Dialog';

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-body-strong text-primary">{title}</h3>
      <div className="text-body text-secondary">{children}</div>
    </section>
  );
}

function heldBack({ automationsOff, autoFixesOff, botPaused }: ProfileImportResult): string[] {
  return [
    ...(automationsOff.length ? [`Automations: ${automationsOff.join(', ')}`] : []),
    ...(autoFixesOff ? [`Auto-fix on pull requests: ${String(autoFixesOff)}`] : []),
    ...(botPaused ? ['Bot'] : []),
  ];
}

/** Shown after an import until the user has read it. */
export default function ImportFinished() {
  const [result, setResult] = useState<ProfileImportResult | null>(null);
  useEffect(() => {
    void desktopApi()?.getProfileImportResult().then(setResult);
  }, []);
  if (!result) return null;
  const off = heldBack(result);
  const close = () => {
    setResult(null);
    void desktopApi()?.dismissProfileImportResult();
  };
  return (
    <Dialog size="form" onClose={close}>
      <DialogTitle>Your DROIDEX data is here</DialogTitle>
      <DialogBody className="flex flex-col gap-4">
        <Part title="Don’t open these projects in the old DROIDEX again">
          It would start working on their tasks by itself, in the same folders as this app. Keep its
          data, though: pictures in older chats are still read from there.
        </Part>
        {result.projects > 0 && (
          <Part
            title={
              result.projects === 1
                ? '1 project is paused'
                : `${String(result.projects)} projects are paused`
            }
          >
            Open a project and choose Continue to start its queued tasks and reminders.
          </Part>
        )}
        {off.length > 0 && (
          <Part title="Turned off until you turn them on">
            <ul>
              {off.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Part>
        )}
        {result.signIns.length > 0 && (
          <Part title="Connect again">
            <ul>
              {result.signIns.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </Part>
        )}
        {result.previous && (
          <Part title="What was in this app before">
            <span className="[overflow-wrap:anywhere]">{result.previous}</span>
          </Part>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="primary" onClick={close}>
          Got it
        </Button>
      </DialogActions>
    </Dialog>
  );
}
