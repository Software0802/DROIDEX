import { useEffect, useMemo, useState } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { isPlanUpdate, PlanList } from '../../components/transcript/TurnSteps';
import { Button } from '../../components/ui/Button';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { createIncrementalTranscriptFilter } from '../../lib/incrementalTranscriptFilter';
import { activeTodoIndex, parseTodos } from '../../lib/tools';
import { PanelSection, PanelText } from './PanelSection';
import { readWorkerPlan } from './projectCommands';

const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];

/** A worker's to-do list, kept in view after it is done. Key it by the chat. */
export function WorkerSteps({
  projectId,
  appSessionId,
  live,
}: {
  projectId: string;
  appSessionId: string;
  live: boolean;
}) {
  const selectLatest = useMemo(() => latestPlanSelector(appSessionId), [appSessionId]);
  const latest = useStoreSelector(selectLatest);
  const loaded = useStoreSelector((state) => state.historyLoaded[appSessionId] ?? false);
  const failed = useStoreSelector(
    (state) => state.sessionRestore[appSessionId]?.status === 'failed',
  );
  // The window holds the newest page of history, so a list it lacks may be older.
  const older = useStoreSelector((state) => Boolean(state.historyCursor[appSessionId]));
  const stored = useStoredPlan(projectId, appSessionId, !latest && loaded && older);

  const steps = useMemo(
    () => parseTodos(latest ? latest.toolArgs : { todos: stored.value ?? '' }),
    [latest, stored.value],
  );
  const known = latest !== undefined || (loaded && (!older || stored.value !== undefined));

  // The conversation below says why it could not load.
  if (!known && failed) return null;

  let body = <PanelText muted>{known ? 'No steps yet' : 'Loading…'}</PanelText>;
  if (steps.length > 0) {
    const working = live && steps.some((step) => step.status !== 'completed');
    body = (
      <div data-testid="worker-steps" className="-mx-1">
        <PlanList steps={steps} activeIndex={working ? activeTodoIndex(steps) : -1} />
      </div>
    );
  } else if (stored.error) {
    body = (
      <div role="alert" className="flex items-center justify-between gap-2 px-3 py-1">
        <span className="text-body text-muted">Couldn&apos;t load the list</span>
        <Button size="sm" variant="ghost" onClick={stored.retry}>
          Retry
        </Button>
      </div>
    );
  }
  return <PanelSection title="Todo list">{body}</PanelSection>;
}

function latestPlanSelector(appSessionId: string) {
  const filter = createIncrementalTranscriptFilter();
  return (state: Pick<AppState, 'transcripts' | 'transcriptMutations'>) =>
    filter({
      conversationKey: appSessionId,
      source: state.transcripts[appSessionId] ?? EMPTY_TRANSCRIPT,
      mutation: state.transcriptMutations[appSessionId],
      includes: isPlanUpdate,
    }).at(-1);
}

// Asked again each time the window turns out not to hold the list, so an
// answer from before a newer one never comes back.
function useStoredPlan(projectId: string, appSessionId: string, wanted: boolean) {
  const [answer, setAnswer] = useState<{ value?: string | null; error?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    readWorkerPlan(projectId, appSessionId).then(
      (value) => {
        if (current) setAnswer({ value });
      },
      () => {
        if (current) setAnswer({ error: true });
      },
    );
    return () => {
      current = false;
      setAnswer({});
    };
  }, [projectId, appSessionId, wanted, attempt]);
  return {
    ...answer,
    retry: () => {
      setAttempt((count) => count + 1);
    },
  };
}
