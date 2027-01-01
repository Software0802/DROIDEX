import { readFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { git } from '../gitWorktrees.js';

const hooks = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'pre-auto-gc',
  'post-rewrite',
  'sendemail-validate',
  'fsmonitor-watchman',
  'p4-changelist',
  'p4-prepare-changelist',
  'p4-post-changelist',
  'p4-pre-submit',
  'post-index-change',
  'reference-transaction',
  'pre-receive',
  'update',
  'proc-receive',
  'post-receive',
  'post-update',
  'push-to-checkout',
];

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function parsePolicy(text: string): {
  repository: string;
  baseline: string;
  name: string;
  email: string;
} {
  const policy: unknown = JSON.parse(text);
  if (
    !policy ||
    typeof policy !== 'object' ||
    !('repository' in policy) ||
    typeof policy.repository !== 'string' ||
    !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(policy.repository) ||
    !('name' in policy) ||
    typeof policy.name !== 'string' ||
    !policy.name ||
    !('email' in policy) ||
    typeof policy.email !== 'string' ||
    !/^[^\s<>@]+@users\.noreply\.github\.com$/i.test(policy.email) ||
    !('baseline' in policy) ||
    typeof policy.baseline !== 'string' ||
    !policy.baseline.startsWith('refs/heads/')
  )
    throw new Error();
  return {
    repository: policy.repository,
    baseline: policy.baseline,
    name: policy.name,
    email: policy.email,
  };
}

/** The pinned policy belongs to the member's Git directory and survives branch switches. */
export function memberGitIdentityConfigured(cwd: string): boolean {
  try {
    const gitDir = /^gitdir: (.+)$/m.exec(readFileSync(join(cwd, '.git'), 'utf8'))?.[1];
    if (!gitDir) return false;
    parsePolicy(
      readFileSync(resolve(cwd, gitDir, 'droidex-member-hooks', 'public-push-policy.json'), 'utf8'),
    );
    return true;
  } catch {
    return false;
  }
}

const localMerge =
  'Fetch the latest integration branch and the checked pull request head. In your worktree, start at that integration tip, run git merge --no-ff --signoff on the checked head, and verify the merge author, committer and Signed-off-by use GitHub noreply. Then push normally with git push <remote> HEAD:<integration branch>.';

export const hostedMergeRefusal = `This Project protects commit identities. GitHub can expose the account email when it makes the merge commit. ${localMerge}`;

export function memberMergeGuidance(cwd: string): string {
  return memberGitIdentityConfigured(cwd)
    ? `To merge into the Project's integration branch, merge locally after the pull request checks pass. ${localMerge} GitHub creates commits with its own author selection when it merges via the website or an API, which can also expose the account email on main. Merging to main still requires the user's approval.`
    : `To merge a pull request into the Project's integration branch, run gh pr merge with its number or URL and without request_gate. Leave out --admin, --auto and --delete-branch. Other steps that need no gate may stand in the same command. It goes through without the user.`;
}

/** Apply an opted-in repository policy only to the new member checkout. */
export async function configureMemberGit(
  cwd: string,
  isCurrent: () => boolean,
  checkAllowed: () => void,
): Promise<void> {
  const requireCurrent = () => {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
    checkAllowed();
  };
  requireCurrent();
  const guarded = async <T>(promise: Promise<T>): Promise<T> => {
    const result = await promise;
    requireCurrent();
    return result;
  };
  const policyPath = join(cwd, 'tools', 'public-push-policy.json');
  let text: string;
  try {
    text = await guarded(readFile(policyPath, 'utf8'));
  } catch (error) {
    requireCurrent();
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return;
    }
    throw new Error('Unable to configure the member Git identity.');
  }
  try {
    const policy = parsePolicy(text);
    const repository = policy.repository;
    const remotes = await guarded(git(cwd, ['remote', '-v']));
    const selected = remotes.split('\n').some((line) => {
      const url = line.split(/\s+/)[1] ?? '';
      const match =
        /^(?:https:\/\/(?:[^/@]+@)?github\.com(?::443)?\/|ssh:\/\/(?:git@)?(?:github\.com(?::22)?|ssh\.github\.com:443)\/|(?:git@)?github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(
          url,
        );
      return match?.[1].toLowerCase() === repository.toLowerCase();
    });
    if (!selected) return;
    if (
      (await guarded(git(cwd, ['config', '--bool', '--get', 'extensions.worktreeConfig']))) !==
      'true'
    )
      throw new Error();
    const configured = await guarded(
      git(cwd, ['config', '--path', '--get', 'core.hooksPath']).catch(() => ''),
    );
    const original = configured
      ? resolve(cwd, configured)
      : await guarded(git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']));
    const directory = await guarded(
      git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'droidex-member-hooks']),
    );
    await guarded(mkdir(directory, { recursive: true }));
    const runner = join(directory, 'member-git-hook.mjs');
    const checker = join(directory, 'check-public-push.mjs');
    const pinnedPolicy = join(directory, 'public-push-policy.json');
    await guarded(copyFile(join(cwd, 'tools', 'member-git-hook.mjs'), runner));
    await guarded(copyFile(join(cwd, 'tools', 'check-public-push.mjs'), checker));
    await guarded(writeFile(pinnedPolicy, text));
    for (const hook of hooks) {
      const path = join(directory, hook);
      await guarded(
        writeFile(
          path,
          `#!/bin/sh\nif ! command -v node >/dev/null 2>&1 || [ ! -r ${quote(runner)} ] || [ ! -r ${quote(checker)} ] || [ ! -r ${quote(pinnedPolicy)} ]; then\n  printf '%s\\n' 'Unable to verify Git identity or public baseline.' >&2\n  exit 1\nfi\nexec node ${quote(runner)} ${quote(join(original, hook))} ${quote(hook)} ${quote(pinnedPolicy)} "$@"\n`,
          { mode: 0o755 },
        ),
      );
      await guarded(chmod(path, 0o755));
    }
    await guarded(git(cwd, ['config', '--worktree', 'user.name', policy.name]));
    await guarded(git(cwd, ['config', '--worktree', 'user.email', policy.email]));
    await guarded(git(cwd, ['config', '--worktree', 'core.hooksPath', directory]));
  } catch {
    requireCurrent();
    throw new Error('Unable to configure the member Git identity and hooks.');
  }
}
