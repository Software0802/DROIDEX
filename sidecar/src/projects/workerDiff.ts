import type { ProjectWorkerDiff } from '@droidex/protocol';
import { git } from '../gitWorktrees.js';
import type { ProjectRecord, ProjectWorker } from './types.js';

function worktreeGit(cwd: string, args: string[]) {
  return git(cwd, ['--no-optional-locks', '--git-dir=.git', '--work-tree=.', ...args], 1_000);
}

function commitAt(cwd: string, ref: string) {
  return worktreeGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => '');
}

async function countChangedFiles(diff: ProjectWorkerDiff): Promise<number | undefined> {
  const run = (args: string[]) => worktreeGit(diff.cwd, args);
  try {
    if ('range' in diff) {
      const { base, head } = diff.range;
      const [tracked, untracked] = await Promise.all([
        run(['diff', '--name-only', '-z', base, ...(head ? [head] : []), '--']),
        head ? '' : run(['ls-files', '-z', '--others', '--exclude-standard']),
      ]);
      return new Set([...tracked.split('\0'), ...untracked.split('\0')].filter(Boolean)).size;
    }
    // Preserve the default-branch comparison for Projects without a fork target.
    const [meets, onDefault, head] = await Promise.all([
      run(['merge-base', 'refs/remotes/origin/HEAD', 'HEAD']).catch(() => ''),
      run(['merge-base', '--is-ancestor', diff.since, 'refs/remotes/origin/HEAD']).then(
        () => true,
        () => false,
      ),
      run(['rev-parse', 'HEAD']),
    ]);
    const since = meets && onDefault && meets !== head ? meets : diff.since;
    const [tracked, untracked] = await Promise.all([
      run(['diff', '--name-only', '--no-renames', since, '--']),
      run(['ls-files', '--others', '--exclude-standard']),
    ]);
    return new Set([...tracked.split('\n'), ...untracked.split('\n')].filter(Boolean)).size;
  } catch {
    return undefined;
  }
}

export async function workerDiff(
  { cwd, integrationBranch }: Pick<ProjectRecord, 'cwd' | 'integrationBranch'>,
  { worktree, baseCommit, changeCommits, cleanup }: ProjectWorker,
): Promise<{ diff: ProjectWorkerDiff | null; commits?: ProjectWorker['changeCommits'] }> {
  if (!worktree || !baseCommit) return { diff: null };
  const projectBranch = `refs/heads/${integrationBranch ?? ''}`;
  const fork = integrationBranch
    ? await commitAt(cwd, `refs/remotes/fork/${integrationBranch}`)
    : '';
  if (!fork && !changeCommits) return { diff: { cwd: worktree, since: baseCommit } };

  const saved = cleanup?.state === 'removed' || cleanup?.state === 'removing';
  const head =
    saved && changeCommits?.head === cleanup.head ? '' : await commitAt(worktree, 'HEAD');
  if (!head) {
    if (!changeCommits || (saved && cleanup.head !== changeCommits.head)) return { diff: null };
    const available = await Promise.all([
      commitAt(cwd, changeCommits.base),
      commitAt(cwd, changeCommits.head),
    ]);
    return { diff: available.every(Boolean) ? { cwd, range: changeCommits } : null };
  }

  const local = await commitAt(cwd, projectBranch);
  const base = await latestTargetBase(worktree, baseCommit, head, [fork, local].filter(Boolean));
  const commits = base !== head ? { base, head } : undefined;
  // A merged worker still owns the commits previously observed at this exact tip.
  const from = base === head && changeCommits?.head === head ? changeCommits.base : base;
  if (!(await commitAt(worktree, from))) return { diff: null };
  return { diff: { cwd: worktree, range: { base: from } }, commits };
}

async function latestTargetBase(worktree: string, floor: string, head: string, targets: string[]) {
  if (!targets.length) return floor;
  const run = (args: string[]) => worktreeGit(worktree, args);
  // The local integration branch may already include work the fork has yet to receive, or lag it.
  const common = await run(['merge-base', head, ...targets]).catch(() => '');
  if (!common || common === floor) return floor;
  return run(['merge-base', '--is-ancestor', floor, common]).then(
    () => common,
    () => floor,
  );
}

export async function measureWorkerChanges(record: ProjectRecord, worker: ProjectWorker) {
  const { diff, commits } = await workerDiff(record, worker);
  return {
    commits,
    count: diff ? await countChangedFiles(diff) : undefined,
    legacy: diff !== null && 'since' in diff,
  };
}
