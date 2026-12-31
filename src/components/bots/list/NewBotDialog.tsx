import { useRef, useState } from 'react';
import { BOT_INSTRUCTIONS_LIMIT, BOT_NAME_LIMIT, type BotLook } from '@droidex/protocol';
import { useBot } from '../../../features/bot/bot';
import { createBot } from '../../../features/bot/bots';
import { toast } from '../../../lib/toast';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../ui/Dialog';
import { Field, Input } from '../../ui/Field';
import { BotAvatar } from '../BotAvatar';
import { accentOf, appearanceOf } from '../botView';
import { whyNot } from '../chat/act';

/** What a new Bot can look like. */
const LOOKS: readonly BotLook[] = [
  { shape: 'bloom', hue: 'teal', eyes: 'dot', head: null, face: 'round-glasses', tilt: -4 },
  { shape: 'peak', hue: 'violet', eyes: 'dot', head: null, face: 'blush', tilt: 0 },
  { shape: 'orb', hue: 'blue', eyes: 'bean', head: null, face: 'blush', tilt: 4 },
  { shape: 'cloud', hue: 'rose', eyes: 'dot', head: null, face: 'round-glasses', tilt: -4 },
  { shape: 'pebble', hue: 'amber', eyes: 'round', head: null, face: 'blush', tilt: 0 },
  { shape: 'orb', hue: 'orange', eyes: 'sleepy', head: null, face: null, tilt: 4 },
];

/** Mounted while it is open, under DROIDEX's own Bot, whose accent the new one starts with. */
export function NewBotDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (botId: string) => void;
}) {
  const snapshot = useBot((state) => state.snapshot);
  const [look, setLook] = useState(LOOKS[0]);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [creating, setCreating] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);

  const create = () => {
    if (!snapshot || !name.trim()) return;
    setCreating(true);
    createBot({
      name: name.trim(),
      role: role.trim(),
      appearance: appearanceOf(look, accentOf(snapshot)),
    }).then(onCreated, (error: unknown) => {
      setCreating(false);
      toast.error(whyNot(error));
    });
  };

  return (
    <Dialog size="form" onClose={onClose} dismissible={!creating} initialFocusRef={nameField}>
      <DialogTitle>New bot</DialogTitle>
      <p className="mt-2 text-body text-secondary">
        Give it a face, a name and one job. The rest is in its settings.
      </p>
      <DialogBody className="flex flex-col gap-4">
        <div
          role="radiogroup"
          aria-label="Look"
          className="grid grid-cols-6 gap-1 phone:grid-cols-3"
        >
          {LOOKS.map((option) => (
            <button
              key={option.hue}
              type="button"
              role="radio"
              aria-checked={option === look}
              aria-label={`${option.hue} bot`}
              onClick={() => {
                setLook(option);
              }}
              className={cn(
                'flex justify-center rounded-lg py-3 transition-colors duration-quick',
                option === look ? 'bg-active' : 'hover:bg-elevated',
              )}
            >
              <BotAvatar look={option} mood="idle" size={48} followPointer={false} />
            </button>
          ))}
        </div>
        <Field label="Name">
          <Input
            ref={nameField}
            placeholder="Support Bot"
            maxLength={BOT_NAME_LIMIT}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </Field>
        <label className="flex flex-col gap-2">
          <span className="select-none text-label text-secondary">Role</span>
          <textarea
            rows={3}
            value={role}
            maxLength={BOT_INSTRUCTIONS_LIMIT}
            placeholder="What it does, in a sentence or two."
            onChange={(event) => {
              setRole(event.target.value);
            }}
            className="w-full resize-none rounded-md bg-field px-3 py-2 text-body text-primary placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
          />
        </label>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={creating}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={creating}
          disabled={!snapshot || !name.trim()}
          onClick={create}
        >
          Create bot
        </Button>
      </DialogActions>
    </Dialog>
  );
}
