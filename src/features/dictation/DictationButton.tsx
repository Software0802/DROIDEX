import { useSyncExternalStore } from 'react';
import { VoiceWave } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import type { DictationField } from './fields';
import { getNotice, subscribeNotice, toggleDictation } from './runtime';

export default function DictationButton({
  field,
  size,
}: {
  field: DictationField;
  size?: 'sm' | 'md';
}) {
  const notice = useSyncExternalStore(
    subscribeNotice,
    () => getNotice(field),
    () => undefined,
  );
  const state = notice?.kind === 'state' ? notice.state : 'idle';
  const stopping = state === 'starting' || state === 'recording';
  const processing = state === 'processing';
  const label = processing
    ? 'Transcribing voice input'
    : stopping
      ? 'Stop voice input'
      : 'Voice input';

  return (
    <Tooltip label={label}>
      <Button
        variant={stopping ? 'secondary' : 'ghost'}
        size={size}
        shape="round"
        aria-label={label}
        aria-pressed={stopping}
        aria-disabled={processing || undefined}
        data-dictation-toggle=""
        data-state={state}
        loading={processing}
        icon={VoiceWave}
        onMouseDown={(event) => {
          // Keep the caret visible for a pointer click while preserving Tab focus.
          if (event.button === 0) event.preventDefault();
        }}
        onClick={() => {
          if (!processing) toggleDictation(field);
        }}
      />
    </Tooltip>
  );
}
