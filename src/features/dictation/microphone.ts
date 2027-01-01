import { hostNoun, isLinuxHost } from '../../lib/hostComputer';
import { dictationApi } from './api';

export type MicrophoneProblem = 'denied' | 'restricted' | 'unavailable' | 'failed';

export async function microphoneStatus() {
  return (
    (await dictationApi()
      ?.microphoneStatus()
      .catch(() => 'unknown' as const)) ?? 'unknown'
  );
}

export async function microphoneProblem(error: unknown): Promise<MicrophoneProblem> {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return (await microphoneStatus()) === 'restricted' ? 'restricted' : 'denied';
  if (name === 'NotFoundError') return 'unavailable';
  return 'failed';
}

export function microphoneSettingsAction() {
  const api = dictationApi();
  if (!api || isLinuxHost()) return undefined;
  return { label: 'Open System Settings', open: () => api.openMicrophoneSettings() };
}

export function microphoneMessage(reason: MicrophoneProblem): string {
  switch (reason) {
    case 'denied':
      return microphoneSettingsAction()
        ? 'Microphone access is off. In System Settings, open Privacy & Security → Microphone and allow DROIDEX.'
        : 'Microphone access is off. Allow DROIDEX to use it in your device or browser settings.';
    case 'restricted':
      return `Microphone access is restricted by this ${hostNoun()}’s settings.`;
    case 'unavailable':
      return 'No microphone is available. Connect one and try again.';
    case 'failed':
      return 'DROIDEX could not use the microphone. Check that it is connected and try again.';
  }
}

const pending = new Set<Promise<void>>();

/** Keep pending permission requests visible even if their editor unmounts. */
export function trackMicrophoneRelease(released: Promise<void>): void {
  pending.add(released);
  void released.then(
    () => pending.delete(released),
    () => pending.delete(released),
  );
}

/** Cancel dictation before a call asks for the same microphone. */
export async function waitForDictationRelease(): Promise<void> {
  window.dispatchEvent(new Event('droidex:voice-start'));
  await waitForMicrophoneRelease();
}

export async function waitForMicrophoneRelease(): Promise<void> {
  while (pending.size > 0) await Promise.allSettled([...pending]);
}
