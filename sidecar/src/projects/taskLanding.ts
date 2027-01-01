// Whether a task's work has landed: its pull requests merged into the Project
// branch with their checks passing, and nothing its workers committed left out.

import { canonicalRemoteRepo } from '../pullRequests/prRepo.js';
import { safeGitReadOnly } from './projectProofs.js';
import type { PullRequestPort, PullRequestReading } from './pullRequests.js';
import type { ProjectRecord, ProjectTask, ProjectWorker } from './types.js';

type Finished = ProjectWorker & { branch: string };

const isFinished = (worker: ProjectWorker): worker is Finished =>
  worker.state === 'done' && worker.started === true && worker.branch !== undefined;

/** Tasks whose workers all finished or stopped, so only the merge and the check are left. */
export function deliveredTasks(record: ProjectRecord): ProjectTask[] {
  if (!record.integrationBranch) return [];
  return record.tasks.filter(
    (task) =>
      task.state !== 'done' &&
      // A design waits for the user's approval, which only the lead's resolve rechecks.
      !task.design &&
      task.workers.some(isFinished) &&
      task.workers.every(
        (worker) =>
          (worker.state === 'done' || worker.state === 'stopped') &&
          !worker.pendingStart &&
          !worker.queuedLaunch,
      ),
  );
}

/** Changes whenever the task or its workers did, so a reading of them is not used after. */
export function landingKey(task: ProjectTask): string {
  return JSON.stringify([
    task.id,
    task.taskRevision,
    ...task.workers.map((worker) => [
      worker.id,
      worker.state,
      worker.assignmentId,
      worker.reportedAt,
    ]),
  ]);
}

/** The merged pull request of each worker that opened one. */
export type Landing = { workerId: string; url: string }[];

/** What the task landed with, or undefined while anything of it has not. */
export async function landedPullRequest(
  record: ProjectRecord,
  task: ProjectTask,
  pullRequests: PullRequestPort,
): Promise<Landing | undefined> {
  const branch = record.integrationBranch?.replace(/^refs\/heads\//, '');
  if (!branch) return undefined;
  const workers = task.workers.filter(isFinished);
  const repositories = await repositoriesHolding(record.cwd, branch);
  const merged: { workerId: string; url: string; head: string }[] = [];
  for (const worker of workers) {
    const reading = worker.pullRequestUrl
      ? await pullRequests.view(worker.pullRequestUrl, record.cwd)
      : await findPullRequest(pullRequests, worker.branch, record.cwd, repositories);
    // A reviewer's branch opens none.
    if (reading.status === 'no-pr') continue;
    if (reading.status !== 'ok' || reading.state !== 'MERGED') return undefined;
    // No check at all reads as passed, and says nothing about the work.
    if (!('counts' in reading) || reading.checks !== 'passed' || !reading.counts.passed)
      return undefined;
    if (!('baseRefName' in reading) || reading.baseRefName !== branch) return undefined;
    if (!('headRefOid' in reading) || !reading.headRefOid) return undefined;
    merged.push({ workerId: worker.id, url: reading.url, head: reading.headRefOid });
  }
  if (!merged.length) return undefined;
  const heads = merged.map((pr) => pr.head);
  for (const worker of workers)
    if (!(await allLanded(record.cwd, branch, worker, heads))) return undefined;
  return merged.map(({ workerId, url }) => ({ workerId, url }));
}

/**
 * The repositories the Project branch was pushed to or fetched from, where its
 * pull requests are. With none known, gh is left to pick.
 */
async function repositoriesHolding(cwd: string, branch: string): Promise<(string | undefined)[]> {
  const prefix = 'refs/remotes/';
  const refs = await safeGitReadOnly(cwd, [
    'for-each-ref',
    '--format=%(refname)',
    `${prefix}*/${branch}`,
  ]);
  const found = await Promise.all(
    refs
      .split('\n')
      .filter(Boolean)
      .map(async (ref) => {
        const remote = ref.slice(prefix.length, -(branch.length + 1));
        return canonicalRemoteRepo(await safeGitReadOnly(cwd, ['remote', 'get-url', remote]));
      }),
  );
  const repositories = [...new Set(found.filter((repo) => repo !== undefined))];
  return repositories.length ? repositories : [undefined];
}

async function findPullRequest(
  pullRequests: PullRequestPort,
  branch: string,
  cwd: string,
  repositories: (string | undefined)[],
): Promise<PullRequestReading> {
  for (const repo of repositories) {
    const reading = await pullRequests.view(branch, cwd, false, repo);
    if (reading.status !== 'no-pr') return reading;
  }
  return { status: 'no-pr' };
}

/** Every commit on the worker's branch and checkout is in a merged pull request or the branch. */
async function allLanded(cwd: string, branch: string, worker: Finished, merged: string[]) {
  const succeeds = (dir: string, args: string[]) => safeGitReadOnly(dir, args).catch(() => '');
  const tips = [
    await succeeds(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${worker.branch}`]),
    // The checkout may have moved to another branch, or be gone already.
    worker.worktree ? await succeeds(worker.worktree, ['rev-parse', '--verify', 'HEAD']) : '',
  ].filter(Boolean);
  if (!tips.length) return false;
  for (const tip of tips) {
    if (tip === worker.baseCommit) continue;
    const holding = await succeeds(cwd, [
      'for-each-ref',
      '--contains',
      tip,
      '--format=%(refname)',
      `refs/heads/${branch}`,
      `refs/remotes/*/${branch}`,
    ]);
    if (holding) continue;
    const inPullRequest = await Promise.all(
      merged.map((head) =>
        safeGitReadOnly(cwd, ['merge-base', '--is-ancestor', tip, head]).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (!inPullRequest.includes(true)) return false;
  }
  return true;
}
