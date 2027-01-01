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
  while (pending.size > 0) await Promise.allSettled([...pending]);
}
