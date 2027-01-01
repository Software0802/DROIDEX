import { focusedDictationField, onFieldRemoved, type DictationField } from './fields';
import type { PcmClip } from './pcm.worker';
import type { DictationResult } from '../../lib/desktopContract';
import { joinOverlap } from './overlap';
import { trackMicrophoneRelease, waitForMicrophoneRelease } from './microphone';

export type DictationState = 'idle' | 'starting' | 'recording' | 'processing';
export interface DictationOptions {
  transcribe(
    samples: Float32Array,
    sampleRate: number,
    signal: AbortSignal,
  ): Promise<DictationResult>;
  onState(state: DictationState): void;
  onError(error: unknown): void;
  onPieceError?(error: unknown): void;
  onBoundaryUncertain?(): void;
  isAvailable(): boolean;
  onUnavailable?(): void;
  callMuteAction?(): (() => void) | undefined;
  key(): 'AltRight' | 'MetaRight' | 'ControlRight';
}

interface Recorder {
  onPiece: ((clip: Promise<PcmClip>) => void) | null;
  onLimitReached: (() => void) | null;
  start(): Promise<unknown>;
  beginCapture(): void;
  endCapture(): Promise<PcmClip>;
  stop(): void;
  whenReleased(): Promise<void>;
}

interface Session {
  field: DictationField;
  recorder: Recorder;
  ready: boolean;
  finishRequested: boolean;
  queue: Promise<void>;
  abort: AbortController;
  previous?: { result: DictationResult; seconds: number };
}

const HOLD_MS = 250;
// Infin drops holds under 0.4 seconds; apply that floor to every clip so a
// short click or burst of noise cannot become a transcription.
const MIN_CLIP_SAMPLES = 16000 * 0.4;

