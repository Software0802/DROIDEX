import { useState } from 'react';
import { downloadAppUpdate, restartToUpdate, type AppUpdate } from '../lib/appUpdate';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from './ui/Dialog';

export function AppUpdateButton({ update }: { update: AppUpdate }) {
  if (update.status === 'ready') {
    return (
      <Button size="sm" variant="update" onClick={restartToUpdate}>
        Restart to update
      </Button>
    );
  }
  if (update.status !== 'available' && update.status !== 'failed') return null;
  return <ReviewUpdate key={update.version} update={update} />;
}

function ReviewUpdate({ update }: { update: AppUpdate }) {
  const [open, setOpen] = useState(false);
  function close() {
    setOpen(false);
  }
  const retry = update.status === 'failed';
  return (
    <>
      <Button
        size="sm"
        variant={retry ? 'secondary' : 'update'}
        onClick={() => {
          setOpen(true);
        }}
      >
        {retry ? 'Try again' : 'Update…'}
      </Button>
      {open && (
        <Dialog onClose={close}>
          <DialogTitle>DROIDEX {update.version}</DialogTitle>
          <DialogBody className="space-y-3 text-body text-secondary">
            <p>You have {update.current}. This update is from Software0802/DROIDEX.</p>
            {update.notes && <p className="whitespace-pre-wrap break-words">{update.notes}</p>}
            {update.status === 'failed' && (
              <p className="break-words text-danger">{update.error}</p>
            )}
            <p>Once ready, the update installs when you restart or quit.</p>
          </DialogBody>
          <DialogActions>
            <Button onClick={close}>Later</Button>
            <Button
              variant="update"
              onClick={() => {
                downloadAppUpdate(update.version);
              }}
            >
              Download update
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
