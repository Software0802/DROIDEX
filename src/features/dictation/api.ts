import { desktopApi } from '../../lib/desktop';
import type { DictationApi, DictationResult } from '../../lib/desktopContract';
export type { DictationKey, DictationSettings } from '../../lib/desktopContract';

export function dictationApi(): DictationApi | undefined {
  const desktop = desktopApi();
  return desktop?.remoteBrowser ? undefined : desktop?.dictation;
}

export async function transcribe(
  api: DictationApi,
  samples: Float32Array,
  sampleRate: number,
  signal: AbortSignal,
): Promise<DictationResult> {
  if (signal.aborted) throw new DOMException('Recording was cancelled.', 'AbortError');
  const requestId = crypto.randomUUID();
  const pending = api.transcribe(requestId, samples, sampleRate);
  const cancel = () => {
    void api.cancelTranscription(requestId).catch(() => {
      /* Cancellation is best effort. */
    });
  };
  signal.addEventListener('abort', cancel, { once: true });
  const isAborted = () => signal.aborted;
  if (isAborted()) cancel();
  try {
    return await pending;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
