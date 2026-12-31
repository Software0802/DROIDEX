import type { ReactNode } from 'react';
import { Check, RefreshCw } from '@droidex/icons';
import {
  BOT_EYES,
  BOT_FACE_EXTRAS,
  BOT_HEAD_EXTRAS,
  BOT_HUES,
  BOT_SHAPES,
  rerollPart,
  type BotLook,
  type BotLookPart,
} from '@droidex/protocol';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { Radios } from '../ui/Radios';
import { BotAvatar } from './BotAvatar';

/** Every part of a bot's look, each picked by seeing the bot wear it. */
export function BotLookPickers({
  value,
  onChange,
}: {
  value: BotLook;
  onChange: (look: BotLook) => void;
}) {
  const reroll = (part: BotLookPart) => () => {
    onChange(rerollPart(value, part));
  };
  const wear = (part: Partial<BotLook>, picked: boolean) => (
    <Tile picked={picked}>
      <BotAvatar look={{ ...value, ...part }} mood="idle" size={34} />
    </Tile>
  );
  return (
    <>
      <PickerRow
        legend="Shape"
        options={BOT_SHAPES}
        value={value.shape}
        onPick={(shape) => {
          onChange({ ...value, shape });
        }}
        onReroll={reroll('shape')}
      >
        {(shape, picked) => wear({ shape, tilt: 0 }, picked)}
      </PickerRow>
      <PickerRow
        legend="Colour"
        options={BOT_HUES}
        value={value.hue}
        onPick={(hue) => {
          onChange({ ...value, hue });
        }}
        onReroll={reroll('hue')}
      >
        {(hue, picked) => (
          <span
            className="mr-1.5 flex size-control-md items-center justify-center rounded-full"
            style={{ background: `var(--bot-${hue})`, color: 'var(--bot-ink)' }}
          >
            {picked && <Check className="size-icon-md" aria-hidden="true" />}
          </span>
        )}
      </PickerRow>
      <PickerRow
        legend="Eyes"
        options={BOT_EYES}
        value={value.eyes}
        onPick={(eyes) => {
          onChange({ ...value, eyes });
        }}
        onReroll={reroll('eyes')}
      >
        {(eyes, picked) => wear({ eyes }, picked)}
      </PickerRow>
      <PickerRow
        legend="On its head"
        options={[null, ...BOT_HEAD_EXTRAS]}
        value={value.head}
        onPick={(head) => {
          onChange({ ...value, head });
        }}
        onReroll={reroll('head')}
      >
        {(head, picked) => wear({ head }, picked)}
      </PickerRow>
      <PickerRow
        legend="On its face"
        options={[null, ...BOT_FACE_EXTRAS]}
        value={value.face}
        onPick={(face) => {
          onChange({ ...value, face });
        }}
        onReroll={reroll('face')}
      >
        {(face, picked) => wear({ face }, picked)}
      </PickerRow>
    </>
  );
}

function Tile({ picked, children }: { picked: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        'flex justify-center rounded-lg px-2 pb-1 pt-2.5 transition-colors duration-150',
        picked ? 'bg-active' : 'group-hover:bg-elevated',
      )}
    >
      {children}
    </span>
  );
}

function PickerRow<T extends string | null>({
  legend,
  options,
  value,
  onPick,
  onReroll,
  children,
}: {
  legend: string;
  options: readonly T[];
  value: T;
  onPick: (option: T) => void;
  onReroll: () => void;
  children: (option: T, picked: boolean) => ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-1">
        <p className="text-label text-secondary">{legend}</p>
        <Button
          variant="ghost"
          size="sm"
          icon={RefreshCw}
          aria-label={`Another ${legend.toLowerCase()}`}
          onClick={onReroll}
        />
      </div>
      <Radios label={legend} options={options} value={value} onPick={onPick} className="mt-1 gap-1">
        {children}
      </Radios>
    </div>
  );
}
