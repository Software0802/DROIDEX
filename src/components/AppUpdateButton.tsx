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
  const [review, setReview] = useState<'closed' | 'open' | 'checking' | 'failed'>('closed');
  const checking = review === 'checking';
  function close() {
    setReview('closed');
  }
  async function download() {
    setReview('checking');
    try {
      await downloadAppUpdate(update.version);
      setReview('open');
    } catch {
      setReview('failed');
    }
  }
  const retry = update.status === 'failed';
  const error = review === 'failed' ? "Couldn't check for updates" : retry && update.error;
  return (
    <>
      <Button
        size="sm"
        variant={retry ? 'secondary' : 'update'}
        onClick={() => {
          setReview('open');
        }}
      >
        {retry ? 'Try again' : 'Update…'}
      </Button>
      {review !== 'closed' && (
        <Dialog onClose={close} dismissible={!checking}>
          <DialogTitle>DROIDEX {update.version}</DialogTitle>
          <DialogBody className="space-y-3 text-body text-secondary">
            <p>You have {update.current}. This update is from Software0802/DROIDEX.</p>
            {update.notes && <p className="whitespace-pre-wrap break-words">{update.notes}</p>}
            {error && <p className="break-words text-danger">{error}</p>}
            <p>Once ready, the update installs when you restart or quit.</p>
          </DialogBody>
          <DialogActions>
            <Button onClick={close} disabled={checking}>
              Later
            </Button>
            <Button variant="update" busy={checking} onClick={() => void download()}>
              {checking ? 'Checking…' : 'Download update'}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
