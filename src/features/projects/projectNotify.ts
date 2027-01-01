import type { ProjectNotify, ProjectView } from '@droidex/protocol';
import { knownProjects, type ProjectsSnapshot } from './client';
import { projectChatIds } from './projectActivity';

/** What the Project a chat belongs to notifies about. Unset for every update, and outside Projects. */
export const projectNotifyOf = (appSessionId: string): ProjectNotify | undefined =>
  knownProjects().projects.find(
    (project) => project.notify && projectChatIds(project).includes(appSessionId),
  )?.notify;

export interface ProjectNews {
  leadId: string;
  title: string;
  body: string;
}

function newsOf(project: ProjectView): { key: string; body: string }[] {
  // A gate holding a worker's own prompt is announced with that prompt, and
  // the lead's own failure with its failed turn.
  const waiting = project.waiting
    .filter((item) => !item.request && (item.kind !== 'failure' || item.workerId))
    .map((item) => ({
      key: item.id,
      // A gate's words hold its command, which must not reach a lock screen.
      body: item.kind === 'gate' ? 'Needs your approval.' : item.text.slice(0, 160),
    }));
  if (project.notify !== 'done') return waiting;
  const done = project.tasks
    .filter((task) => task.state === 'done' && !task.cancelled)
    .map((task) => ({ key: task.id, body: `${task.title} is done.` }));
  return [...waiting, ...done];
}

/**
 * For a Project that keeps quiet about its lead's replies, what it still says:
 * each new thing waiting on the user, and each task newly done if asked for.
 */
export function projectNewsReader(): (snapshot: ProjectsSnapshot) => ProjectNews[] {
  const seen = new Map<string, Set<string>>();
  return ({ loaded, projects }) => {
    if (!loaded) return [];
    return projects.flatMap((project) => {
      const known = seen.get(project.id);
      // Everything is noted, so choosing to hear it later does not replay it.
      const all = newsOf({ ...project, notify: 'done' });
      seen.set(project.id, new Set(all.map(({ key }) => key)));
      const leadId = project.lead.appSessionId;
      if (!known || !leadId || !project.notify || project.notify === 'off') return [];
      return newsOf(project)
        .filter(({ key }) => !known.has(key))
        .map(({ body }) => ({ leadId, title: project.name, body }));
    });
  };
}
