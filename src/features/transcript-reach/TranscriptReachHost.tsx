import { lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../components/ui/Button';
import { LazyBoundary } from '../../components/ui/LazyBoundary';
import { shouldOpenTranscriptFind } from '../../lib/keyboardShortcuts';
import {
  DEFAULT_CHROME,
  TranscriptReachChromeContext,
  type TranscriptReachChrome,
} from './transcriptReachContext';
import type { UseTranscriptReachOptions } from './useTranscriptReach';

const TranscriptReachPanel = lazy(() => import('./TranscriptReachPanel'));

export function TranscriptReachHost({
  children,
  enabled,
  rightInset,
  ...options
}: UseTranscriptReachOptions & { children: ReactNode; enabled: boolean; rightInset: boolean }) {
  const { conversationKey, takesShortcuts } = options;
  const [opened, setOpened] = useState<{ conversationKey: string | null } | null>(null);
  const [chrome, setChrome] = useState<TranscriptReachChrome | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const open = enabled && opened?.conversationKey === conversationKey;

  const close = useCallback(() => {
    if (panel.current?.contains(document.activeElement)) {
      opener.current?.focus({ preventScroll: true });
    }
    setOpened(null);
    setChrome(null);
  }, []);

  useEffect(() => {
    if (!open && opened) close();
  }, [close, open, opened]);

  useEffect(() => {
    if (!enabled || !takesShortcuts) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        shouldOpenTranscriptFind(
          event,
          event.target,
          Boolean(document.querySelector('[data-spec-outline]')),
        )
      ) {
        event.preventDefault();
        if (event.repeat || open) return;
        opener.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpened({ conversationKey });
      } else if (open && event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [close, conversationKey, enabled, open, takesShortcuts]);

  return (
    <TranscriptReachChromeContext.Provider
      value={open ? (chrome ?? DEFAULT_CHROME) : DEFAULT_CHROME}
    >
      {children}
      {open && (
        <div
          ref={panel}
          className="pointer-events-none absolute right-3 top-2 z-20"
          style={{ right: rightInset ? 312 : undefined }}
        >
          <LazyBoundary
            loading={
              <div
                role="status"
                className="skeleton-delayed flex min-h-control-md items-center rounded-lg bg-raised px-3 text-body text-muted shadow-lg"
              >
                Loading conversation search…
              </div>
            }
            error={
              <div
                role="alert"
                className="pointer-events-auto flex items-center gap-2 rounded-lg bg-raised px-2 py-1.5 text-body text-secondary shadow-lg"
              >
                Conversation search could not load. Reload to retry.
                <Button size="sm" onClick={close}>
                  Close
                </Button>
              </div>
            }
          >
            <TranscriptReachPanel {...options} onChromeChange={setChrome} onClose={close} />
          </LazyBoundary>
        </div>
      )}
    </TranscriptReachChromeContext.Provider>
  );
}
