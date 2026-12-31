import type { ProjectContext, ProjectView } from '@droidex/protocol';
import { readProjectContext } from './projectCommands';
import { useProjectRead } from './useProjectRead';

/** Where a task's start is heavy enough to say so. Nothing is cut. */
export const CONTEXT_BUDGET = 20_000;

export const ESTIMATE_NOTE =
  "An estimate of what this project adds. The agent's own instructions and the repository's AGENTS.md are not counted.";

/** A token count as a row shows it: 320, 1.5k. */
export function tokenCount(tokens: number): string {
  return tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(1)}k`;
}

export function useProjectContext(project: ProjectView) {
  return useProjectRead<ProjectContext>(project.id, project.updatedAt, readProjectContext);
}
