import type { ProjectContext, ProjectView } from '@droidex/protocol';
import { readProjectContext } from './projectCommands';
import { useProjectRead, type ProjectRead } from './useProjectRead';

export type ContextRead = ProjectRead<ProjectContext>;

/** Where a task's start is heavy enough to say so. Nothing is cut. */
export const CONTEXT_BUDGET = 20_000;

export const ESTIMATE_NOTE =
  "An estimate of what this project adds. The agent's own instructions and the repository's AGENTS.md are not counted.";

/** A token count as a row shows it: 320, 1.5k. */
export function tokenCount(tokens: number): string {
  return tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(1)}k`;
}

// Never answers, so the last value read stays.
const notNow = () => new Promise<ProjectContext>(() => undefined);

/** The panel's one read of it. It stays through views that do not show it, so
    coming back draws the rows at once and focus finds the one it left. */
export function useProjectContext(project: ProjectView, wanted: boolean) {
  return useProjectRead(project.id, project.updatedAt, wanted ? readProjectContext : notNow);
}
