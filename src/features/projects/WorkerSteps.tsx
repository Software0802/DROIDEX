import { useLayoutEffect, useRef } from 'react';
import { PlanList } from '../../components/transcript/TurnSteps';
import { Button } from '../../components/ui/Button';
import { ScrollEdgeFade } from '../../components/ui/ScrollEdgeFade';
import { useStoreSelector } from '../../hooks/useStore';
import type { TodoItem } from '../../lib/tools';
import { PanelSection, PanelText } from './PanelSection';
import { currentStep, useWorkerPlan } from './useWorkerPlan';

/** A worker's to-do list, kept in view after it is done. Key it by the chat. */
export function WorkerSteps({
  projectId,
  appSessionId,
  live,
  hovering = false,
}: {
  projectId: string;
  appSessionId: string;
  live: boolean;
  /** Shown in a hover card, which takes no clicks or scrolling. */
  hovering?: boolean;
}) {
  const plan = useWorkerPlan(projectId, appSessionId);
  const { steps } = plan;
  const historyFailed = useStoreSelector(
    (state) => state.sessionRestore[appSessionId]?.status === 'failed',
  );

  // The conversation below says why it could not load.
  if (!plan.known && historyFailed && !hovering) return null;

  let body = <PanelText muted>{plan.known ? 'No steps yet' : 'Loading…'}</PanelText>;
  if (steps.length > 0) {
    const activeIndex = live ? currentStep(steps) : -1;
    body = hovering ? (
      <StepsInView steps={steps} activeIndex={activeIndex} />
    ) : (
      <div data-testid="worker-steps" className="-mx-1">
        <PlanList steps={steps} activeIndex={activeIndex} />
      </div>
    );
  } else if (plan.failed) {
    body = (
      <div role="alert" className="flex items-center justify-between gap-2 px-3 py-1">
        <span className="text-body text-muted">Couldn&apos;t load the list</span>
        {!hovering && (
          <Button size="sm" variant="ghost" onClick={plan.retry}>
            Retry
          </Button>
        )}
      </div>
    );
  }
  return <PanelSection title="Todo list">{body}</PanelSection>;
}

/* A list as tall as a hover card may be, opened at the step it has got to,
   and faded where more steps lie past the edge. */
function StepsInView({ steps, activeIndex }: { steps: readonly TodoItem[]; activeIndex: number }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const reached = currentStep(steps);
  useLayoutEffect(() => {
    const box = scrollRef.current;
    const step = box?.querySelectorAll('li').item(reached);
    if (box && step) box.scrollTop = step.offsetTop - (box.clientHeight - step.offsetHeight) / 2;
  }, [steps, reached]);
  return (
    <div className="relative -mx-1">
      <div ref={scrollRef} className="relative max-h-64 overflow-hidden">
        <PlanList steps={steps} activeIndex={activeIndex} />
      </div>
      <ScrollEdgeFade scrollRef={scrollRef} color="var(--raised)" size="0.75rem" />
    </div>
  );
}
