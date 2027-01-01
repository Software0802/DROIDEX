import { git } from '../gitWorktrees.js';
import { canonicalRemoteRepo } from '../pullRequests/prRepo.js';
import {
  branchHasPullRequest,
  headRef,
  remoteHeads,
  type CleanupLanding,
  type CleanupTarget,
} from './cleanupLanding.js';
import type { ProjectWorker } from './types.js';

export type RemoteCleanup = NonNullable<ProjectWorker['remoteCleanup']>;

async function verifyDestination(cwd: string, target: CleanupTarget) {
  const [fetch, push] = await Promise.all(
    [[], ['--push']].map((flags) =>
      git(cwd, ['remote', 'get-url', '--all', ...flags, target.remote]),
    ),
  );
  return [fetch, push].every(
    (url) => !url.includes('\n') && canonicalRemoteRepo(url) === target.repository,
  );
}

function pushRef(cwd: string, target: CleanupTarget, ref: string, expected: string, next: string) {
  return git(cwd, [
    '-c',
    `remote.${target.remote}.mirror=false`,
    'push',
    '--no-follow-tags',
    '--recurse-submodules=no',
    `--force-with-lease=${ref}:${expected}`,
    '--',
    target.remote,
    `${next}:${ref}`,
  ]);
}

export async function restoreRemoteBranch(
  cwd: string,
  target: CleanupTarget,
  attempt: RemoteCleanup,
  reason: string,
  requireNetwork: () => void,
): Promise<RemoteCleanup> {
  const { branch, head } = attempt;
  const ref = headRef(branch);
  try {
    if (target.repository !== attempt.repository || !(await verifyDestination(cwd, target)))
      throw new Error('The push destination changed.');
    const tip = (await remoteHeads(cwd, target.remote, [branch])).get(ref);
    if (tip && tip !== head)
      return {
        ...attempt,
        state: 'kept',
        reason: `${reason} The branch now points to a different commit.`,
      };
    if (!tip) {
      requireNetwork();
      // A branch recreated by another push is left alone, even when it could fast-forward.
      await pushRef(cwd, target, ref, '', head);
    }
    return { ...attempt, state: 'restored', reason };
  } catch {
    return { ...attempt, reason };
  }
}

export async function deleteMergedRemoteBranch(
  cwd: string,
  target: CleanupTarget,
  landing: Extract<CleanupLanding, { head: string }>,
  attempt: RemoteCleanup,
  requireCurrent: () => void,
  requireNetwork: () => void,
): Promise<RemoteCleanup> {
  const { branch, head } = attempt;
  const ref = headRef(branch);
  const keep = (reason: string): RemoteCleanup => ({ ...attempt, state: 'kept', reason });
  try {
    if (!(await verifyDestination(cwd, target)))
      return keep('The fetch and push destinations could not be verified as one repository.');
    const refs = await remoteHeads(cwd, target.remote, [branch, landing.targetBranch]);
    const defaultRef = refs.get('HEAD');
    if (
      !defaultRef?.startsWith('ref: refs/heads/') ||
      defaultRef === `ref: ${ref}` ||
      branch === 'main' ||
      branch === target.branch ||
      refs.get(ref) !== head ||
      refs.get(headRef(landing.targetBranch)) !== landing.targetHead
    )
      return keep('The remote task tip, merge destination, or default branch changed.');
    if (await branchHasPullRequest(cwd, target, branch))
      return keep('An open pull request uses this branch as its head or base.');
    requireCurrent();
  } catch {
    return keep('The remote, open pull requests, or cleanup authorization could not be rechecked.');
  }

  const since = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const pushed = await pushRef(cwd, target, ref, head, '').then(
    () => true,
    () => false,
  );
  let reason = 'The subsequent pull request check could not be verified.';
  if (pushed) {
    const affected = await branchHasPullRequest(cwd, target, branch, undefined, since).catch(
      () => undefined,
    );
    if (affected === false) return { ...attempt, state: 'deleted' };
    if (affected) reason = 'A pull request was found using this branch after deletion.';
  } else {
    // A failed push can also mean the server accepted it and the reply was lost.
    const refs = await remoteHeads(cwd, target.remote, [branch]).catch(() => undefined);
    const tip = refs?.get(ref);
    if (tip)
      return keep(
        tip === head
          ? 'Git rejected deletion and the branch is still present.'
          : 'The remote task branch moved before deletion.',
      );
    reason = 'Branch deletion could not be verified.';
  }
  return restoreRemoteBranch(cwd, target, attempt, reason, requireNetwork);
}
