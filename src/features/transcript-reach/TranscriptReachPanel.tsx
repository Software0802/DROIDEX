import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { toast } from '../../lib/toast';
import type { TranscriptReachChrome } from './transcriptReachContext';
import { TranscriptReachBar } from './TranscriptReachBar';
import { useTranscriptReach, type UseTranscriptReachOptions } from './useTranscriptReach';

export default function TranscriptReachPanel({
  onChromeChange,
  onClose,
  ...options
}: UseTranscriptReachOptions & {
  onChromeChange: (chrome: TranscriptReachChrome | null) => void;
  onClose: () => void;
}) {
  const { state, dispatch, activeRowId, matchRowIds, countLabel, scopeNotice, copyRange } =
    useTranscriptReach(options);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) globalThis.clearTimeout(copiedTimer.current);
    },
    [],
  );

  const onSelectRangeRow = useCallback(
    (itemKey: string) => {
      dispatch({ type: 'selectRangeRow', itemKey });
    },
    [dispatch],
  );

  const chrome = useMemo(
    () => ({
      activeRowId,
      matchRowIds,
      rangeSelecting: state.rangeSelecting,
      rangeStartKey: state.rangeStartKey,
      rangeEndKey: state.rangeEndKey,
      onSelectRangeRow,
    }),
    [
      activeRowId,
      matchRowIds,
      onSelectRangeRow,
      state.rangeEndKey,
      state.rangeSelecting,
      state.rangeStartKey,
    ],
  );

  useLayoutEffect(() => {
    onChromeChange(chrome);
  }, [chrome, onChromeChange]);

  const onCopyRange = useCallback(() => {
    void copyRange()
      .catch(() => false)
      .then((ok) => {
        if (!ok) {
          toast.error('Could not copy that range.');
          return;
        }
        toast.success('Copied conversation range.');
        setCopied(true);
        if (copiedTimer.current) globalThis.clearTimeout(copiedTimer.current);
        copiedTimer.current = globalThis.setTimeout(() => {
          copiedTimer.current = null;
          setCopied(false);
        }, 1200);
      });
  }, [copyRange]);

  return (
    <TranscriptReachBar
      state={state}
      dispatch={dispatch}
      countLabel={countLabel}
      scopeNotice={scopeNotice}
      onLoadOlder={options.onLoadOlder}
      onCopyRange={onCopyRange}
      onClose={onClose}
      copied={copied}
    />
  );
}
