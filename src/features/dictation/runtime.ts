import { dictationApi, transcribe, type DictationSettings } from './api';
import { createDictationController, type DictationState } from './controller';
import { onFieldRemoved, type DictationField } from './fields';
import { MicRecorder } from './micRecorder';
import { keysLabel } from '../../lib/shortcuts';
import { microphoneProblem } from './microphone';

type DictationNotice =
  | { kind: 'state'; state: Exclude<DictationState, 'idle'>; text: string }
  | {
      kind: 'denied' | 'restricted' | 'unavailable' | 'error' | 'disabled' | 'model';
      text: string;
    };
const notices = new WeakMap<DictationField, DictationNotice>();
const listeners = new Set<() => void>();
const hosts = new Set<{ isCallActive: () => boolean; toggleMuted?: () => void }>();
let settings: DictationSettings | undefined;
let installed: boolean | undefined;
let target: DictationField | undefined;
let controller: ReturnType<typeof createDictationController> | undefined;
let stop: (() => void) | undefined;
let generation = 0;
let noticeGeneration = 0;
let refreshGeneration = 0;
let stopModelWatch: (() => void) | undefined;
let stopFieldWatch: (() => void) | undefined;

function notify() {
  for (const listener of listeners) listener();
}
function notice(field: DictationField | undefined, value?: DictationNotice) {
  if (!field) return;
  if (value) notices.set(field, value);
  else notices.delete(field);
  notify();
}

export function subscribeNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function getNotice(field: DictationField): DictationNotice | undefined {
  return notices.get(field);
}
export function toggleDictation(field: DictationField): void {
  if (controller?.toggle(field) === false) {
    notice(field, { kind: 'error', text: 'Finish voice input in the other composer first.' });
  }
}
export function getDictationHint(): string | undefined {
  if (!settings?.enabled) return undefined;
  const key = {
    AltRight: keysLabel('right ⌥', 'right Alt'),
    MetaRight: keysLabel('right ⌘', 'right Super'),
    ControlRight: keysLabel('right ⌃', 'right Ctrl'),
  }[settings.key];
  return `Hold ${key} to speak`;
}
export function dismissNotice(field: DictationField): void {
  if (field === target) noticeGeneration++;
  notice(field);
}

export async function refreshDictation(): Promise<void> {
  const api = dictationApi();
  if (!api) return;
  const current = generation;
  const refresh = ++refreshGeneration;
  try {
    const [next, model] = await Promise.all([api.getSettings(), api.modelStatus()]);
    if (current !== generation || refresh !== refreshGeneration) return;
    if (settings && (settings.enabled !== next.enabled || settings.key !== next.key)) {
      window.dispatchEvent(new Event('droidex:dictation-settings-changed'));
    }
    settings = next;
    installed = model.installed;
  } catch {
    if (current !== generation || refresh !== refreshGeneration) return;
    settings = undefined;
    installed = undefined;
  }
  notify();
}

export async function saveDictationSettings(next: DictationSettings): Promise<void> {
  const api = dictationApi();
  if (!api) throw new Error('Voice input is not available.');
  await api.setSettings(next);
  refreshGeneration++;
  if (settings && (settings.enabled !== next.enabled || settings.key !== next.key)) {
    window.dispatchEvent(new Event('droidex:dictation-settings-changed'));
  }
  settings = next;
  notify();
}

/** First mounted composer starts the window listener; the last one removes it. */
export function attachDictation(isCallActive: () => boolean, toggleMuted?: () => void): () => void {
  const api = dictationApi();
  if (!api)
    return () => {
      /* Nothing was attached. */
    };
  const host = { isCallActive, toggleMuted };
  hosts.add(host);
  if (!stop) {
    generation++;
    let issue: 'missing' | 'boundary' | undefined;
    const stateChange = (state: DictationState, field: DictationField, cancelled: boolean) => {
      if (state === 'starting') {
        noticeGeneration++;
        target = field;
        issue = undefined;
      }
      if (state === 'idle') {
        if (issue && !cancelled) {
          notice(target, {
            kind: 'error',
            text:
              issue === 'missing'
                ? 'Some audio could not be transcribed. The missing part is marked in your draft.'
                : 'A voice segment boundary needs review. It is marked in your draft.',
          });
          return;
        }
        notice(target);
        return;
      }
      const text =
        state === 'starting'
          ? 'Opening microphone…'
          : state === 'recording'
            ? 'Listening… Press Esc to cancel.'
            : 'Transcribing… Press Esc to cancel.';
      notice(field, { kind: 'state', state, text });
    };
    const callActive = () => [...hosts].some((item) => item.isCallActive());
    controller = createDictationController(
      {
        transcribe: (samples, rate, signal) => transcribe(api, samples, rate, signal),
        onState: stateChange,
        onError: (error) => {
          const field = target;
          const attempt = noticeGeneration;
          void microphoneProblem(error).then((kind) => {
            if (target !== field || attempt !== noticeGeneration) return;
            notice(
              field,
              kind === 'failed'
                ? { kind: 'error', text: 'Voice input could not finish. Try again.' }
                : { kind, text: '' },
            );
          });
        },
        onPieceError: () => {
          issue = 'missing';
        },
        onBoundaryUncertain: () => {
          issue ??= 'boundary';
        },
        isAvailable: () => settings?.enabled === true && installed === true && !callActive(),
        callMuteAction: () =>
          settings?.enabled
            ? [...hosts].find((item) => item.toggleMuted && item.isCallActive())?.toggleMuted
            : undefined,
        onUnavailable: (field, trigger) => {
          target = field;
          noticeGeneration++;
          if (!settings) {
            notice(field, {
              kind: 'error',
              text: 'Voice input settings could not load. Try again.',
            });
            return;
          }
          if (!settings.enabled) {
            if (trigger === 'button')
              notice(field, {
                kind: 'disabled',
                text: 'Turn on Voice input in Settings to dictate.',
              });
            return;
          }
          if (callActive()) {
            if (trigger === 'button')
              notice(field, { kind: 'error', text: 'End the voice call to use voice input.' });
            return;
          }
          if (!installed) {
            notice(target, {
              kind: 'model',
              text: 'Download the voice model in Settings to use voice input.',
            });
            void refreshDictation();
          }
        },
        key: () => settings?.key ?? 'AltRight',
      },
      () => new MicRecorder(),
    );
    stopFieldWatch = onFieldRemoved((field) => {
      if (field === target) {
        target = undefined;
        noticeGeneration++;
      }
    });
    stopModelWatch = api.onModelStatusChanged(() => {
      void refreshDictation();
    });
    const onFocus = () => {
      void refreshDictation();
      const field = target;
      const attempt = noticeGeneration;
      if (!field || notices.get(field)?.kind !== 'denied') return;
      void api
        .microphoneStatus()
        .then((status) => {
          if (status === 'granted' && target === field && attempt === noticeGeneration)
            notice(field);
        })
        .catch(() => {
          /* Keep the existing permission notice. */
        });
    };
    window.addEventListener('focus', onFocus);
    stop = () => {
      window.removeEventListener('focus', onFocus);
      controller?.stop();
      controller = undefined;
    };
    void refreshDictation();
  }
  return () => {
    hosts.delete(host);
    if (hosts.size !== 0) return;
    generation++;
    stop?.();
    stop = undefined;
    stopModelWatch?.();
    stopModelWatch = undefined;
    stopFieldWatch?.();
    stopFieldWatch = undefined;
    settings = undefined;
    installed = undefined;
    target = undefined;
  };
}