/** One listener owns the microphone for all offered fields in this window. */
export function followDictationKey(
  options: DictationOptions,
  createRecorder: () => Recorder,
): () => void {
  let session: Session | undefined;
  let press:
    | {
        at: number;
        stopping: boolean;
        holdsShortcuts: boolean;
        mute?: () => void;
        timer?: ReturnType<typeof setTimeout>;
      }
    | undefined;
  let state: DictationState = 'idle';
  const setState = (next: DictationState) => {
    state = next;
    options.onState(next);
  };
  const current = (one: Session) => session === one;
  const cancel = () => {
    const one = session;
    session = undefined;
    if (!one) return;
    one.abort.abort();
    one.recorder.stop();
    trackMicrophoneRelease(one.recorder.whenReleased());
    one.field.cancel();
    setState('idle');
  };
  const enqueue = (one: Session, piece: Promise<PcmClip>) => {
    // Observe failures immediately even if an earlier transcription is still running.
    const observed = piece.then(
      (clip) => ({ clip }),
      (error: unknown) => ({ error }),
    );
    one.queue = one.queue.then(async () => {
      const result = await observed;
      if ('error' in result) throw result.error;
      if (!current(one)) return;
      if (result.clip.silent || result.clip.samples.length < MIN_CLIP_SAMPLES) {
        one.previous = undefined;
        return;
      }
      let recognized: DictationResult;
      try {
        recognized = await options.transcribe(result.clip.samples, 16000, one.abort.signal);
      } catch {
        if (!current(one) || one.abort.signal.aborted) return;
        recognized = await options.transcribe(result.clip.samples, 16000, one.abort.signal);
      }
      if (!current(one)) return;
      let text = recognized.text;
      const overlap = result.clip.overlapSeconds ?? 0;
      if (overlap > 0 && one.previous) {
        const joined = joinOverlap(one.previous.result, one.previous.seconds, recognized, overlap);
        if (joined.uncertain) {
          one.field.insert('[Check voice segment boundary]');
          options.onBoundaryUncertain?.();
        }
        text = joined.text;
      }
      if (text) one.field.insert(text);
      one.previous = { result: recognized, seconds: result.clip.samples.length / 16000 };
    });
    // Record failure now rather than leaving a rejected promise unobserved.
    one.queue = one.queue.catch((error: unknown) => {
      if (current(one)) {
        one.previous = undefined;
        one.field.insert('[Voice input could not transcribe this part]');
        options.onPieceError?.(error);
      }
    });
  };
  const finish = (one: Session) => {
    if (!current(one) || state === 'processing') return;
    if (!one.ready) {
      one.finishRequested = true;
      return;
    }
    setState('processing');
    enqueue(one, one.recorder.endCapture());
    one.recorder.stop();
    void one.queue.then(() => {
      if (!current(one)) return;
      one.field.cancel();
      session = undefined;
      setState('idle');
    });
  };
  const start = () => {
    if (session || !options.isAvailable()) return;
    const field = focusedDictationField();
    if (!field) return;
    const one: Session = {
      field,
      recorder: createRecorder(),
      ready: false,
      finishRequested: false,
      queue: Promise.resolve(),
      abort: new AbortController(),
    };
    session = one;
    field.begin();
    one.recorder.onPiece = (piece) => {
      enqueue(one, piece);
    };
    one.recorder.onLimitReached = () => {
      finish(one);
    };
    setState('starting');
    void waitForMicrophoneRelease()
      .then(async () => {
        if (!current(one)) return;
        await one.recorder.start();
        if (!current(one)) {
          one.recorder.stop();
          return;
        }
        one.recorder.beginCapture();
        one.ready = true;
        setState('recording');
        if (one.finishRequested) finish(one);
      })
      .catch((error: unknown) => {
        if (!current(one)) return;
        cancel();
        options.onError(error);
      });
  };
  const clearPress = () => {
    if (press?.timer) clearTimeout(press.timer);
    press = undefined;
  };
  const down = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && session) {
      event.preventDefault();
      clearPress();
      cancel();
      return;
    }
    // The composer must not send a draft while its voice input is pending.
    if (event.key === 'Enter' && session) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.code !== options.key()) {
      if (press?.holdsShortcuts) {
        clearPress();
        cancel();
      }
      return;
    }
    if (event.repeat || press) return;
    const mute = options.callMuteAction?.();
    if (mute) {
      event.preventDefault();
      press = { at: performance.now(), stopping: false, holdsShortcuts: true, mute };
      return;
    }
    if (!options.isAvailable()) {
      options.onUnavailable?.();
      return;
    }
    event.preventDefault();
    const stopping = !!session && state !== 'processing';
    press = { at: performance.now(), stopping, holdsShortcuts: event.code !== 'AltRight' };
    if (stopping && session) {
      finish(session);
      return;
    }
    if (session) return;
    if (event.code === 'AltRight') start();
    else
      press.timer = setTimeout(() => {
        if (press) {
          press.timer = undefined;
          start();
        }
      }, HOLD_MS);
  };
  const up = (event: KeyboardEvent) => {
    if (event.code !== options.key() || !press) return;
    event.preventDefault();
    const ended = press;
    clearPress();
    if (ended.mute) {
      if (options.callMuteAction?.() === ended.mute) ended.mute();
      return;
    }
    if (ended.stopping) return;
    if (ended.timer) start();
    else if (performance.now() - ended.at >= HOLD_MS && session) finish(session);
  };
  const blur = () => {
    clearPress();
    cancel();
  };
  const stopWatchingFields = onFieldRemoved((field) => {
    if (session?.field === field) {
      clearPress();
      cancel();
    }
  });
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', blur);
  window.addEventListener('droidex:voice-start', blur);
  window.addEventListener('droidex:dictation-settings-changed', blur);
  return () => {
    blur();
    stopWatchingFields();
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', blur);
    window.removeEventListener('droidex:voice-start', blur);
    window.removeEventListener('droidex:dictation-settings-changed', blur);
  };
}
