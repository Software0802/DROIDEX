import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDictationController } from './controller';
import { offerDictationField, type DictationField } from './fields';
import type { PcmClip } from './pcm.worker';
import { waitForDictationRelease } from './microphone';

function fixture() {
  const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const win = new EventTarget();
  const element = { contains: (active: unknown) => active === element };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { activeElement: element },
  });
  const inserted: string[] = [];
  const field: DictationField = {
    element: () => element as unknown as HTMLElement,
    begin() {},
    cancel() {},
    insert: (text) => {
      inserted.push(text);
    },
  };
  const withdraw = offerDictationField(field);
  const recorder = {
    onPiece: null as ((clip: Promise<PcmClip>) => void) | null,
    onLimitReached: null as (() => void) | null,
    async start() {},
    beginCapture() {},
    async endCapture(): Promise<PcmClip> {
      return { samples: new Float32Array(), silent: true };
    },
    stop() {},
    async whenReleased() {},
  };
  const key = (type: string, code: string, label = code) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      code,
      key: label,
      repeat: false,
    });
    win.dispatchEvent(event);
    return event;
  };
  const restore = () => {
    withdraw();
    if (windowBefore) Object.defineProperty(globalThis, 'window', windowBefore);
    else Reflect.deleteProperty(globalThis, 'window');
    if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore);
    else Reflect.deleteProperty(globalThis, 'document');
  };
  return { win, field, inserted, recorder, key, restore };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const clip = (value: number): Promise<PcmClip> =>
  Promise.resolve({ samples: new Float32Array(6400).fill(value), silent: false });

test('keeps order and marks a segment only after its own retry fails', async () => {
  const f = fixture();
  const calls: number[] = [];
  const states: string[] = [];
  let errors = 0;
  let first: (text: { text: string; tokens: string[]; timestamps: number[] }) => void = () => {};
  const { stop } = createDictationController(
    {
      key: () => 'AltRight',
      isAvailable: () => true,
      onState: (state) => states.push(state),
      onError: (error) => {
        throw error;
      },
      onPieceError: () => {
        errors++;
      },
      transcribe: (samples) => {
        const part = samples[0] ?? 0;
        calls.push(part);
        if (part === 1)
          return new Promise((resolve) => {
            first = resolve;
          });
        if (part === 2) return Promise.reject(new Error('failed'));
        return Promise.resolve({ text: '乙', tokens: [], timestamps: [] });
      },
    },
    () => f.recorder,
  );
  try {
    f.key('keydown', 'AltRight', 'Alt');
    f.key('keyup', 'AltRight', 'Alt');
    await tick();
    assert.equal(f.key('keydown', 'Enter', 'Enter').defaultPrevented, true);
    f.recorder.onPiece?.(clip(1));
    f.recorder.onPiece?.(clip(2));
    f.recorder.onPiece?.(clip(3));
    f.key('keydown', 'AltRight', 'Alt');
    f.key('keyup', 'AltRight', 'Alt');
    await tick();
    assert.deepEqual(calls, [1]);
    first({ text: '甲', tokens: [], timestamps: [] });
    await tick();
    assert.deepEqual(calls, [1, 2, 2, 3]);
    assert.deepEqual(f.inserted, ['甲', '[Voice input could not transcribe this part]', '乙']);
    assert.equal(errors, 1);
    assert.equal(states.at(-1), 'idle');
  } finally {
    stop();
    f.restore();
  }
});

test('cancellation aborts the active request without retrying or inserting it', async () => {
  const f = fixture();
  let calls = 0;
  let aborted = false;
  const { stop } = createDictationController(
    {
      key: () => 'AltRight',
      isAvailable: () => true,
      onState() {},
      onError: (error) => {
        throw error;
      },
      transcribe: (_samples, _rate, signal) => {
        calls++;
        return new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('cancelled'));
          }),
        );
      },
    },
    () => f.recorder,
  );
  try {
    f.key('keydown', 'AltRight', 'Alt');
    f.key('keyup', 'AltRight', 'Alt');
    await tick();
    f.recorder.onPiece?.(clip(1));
    await tick();
    f.key('keydown', 'Escape', 'Escape');
    await tick();
    assert.equal(aborted, true);
    assert.equal(calls, 1);
    assert.deepEqual(f.inserted, []);
  } finally {
    stop();
    f.restore();
  }
});

test('a button recording leaves the draft intact if cancelled after a piece was recognized', async () => {
  const f = fixture();
  const states: string[] = [];
  const controller = createDictationController(
    {
      key: () => 'AltRight',
      isAvailable: () => true,
      onState: (state) => states.push(state),
      onError: (error) => {
        throw error;
      },
      transcribe: async () => ({ text: 'dictated', tokens: [], timestamps: [] }),
    },
    () => f.recorder,
  );
  try {
    controller.toggle(f.field);
    await tick();
    f.recorder.onPiece?.(clip(1));
    await tick();
    assert.deepEqual(f.inserted, []);
    assert.equal(f.key('keydown', 'Escape').defaultPrevented, true);
    assert.deepEqual(f.inserted, []);

    controller.toggle(f.field);
    await tick();
    f.recorder.endCapture = () => clip(1);
    controller.toggle(f.field);
    await tick();
    assert.deepEqual(states, [
      'starting',
      'recording',
      'idle',
      'starting',
      'recording',
      'processing',
      'idle',
    ]);
    assert.deepEqual(f.inserted, ['dictated']);
  } finally {
    controller.stop();
    f.restore();
  }
});

test('a call waits until a cancelled pending microphone request releases', async () => {
  const f = fixture();
  let finishRelease = () => {};
  const released = new Promise<void>((resolve) => {
    finishRelease = resolve;
  });
  let stopped = false;
  f.recorder.start = () => new Promise<void>(() => {});
  f.recorder.stop = () => {
    stopped = true;
  };
  f.recorder.whenReleased = () => released;
  const { stop } = createDictationController(
    {
      key: () => 'AltRight',
      isAvailable: () => true,
      onState() {},
      onError: (error) => {
        throw error;
      },
      transcribe: async () => ({ text: '', tokens: [], timestamps: [] }),
    },
    () => f.recorder,
  );
  try {
    f.key('keydown', 'AltRight', 'Alt');
    f.key('keyup', 'AltRight', 'Alt');
    let ready = false;
    const waiting = waitForDictationRelease().then(() => {
      ready = true;
    });
    await tick();
    assert.equal(stopped, true);
    assert.equal(ready, false);
    finishRelease();
    await waiting;
    assert.equal(ready, true);
  } finally {
    finishRelease();
    stop();
    f.restore();
  }
});
