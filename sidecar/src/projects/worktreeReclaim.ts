/**
 * Whether a finished worker's checkout can go: its commits are in the branch the
 * Project merges into, nothing in it would be lost and nothing else leans on it.
 * The removal itself is the app's ordinary finished-worktree cleanup.
 */
import { execFile } from 'node:child_process';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';

// The same rules for what a worktree may lose as the app's manual cleanup.
import { finishedWorktree, worktrees } from '../../../electron/gitWorktrees.cjs';
import { git } from '../gitWorktrees.js';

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
  if (!changes.length || !changes.every((line) => /^D /.test(line.trimStart()))) return;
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
