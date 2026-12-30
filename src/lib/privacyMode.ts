import { useEffect, useState } from 'react';
import { desktopApi } from './desktop';

// Never schedule automatic work while the desktop preference is unknown.
export function usePrivacyMode(): boolean {
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    const api = desktopApi();
    if (!api?.getPrivacyMode) return;
    let waiting = true;
    const unsubscribe = api.onPrivacyMode?.((next) => {
      waiting = false;
      setEnabled(next);
    });
    void api.getPrivacyMode().then(
      (mode) => {
        if (waiting) setEnabled(mode.enabled);
      },
      () => {
        // Keep the default until the desktop supplies a preference.
      },
    );
    return () => {
      waiting = false;
      unsubscribe?.();
    };
  }, []);
  return enabled;
}
