import { focusedDictationField, onFieldRemoved, type DictationField } from './fields';
import type { PcmClip } from './pcm.worker';
import type { DictationResult } from '../../lib/desktopContract';
import { joinOverlap } from './overlap';
import { trackMicrophoneRelease, waitForMicrophoneRelease } from './microphone';

export type DictationState = 'idle' | 'starting' | 'recording' | 'processing';
type Trigger = 'key' | 'button';
export interface DictationOptions {
  transcribe(
    samples: Float32Array,
    sampleRate: number,
    signal: AbortSignal,
  ): Promise<DictationResult>;
  onState(state: DictationState, field: DictationField, cancelled: boolean): void;
  onError(error: unknown): void;
  onPieceError?(error: unknown): void;
  onBoundaryUncertain?(): void;
  isAvailable(): boolean;
  onUnavailable?(field: DictationField, trigger: Trigger): void;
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
  // A click-to-record draft changes only once the whole recording finishes.
  pendingText?: string[];
  previous?: { result: DictationResult; seconds: number };
}

const HOLD_MS = 250;
// Infin drops holds under 0.4 seconds; apply that floor to every clip so a
// short click or burst of noise cannot become a transcription.
const MIN_CLIP_SAMPLES = 16000 * 0.4;

/** One controller owns the microphone for all offered fields in this window. */
export function createDictationController(
  options: DictationOptions,
  createRecorder: () => Recorder,
) {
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
  const setState = (next: DictationState, one: Session, cancelled = false) => {
    state = next;
    options.onState(next, one.field, cancelled);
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
    setState('idle', one, true);
  };
  const insert = (one: Session, text: string) => {
    if (one.pendingText) one.pendingText.push(text);
    else one.field.insert(text);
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
          insert(one, '[Check voice segment boundary]');
          options.onBoundaryUncertain?.();
        }
        text = joined.text;
      }
      if (text) insert(one, text);
      one.previous = { result: recognized, seconds: result.clip.samples.length / 16000 };
    });
    // Record failure now rather than leaving a rejected promise unobserved.
    one.queue = one.queue.catch((error: unknown) => {
      if (current(one)) {
        one.previous = undefined;
        insert(one, '[Voice input could not transcribe this part]');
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
    setState('processing', one);
    enqueue(one, one.recorder.endCapture());
    one.recorder.stop();
    void one.queue.then(() => {
      if (!current(one)) return;
      for (const text of one.pendingText ?? []) one.field.insert(text);
      one.field.cancel();
      session = undefined;
      setState('idle', one);
    });
  };
  const start = (field = focusedDictationField(), trigger: Trigger = 'key') => {
    if (session || !options.isAvailable()) return;
    if (!field) return;
    const one: Session = {
      field,
      recorder: createRecorder(),
      ready: false,
      finishRequested: false,
      queue: Promise.resolve(),
      abort: new AbortController(),
      pendingText: trigger === 'button' ? [] : undefined,
    };
    session = one;
    field.begin();
    one.recorder.onPiece = (piece) => {
      enqueue(one, piece);
    };
    one.recorder.onLimitReached = () => {
      finish(one);
    };
    setState('starting', one);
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
        setState('recording', one);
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
  const toggle = (field: DictationField) => {
    if (session) {
      if (session.field !== field) return false;
      finish(session);
      return true;
    }
    clearPress();
    if (options.isAvailable()) start(field, 'button');
    else options.onUnavailable?.(field, 'button');
    return true;
  };
  const down = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && session) {
      event.preventDefault();
      event.stopImmediatePropagation();
      clearPress();
      cancel();
      return;
    }
    // The composer must not send a draft while its voice input is pending.
    if (
      event.key === 'Enter' &&
      session &&
      !(
        typeof HTMLElement !== 'undefined' &&
        event.target instanceof HTMLElement &&
        event.target.hasAttribute('data-dictation-toggle')
      )
    ) {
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
      const field = focusedDictationField();
      if (field) options.onUnavailable?.(field, 'key');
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
  const stop = () => {
    blur();
    stopWatchingFields();
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', blur);
    window.removeEventListener('droidex:voice-start', blur);
    window.removeEventListener('droidex:dictation-settings-changed', blur);
  };
  return { toggle, stop };
}
