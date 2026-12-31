/**
 * Whether a finished worker's checkout can go: its commits are in the branch the
 * Project merges into, nothing in it would be lost and nothing else leans on it.
 * The removal itself is the app's ordinary finished-worktree cleanup.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';

// The same rules for what a worktree may lose as the app's manual cleanup.
import { finishedWorktree, worktrees } from '../../../electron/gitWorktrees.cjs';
import { git } from '../gitWorktrees.js';
import { mergeTargetRef } from './projectEvidence.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectWorker, WorkerCleanup } from './types.js';

const execFileAsync = promisify(execFile);

export type ReclaimVerdict = { keep: string } | { head: string };

export interface ReclaimCandidate {
  /** A checkout of the repository that stays, where Git commands run. */
  repo: string;
  worktree: string;
  branch: string;
  /** Refs whose history the work may have merged into; absent ones are skipped. */
  targets: readonly string[];
}

export async function inspectForReclaim(candidate: ReclaimCandidate): Promise<ReclaimVerdict> {
  const { repo, worktree, branch, targets } = candidate;
  const path = await realpath(worktree);
  // Without its own Git link, commands here would answer for the repository around it.
  if (!(await isOwnCheckout(path)))
    return { keep: 'A removal stopped partway. Delete the folder once you have looked at it.' };
  const checkouts = await listCheckouts(repo);
  const own = checkouts.find((checkout) => checkout.path === path);
  if (!own) return { keep: 'Git no longer lists it as a worktree.' };
  if (own.entry.branch !== branch) return { keep: `It is no longer on ${branch}.` };
  const { keep } = await finishedWorktree(own.entry);
  if (keep) return { keep };

  const head = await git(path, ['rev-parse', 'HEAD']);
  if (!(await isMerged(repo, head, targets)))
    return { keep: 'Its commits are not all merged into the Project branch yet.' };

  for (const other of checkouts) {
    if (other.path !== path && (await linksInto(other.path, path)))
      return { keep: `The checkout at ${other.path} links into it.` };
  }
  if (await processWorksIn(path)) return { keep: 'A process is working in it.' };
  return { head };
}

async function isOwnCheckout(path: string): Promise<boolean> {
  const top = await git(path, ['rev-parse', '--show-toplevel']).catch(() => '');
  return top !== '' && (await realpath(top)) === path;
}

/**
 * Puts back tracked files a removal had already deleted when it was stopped, so
 * the checkout can be judged again. Anything changed or added is left alone.
 */
export async function restoreInterrupted(worktree: string, head: string): Promise<void> {
  const path = await realpath(worktree);
  if (!(await isOwnCheckout(path)) || (await git(path, ['rev-parse', 'HEAD'])) !== head) return;
  const changes = (await git(path, ['status', '--porcelain', '--untracked-files=normal']))
    .split('\n')
    .filter(Boolean);
  // Unstaged deletions only, which is what an unfinished removal leaves.
  if (!changes.length || !changes.every((line) => line.trimStart().startsWith('D '))) return;
  await git(path, ['checkout', '--', '.']);
}

