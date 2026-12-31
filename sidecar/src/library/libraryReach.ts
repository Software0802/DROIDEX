import type { MemoryEntry } from '@droidex/protocol';

/** What one chat's Library tools see. Asked again at each call, so a taken grant ends at once. */
export interface LibraryReach {
  /** The Projects whose files and team memory it reads. */
  projectIds: readonly string[];
  /** The Project it works in, the only one whose entries it changes. */
  project?: { id: string; title: string };
  /** The Bot it is, which alone reads what that Bot saved. */
  botId?: string;
  /** Whether it reads files that belong to no Project and no Bot. */
  unowned: boolean;
  /** Whether it reads the user's own preferences. */
  personalMemory: boolean;
  /** Whether it reads what chats in its folder noted. */
  workspaceMemory: boolean;
}

const OWNED_BY_PROJECTS = 'IN (SELECT value FROM json_each(?))';

/**
 * The condition on `artifacts a` that keeps a search to what the chat may read.
 * An upload or an image found on disk, whose chat is not known yet, may be a
 * Project's, so it waits for its owner.
 */
export function reachableArtifacts(reach: LibraryReach): { sql: string; params: string[] } {
  return {
    sql: `CASE
      WHEN a.project_id IS NOT NULL THEN a.project_id ${OWNED_BY_PROJECTS}
      WHEN a.bot_id IS NOT NULL THEN a.bot_id = ?
      ELSE ${reach.unowned ? '1' : '0'} AND (a.app_session_id IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM artifact_tags t
        WHERE t.artifact_id = a.id AND t.tag_lower IN ('attachment', 'image')))
      END`,
    params: [JSON.stringify(reach.projectIds), reach.botId ?? ''],
  };
}

/** An entry with a Project's name and no id is some Project's, not everyone's. */
export const isProjectEntry = ({ scope, projectId, projectTitle }: MemoryEntry): boolean =>
  scope === 'team' && (projectId ?? projectTitle) !== undefined;

/**
 * The condition on `memories m` that leaves out the team memory of every other Project.
 */
export function reachableTeamMemory(projectIds: readonly string[]) {
  return {
    sql: `(m.scope != 'team' OR (m.project_id IS NULL AND m.project_title IS NULL)
      OR m.project_id ${OWNED_BY_PROJECTS})`,
    params: [JSON.stringify(projectIds)],
  };
}
