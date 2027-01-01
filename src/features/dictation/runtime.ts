import { dictationApi, transcribe, type DictationSettings } from './api';
import { followDictationKey, type DictationState } from './controller';
import { focusedDictationField, onFieldRemoved, type DictationField } from './fields';
import { MicRecorder } from './micRecorder';
import { keysLabel } from '../../lib/shortcuts';

export interface DictationNotice {
  kind: 'state' | 'denied' | 'restricted' | 'unavailable' | 'error' | 'model';
  text: string;
}
const notices = new WeakMap<DictationField, DictationNotice>();
const listeners = new Set<() => void>();
const hosts = new Set<{ isCallActive: () => boolean }>();
let settings: DictationSettings | undefined;
let installed: boolean | undefined;
let target: DictationField | undefined;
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
export function attachDictation(isCallActive: () => boolean): () => void {
  const api = dictationApi();
  if (!api)
    return () => {
      /* Nothing was attached. */
    };
  const host = { isCallActive };
  hosts.add(host);
  if (!stop) {
    generation++;
    let issue: 'missing' | 'boundary' | undefined;
    const stateChange = (state: DictationState) => {
      if (state === 'starting') {
        noticeGeneration++;
        target = focusedDictationField();
        issue = undefined;
      }
      if (state === 'idle') {
        if (issue) {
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
            : 'Transcribing…';
      notice(target, { kind: 'state', text });
    };
    stop = followDictationKey(
      {
        transcribe: (samples, rate, signal) => transcribe(api, samples, rate, signal),
        onState: stateChange,
        onError: (error) => {
          const name = error instanceof Error ? error.name : '';
          if (name === 'NotAllowedError' || name === 'SecurityError') {
            const field = target;
            const attempt = noticeGeneration;
            void api
              .microphoneStatus()
              .catch(() => 'unknown' as const)
              .then((status) => {
                if (target !== field || attempt !== noticeGeneration) return;
                notice(field, {
                  kind: status === 'restricted' ? 'restricted' : 'denied',
                  text: '',
                });
              });
          } else if (name === 'NotFoundError') {
            notice(target, {
              kind: 'unavailable',
              text: '',
            });
          } else {
            notice(target, { kind: 'error', text: 'Voice input could not finish. Try again.' });
          }
        },
        onPieceError: () => {
          issue = 'missing';
          notice(target, {
            kind: 'error',
            text: 'Some audio could not be transcribed. The missing part is marked in your draft.',
          });
        },
        onBoundaryUncertain: () => {
          issue ??= 'boundary';
          notice(target, {
            kind: 'error',
            text: 'A voice segment boundary needs review. It is marked in your draft.',
          });
        },
        isAvailable: () =>
          settings?.enabled === true &&
          installed === true &&
          ![...hosts].some((item) => item.isCallActive()),
        onUnavailable: () => {
          target = focusedDictationField();
          if (!settings) {
            notice(target, {
              kind: 'error',
              text: 'Voice input settings could not load. Try again.',
            });
            return;
          }
          if (!settings.enabled) return;
          if ([...hosts].some((item) => item.isCallActive())) {
            notice(target, {
              kind: 'error',
              text: 'Voice input is unavailable during a call.',
            });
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
    const stopController = stop;
    stop = () => {
      window.removeEventListener('focus', onFocus);
      stopController();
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
