import { useState } from 'react';
import { useBotId } from '../../../features/bot/bot';
import { removeBot } from '../../../features/bot/bots';
import { toast } from '../../../lib/toast';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogTitle } from '../../ui/Dialog';
import { useBotFace } from '../botFaces';
import { whyNot } from '../chat/act';

export function RemoveBotDialog({ onClose }: { onClose: () => void }) {
  const botId = useBotId();
  const { name } = useBotFace();
  const [removing, setRemoving] = useState(false);
  const remove = () => {
    setRemoving(true);
    removeBot(botId).then(onClose, (error: unknown) => {
      setRemoving(false);
      toast.error(whyNot(error));
    });
  };
  return (
    <Dialog onClose={onClose} role="alertdialog" dismissible={!removing}>
      <DialogTitle>Remove {name}?</DialogTitle>
      <p className="mt-2 text-body text-secondary">
        Its chat, memory and scheduled work go with it. Files it made stay where they are.
      </p>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={removing}>
          Cancel
        </Button>
        <Button variant="danger" loading={removing} onClick={remove}>
          Remove
        </Button>
      </DialogActions>
    </Dialog>
  );
}