export async function fetchTarget(repo: string, branch: string): Promise<void> {
  // Offline, or before the branch is first pushed, the local branch still answers.
  await git(repo, [
    'fetch',
    '--quiet',
    'origin',
    `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
  ]).catch(() => undefined);
}

/** Deletes the branch only while it still names the commit that was checked. */
export async function deleteReclaimedBranch(
  repo: string,
  branch: string,
  head: string,
): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const checkouts = await listCheckouts(repo);
  // Without a listing there is no telling whether the branch is checked out.
  if (!checkouts.length || checkouts.some(({ entry }) => entry.branch === branch)) return;
  if (!(await git(repo, ['for-each-ref', '--format=%(objectname)', ref]))) return;
  await git(repo, ['update-ref', '-d', ref, head]);
}

/** What removing the folder gives back. Links are counted as links, never followed. */
export async function folderBytes(path: string): Promise<number> {
  const info = await lstat(path).catch(() => undefined);
  if (!info) return 0;
  let bytes = info.blocks ? info.blocks * 512 : info.size;
  if (!info.isDirectory()) return bytes;
  const names = await readdir(path);
  for (const name of names) bytes += await folderBytes(join(path, name));
  return bytes;
}

async function listCheckouts(repo: string) {
  const entries = await worktrees(repo, { live: true });
  return Promise.all(
    entries.map(async (entry) => ({
      entry,
      path: await realpath(entry.path).catch(() => entry.path),
    })),
  );
}

/** In a target's history, or squashed or rebased into it: merging it again changes nothing. */
async function isMerged(repo: string, head: string, targets: readonly string[]): Promise<boolean> {
  for (const target of targets) {
    const tip = await git(repo, ['rev-parse', '--verify', '--quiet', `${target}^{commit}`]).catch(
      () => '',
    );
    if (!tip) continue;
    const succeeds = (args: string[]) =>
      git(repo, args).then(
        () => true,
        () => false,
      );
    if (await succeeds(['merge-base', '--is-ancestor', head, tip])) return true;
    try {
      const [merged, current, base] = await Promise.all([
        git(repo, ['merge-tree', '--write-tree', tip, head]),
        git(repo, ['rev-parse', `${tip}^{tree}`]),
        git(repo, ['merge-base', tip, head]),
      ]);
      // A branch whose commits cancel out would pass without ever having merged.
      const [ours, started] = await Promise.all(
        [head, base].map((commit) => git(repo, ['rev-parse', `${commit}^{tree}`])),
      );
      if (merged === current && ours !== started) return true;
    } catch {
      // A conflict means the target does not already hold these changes.
    }
  }
  return false;
}

/** How deep a repository keeps package folders, as in `packages/x/node_modules`. */
const LINK_SEARCH_DEPTH = 3;

/** Whether another checkout borrows files from `target`, as by a linked node_modules. */
async function linksInto(folder: string, target: string, depth = 0): Promise<boolean> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) {
      const resolved = await realpath(path).catch(() => '');
      if (resolved === target || resolved.startsWith(`${target}${sep}`)) return true;
    } else if (entry.isDirectory() && entry.name !== '.git' && entry.name !== '.worktrees') {
      // Inside node_modules only the packages and their scopes can be links.
      const inPackages = folder.endsWith(`${sep}node_modules`);
      if (inPackages && !entry.name.startsWith('@') && entry.name !== '.bin') continue;
      if (depth < LINK_SEARCH_DEPTH || entry.name === 'node_modules' || inPackages) {
        if (await linksInto(path, target, depth + 1)) return true;
      }
    }
  }
  return false;
}

/** Whether any process has its working folder inside. Unknown counts as yes. */
async function processWorksIn(folder: string): Promise<boolean> {
  // Windows refuses to remove a folder a process holds, so Git's own removal covers it.
  if (process.platform === 'win32') return false;
  let listing: string;
  try {
    listing = (await execFileAsync('lsof', ['-a', '-d', 'cwd', '-Fn'], { timeout: 5_000 })).stdout;
  } catch (error) {
    // lsof exits 1 when it could not read some process, after listing the rest.
    const stdout =
      error instanceof Error && 'stdout' in error && typeof error.stdout === 'string'
        ? error.stdout
        : '';
    if (!stdout) return true;
    listing = stdout;
  }
  return listing
    .split('\n')
    .some((line) => line === `n${folder}` || line.startsWith(`n${folder}${sep}`));
}

/** Whether the user's standing words forbid reaching a remote for this Project. */
export function restrictsNetwork(projects: ProjectService, projectId: string): boolean {
  return projects
    .activeRestrictions(projectId)
    .some(
      (rule) =>
        rule.kind === 'no-network' ||
        rule.kind === 'local-only' ||
        rule.kind === 'ambiguous-restriction',
    );
}

export interface ReclaimHost {
  projects: ProjectService;
  removeProjectWorktree(cwd: string, root: string): Promise<unknown>;
  /** Resolves once any update of the checkout at `cwd` has finished. */
  checkoutSettled(cwd: string): Promise<unknown>;
  /** Holds off a restart of the worker until released; undefined while one runs. */
  claimWorker(projectId: string, workerId: string): (() => void) | undefined;
  isClosed(): boolean;
}

/** Removes the checkouts of finished tasks whose work has merged, one Project at a time. */
export class MergedWorktreeCleanup {
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly host: ReclaimHost) {}

  /**
   * A look that kept a checkout is repeated only when `again`: when a merge may
   * since have happened.
   */
  reclaim(projectId: string, again: boolean): void {
    const earlier = this.running.get(projectId) ?? Promise.resolve();
    const next = earlier
      .then(() => this.reclaimFinished(projectId, again))
      .catch((error: unknown) => {
        console.warn('Could not clean up merged Project worktrees:', error);
      });
    this.running.set(projectId, next);
  }

  /** Resolves once the cleanup asked for so far has settled. */
  async settled(projectId: string): Promise<void> {
    await this.running.get(projectId);
  }

  private reclaimable(projectId: string, again: boolean) {
    const record = this.host.projects.find(projectId);
    if (!record || record.archivedAt !== undefined || record.autoCleanup === false) return [];
    const branches = `thread/project-${projectId.slice(0, 8)}-`;
    return record.tasks
      .filter((task) => task.state === 'done')
      .flatMap((task) =>
        task.workers
          .filter(
            (worker) =>
              worker.state === 'done' &&
              !worker.pendingStart &&
              !worker.queuedLaunch &&
              !!worker.worktree &&
              // Only branches DROIDEX cut for this Project.
              !!worker.branch?.startsWith(branches) &&
              worker.cleanup?.state !== 'removed' &&
              (again || worker.cleanup?.state !== 'kept'),
          )
          .map((worker) => ({ taskId: task.id, worker })),
      );
  }

  private async reclaimFinished(projectId: string, again: boolean): Promise<void> {
    if (this.host.isClosed() || !this.reclaimable(projectId, again).length) return;
    const record = this.host.projects.find(projectId);
    if (!record) return;
    const branch = record.integrationBranch;
    // A merge made on the forge shows here only once it is fetched. Only the
    // remote ref moves: the lead's own checkout is not the sweep's to change.
    if (again && branch && !restrictsNetwork(this.host.projects, projectId)) {
      await this.host.checkoutSettled(record.cwd);
      await fetchTarget(record.cwd, branch);
    }
    const target = await mergeTargetRef(record);
    const targets = [target, ...(branch ? [`refs/remotes/origin/${branch}`] : [])];
    for (const { taskId, worker } of this.reclaimable(projectId, again)) {
      // A restart of this worker waits its turn, and so does this.
      const release = this.host.claimWorker(projectId, worker.id);
      if (!release) continue;
      try {
        await this.reclaimWorktree(projectId, record.cwd, targets, worker);
      } catch (error) {
        console.warn(`Could not clean up ${taskId}/${worker.id}'s worktree:`, error);
      } finally {
        release();
      }
    }
  }

  private async reclaimWorktree(
    projectId: string,
    repo: string,
    targets: string[],
    worker: ProjectWorker,
  ): Promise<void> {
    const { worktree, branch, cleanup } = worker;
    if (!worktree || !branch) return;
    const save = (next: WorkerCleanup) =>
      this.host.projects.setWorkerCleanup(projectId, worker, next);
    const forbidden = () =>
      this.host.isClosed() ||
      this.host.projects.find(projectId)?.autoCleanup === false ||
      this.host.projects.unsavedRestrictionHold(projectId) !== undefined ||
      this.host.projects
        .activeRestrictions(projectId)
        .some((rule) => rule.kind === 'no-delete' || rule.kind === 'ambiguous-restriction');
    const finish = async (head: string, bytes: number) => {
      await deleteReclaimedBranch(repo, branch, head);
      await save({ state: 'removed', head, bytes, at: Date.now() });
    };
    if (!existsSync(worktree)) {
      // Only a removal this started is finished here; a folder someone else
      // removed leaves its branch as they left it.
      if (cleanup?.state === 'removing') await finish(cleanup.head, cleanup.bytes);
      return;
    }
    if (forbidden()) {
      await save({ state: 'kept', reason: 'You asked that nothing be deleted.' });
      return;
    }
    if (cleanup?.state === 'removing') await restoreInterrupted(worktree, cleanup.head);
    const verdict = await inspectForReclaim({ repo, worktree, branch, targets });
    if ('keep' in verdict) {
      await save({ state: 'kept', reason: verdict.keep });
      return;
    }
    const bytes = await folderBytes(worktree);
    if (!(await save({ state: 'removing', head: verdict.head, bytes })) || forbidden()) return;
    await this.host.removeProjectWorktree(worktree, repo);
    if (existsSync(worktree)) {
      await save({ state: 'kept', reason: 'A chat or process is using it, or it just changed.' });
      return;
    }
    await finish(verdict.head, bytes);
  }
}
