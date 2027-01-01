import { git } from '../gitWorktrees.js';
import { canonicalRemoteRepo } from '../pullRequests/prRepo.js';
import type { ProjectPrWatch } from '../pullRequests/PrWatchService.js';
import type { ProjectService } from './ProjectService.js';

export function projectPrContinuation(projects: ProjectService, isClosed: () => boolean) {
  function worker(appSessionId: string, binding: ProjectPrWatch) {
    const record = projects.find(binding.projectId);
    const task = record?.tasks.find((entry) => entry.id === binding.taskId);
    const member = task?.workers.find((entry) => entry.id === binding.workerId);
    if (
      isClosed() ||
      !record ||
      record.archivedAt !== undefined ||
      !task ||
      task.cancelled ||
      task.state === 'done' ||
      (member?.state !== 'working' &&
        !(member?.state === 'waiting on you' && member.resumeState === 'working')) ||
      member.appSessionId !== appSessionId ||
      member.assignmentId !== binding.assignmentId ||
      member.branch !== binding.branch
    )
      return undefined;
    return member;
  }

  return {
    current: (appSessionId: string, binding: ProjectPrWatch) => !!worker(appSessionId, binding),
    head: async (appSessionId: string, binding: ProjectPrWatch, head: string) => {
      const worktree = worker(appSessionId, binding)?.worktree;
      if (!worktree) return false;
      try {
        const branch = (await git(worktree, ['branch', '--show-current'])).trim();
        const actual = (await git(worktree, ['rev-parse', 'HEAD'])).trim();
        const remotes = (await git(worktree, ['remote'])).trim().split('\n').filter(Boolean);
        const repositories = await Promise.all(
          remotes.map(async (remote) =>
            canonicalRemoteRepo(await git(worktree, ['remote', 'get-url', remote])),
          ),
        );
        return (
          worker(appSessionId, binding)?.worktree === worktree &&
          branch === binding.branch &&
          actual === head &&
          !!binding.headRepo &&
          repositories.includes(binding.headRepo)
        );
      } catch {
        return false;
      }
    },
  };
}
