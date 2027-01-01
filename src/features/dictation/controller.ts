import { focusedDictationField, onFieldRemoved, type DictationField } from './fields';
import { MicRecorder } from './micRecorder';
import type { PcmClip } from './pcm.worker';

export type DictationState = 'idle' | 'starting' | 'recording' | 'processing';
export interface DictationOptions {
  transcribe(samples: Float32Array, sampleRate: number, signal: AbortSignal): Promise<string>;
  onState(state: DictationState): void;
  onError(error: unknown): void;
  isAvailable(): boolean;
  key(): 'AltRight' | 'MetaRight' | 'ControlRight';
}

interface Recorder {
  onPiece: ((clip: Promise<PcmClip>) => void) | null;
  onLimitReached: (() => void) | null;
  start(): Promise<unknown>;
  beginCapture(): void;
  endCapture(): Promise<PcmClip>;
  stop(): void;
}

type Session = {
  field: DictationField;
  recorder: Recorder;
  ready: boolean;
  finishRequested: boolean;
  queue: Promise<void>;
  abort: AbortController;
};

const HOLD_MS = 250;

/** One listener owns the microphone for all offered fields in this window. */
export function followDictationKey(
  options: DictationOptions,
  createRecorder: () => Recorder = () => new MicRecorder(),
): () => void {
  let session: Session | undefined;
  let press: { at: number; stopping: boolean; timer?: ReturnType<typeof setTimeout> } | undefined;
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
    one.field.cancel();
    setState('idle');
  };
  const enqueue = (one: Session, piece: Promise<PcmClip>) => {
    // Observe failures immediately even if an earlier transcription is still running.
    const observed = piece.then(
      (clip) => ({ clip }),
      (error) => ({ error }),
    );
    one.queue = one.queue.then(async () => {
      const result = await observed;
      if ('error' in result) throw result.error;
      if (!current(one) || result.clip.silent) return;
      const text = await options.transcribe(result.clip.samples, 16000, one.abort.signal);
      if (current(one)) one.field.insert(text);
    });
    // Record failure now rather than leaving a rejected promise unobserved.
    one.queue = one.queue.catch((error) => {
      if (current(one)) {
        cancel();
        options.onError(error);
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
    one.recorder.onPiece = (piece) => enqueue(one, piece);
    one.recorder.onLimitReached = () => finish(one);
    setState('starting');
    void one.recorder
      .start()
      .then(() => {
        if (!current(one)) {
          one.recorder.stop();
          return;
        }
        one.recorder.beginCapture();
        one.ready = true;
        setState('recording');
        if (one.finishRequested) finish(one);
      })
      .catch((error) => {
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
    if (event.code !== options.key()) {
      if (press) {
        clearPress();
        cancel();
      }
      return;
    }
    if (event.repeat || press || !options.isAvailable()) return;
    event.preventDefault();
    const stopping = !!session && state !== 'processing';
    press = { at: performance.now(), stopping };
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
  return () => {
    blur();
    stopWatchingFields();
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', blur);
  };
}
