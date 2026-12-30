import type { AutomationRun } from '@droidex/protocol';

// Action toasts stay visible long enough to notice while typing and reach via ⌥T.
export const MANUAL_RUN_READY_TOAST_TTL_MS = 8_000;

export interface PendingManualRun {
  readonly runId: string;
  readonly fallbackTitle: string;
}

export type ManualRunOutcome =
  | {
      readonly kind: 'open';
      readonly runId: string;
      readonly appSessionId: string;
    }
  | {
      readonly kind: 'notify-ready';
      readonly runId: string;
      readonly appSessionId: string;
      readonly message: string;
    }
  | {
      readonly kind: 'error';
      readonly runId: string;
      readonly message: string;
    };

export interface ManualRunResolution {
  readonly remaining: readonly PendingManualRun[];
  readonly settledRunIds: readonly string[];
  readonly outcomes: readonly ManualRunOutcome[];
}

export function trackManualRun(
  pending: readonly PendingManualRun[],
  next: PendingManualRun,
  settledRunIds: ReadonlySet<string>,
): readonly PendingManualRun[] {
  if (settledRunIds.has(next.runId)) return pending;
  if (pending.some((entry) => entry.runId === next.runId)) return pending;
  return [...pending, next];
}

export function isManualRunSettled(run: AutomationRun | undefined): boolean {
  if (!run) return false;
  return run.status === 'failed' || run.appSessionId !== null || run.status === 'completed';
}

export function formatManualRunStartedMessage(title: string): string {
  const trimmed = title.trim();
  return trimmed ? `Started ${trimmed}` : 'Automation started';
}

export function formatManualRunFailureMessage(error: string | null, title: string): string {
  const trimmedError = error?.trim();
  if (trimmedError) return trimmedError;
  const trimmedTitle = title.trim().replace(/\.+$/, '');
  return trimmedTitle ? `Could not start ${trimmedTitle}.` : 'The automation could not start.';
}

/**
 * Resolves manually triggered runs against the latest snapshot.
 * While the editor drawer is open, ready runs produce a toast with an Open
 * action instead of navigating away and discarding unsaved edits.
 */
export function resolvePendingManualRuns(
  pending: readonly PendingManualRun[],
  runs: readonly AutomationRun[],
  options: {
    readonly editorOpen: boolean;
    readonly settledRunIds: ReadonlySet<string>;
  },
): ManualRunResolution {
  if (pending.length === 0) {
    return { remaining: pending, settledRunIds: [], outcomes: [] };
  }

  const runsById = new Map<string, AutomationRun>();
  for (const run of runs) runsById.set(run.id, run);

  const remaining: PendingManualRun[] = [];
  const settledRunIds: string[] = [];
  const outcomes: ManualRunOutcome[] = [];
  let openedSession = false;

  for (const entry of pending) {
    if (options.settledRunIds.has(entry.runId)) continue;
    const run = runsById.get(entry.runId);
    if (!run) {
      remaining.push(entry);
      continue;
    }

    const title = run.automation.title.trim() || entry.fallbackTitle.trim();

    if (run.status === 'failed') {
      settledRunIds.push(entry.runId);
      outcomes.push({
        kind: 'error',
        runId: entry.runId,
        message: formatManualRunFailureMessage(run.error, title),
      });
      continue;
    }

    if (run.appSessionId) {
      settledRunIds.push(entry.runId);
      if (!options.editorOpen && !openedSession) {
        openedSession = true;
        outcomes.push({
          kind: 'open',
          runId: entry.runId,
          appSessionId: run.appSessionId,
        });
      } else {
        outcomes.push({
          kind: 'notify-ready',
          runId: entry.runId,
          appSessionId: run.appSessionId,
          message: formatManualRunStartedMessage(title),
        });
      }
      continue;
    }

    if (run.status === 'completed') {
      settledRunIds.push(entry.runId);
      continue;
    }

    remaining.push(entry);
  }

  return {
    remaining: remaining.length === pending.length ? pending : remaining,
    settledRunIds,
    outcomes,
  };
}
