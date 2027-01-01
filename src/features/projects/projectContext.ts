import type { ProjectContext, ProjectView } from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { toast } from '../../lib/toast';
import { changeProjectContext, readProjectContext } from './projectCommands';
import { useProjectRead, type ProjectRead } from './useProjectRead';

export type ContextRead = ProjectRead<ProjectContext>;

/** Where a task's start is heavy enough to say so. Nothing is cut. */
export const CONTEXT_BUDGET = 20_000;

export const ESTIMATE_NOTE =
  "An estimate of what this project adds. The agent's own instructions and the repository's AGENTS.md are not counted.";

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** A token count as a row shows it: 320, 1.5k, 12k. */
export function tokenCount(tokens: number): string {
  return compact.format(tokens).toLowerCase();
}

/** When a note was written: how long ago today, and by the day's name after. */
export function noteTime(at: number): string {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  return new Date(at).toDateString() === yesterday.toDateString()
    ? 'Yesterday'
    : formatRelativeTime(at);
}

export function pinNote(
  projectId: string,
  context: ContextRead,
  path: string,
  pinned: boolean,
): void {
  changeProjectContext(projectId, { kind: 'pin', path, pinned }).then(
    context.retry,
    (error: unknown) => {
      toast.error(
        `Couldn't ${pinned ? 'pin' : 'unpin'} it: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );
}

// Never answers, so the last value read stays.
const notNow = () => new Promise<ProjectContext>(() => undefined);

/** The panel's one read of it. It stays through views that do not show it, so
    coming back draws the rows at once and focus finds the one it left. */
export function useProjectContext(project: ProjectView, wanted: boolean) {
  return useProjectRead(project.id, project.updatedAt, wanted ? readProjectContext : notNow);
}
