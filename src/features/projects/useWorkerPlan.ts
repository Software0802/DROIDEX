import { useEffect, useMemo, useState } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { isPlanUpdate } from '../../components/transcript/TurnSteps';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { createIncrementalTranscriptFilter } from '../../lib/incrementalTranscriptFilter';
import { activeTodoIndex, parseTodos, type TodoItem } from '../../lib/tools';
import { readWorkerPlan } from './projectCommands';

const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];

/** The step a worker at work is on, as its list marks it; -1 with none left. */
export function currentStep(steps: readonly TodoItem[]): number {
  return steps.some((step) => step.status !== 'completed') ? activeTodoIndex(steps) : -1;
}

/**
 * A worker's newest to-do list: from its chat as far as the window holds it,
 * else from what the sidecar stored, since the list may be older than the
 * window or nobody may have opened the chat.
 */
export function useWorkerPlan(projectId: string, appSessionId: string | undefined) {
  const selectLatest = useMemo(() => latestPlanSelector(appSessionId), [appSessionId]);
  const latest = useStoreSelector(selectLatest);
  const whole = useStoreSelector(
    (state) =>
      appSessionId !== undefined &&
      (state.historyLoaded[appSessionId] ?? false) &&
      !state.historyCursor[appSessionId],
  );
  const stored = useStoredPlan(projectId, latest || whole ? undefined : appSessionId);
  const steps = useMemo(
    () => parseTodos(latest ? latest.toolArgs : { todos: stored.value ?? '' }),
    [latest, stored.value],
  );
  return {
    steps,
    known: latest !== undefined || whole || stored.value !== undefined,
    failed: stored.error === true,
    retry: stored.retry,
  };
}

function latestPlanSelector(appSessionId: string | undefined) {
  const filter = createIncrementalTranscriptFilter();
  return (state: Pick<AppState, 'transcripts' | 'transcriptMutations'>) =>
    appSessionId === undefined
      ? undefined
      : filter({
          conversationKey: appSessionId,
          source: state.transcripts[appSessionId] ?? EMPTY_TRANSCRIPT,
          mutation: state.transcriptMutations[appSessionId],
          includes: isPlanUpdate,
        }).at(-1);
}

// Asked again each time the window turns out not to hold the list, so an
// answer from before a newer one never comes back. No chat asks nothing.
function useStoredPlan(projectId: string, appSessionId: string | undefined) {
  const [answer, setAnswer] = useState<{ of?: string; value?: string | null; error?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (appSessionId === undefined) return;
    let current = true;
    readWorkerPlan(projectId, appSessionId).then(
      (value) => {
        if (current) setAnswer({ of: appSessionId, value });
      },
      () => {
        if (current) setAnswer({ of: appSessionId, error: true });
      },
    );
    return () => {
      current = false;
      setAnswer({});
    };
  }, [projectId, appSessionId, attempt]);
  return {
    ...(answer.of === appSessionId && answer),
    retry: () => {
      setAttempt((count) => count + 1);
    },
  };
}
