import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { git } from '../gitWorktrees.js';
import { canonicalPrRepo, canonicalRemoteRepo } from '../pullRequests/prRepo.js';
import { ghRunner, type GhRunner } from '../pullRequests/prSnapshot.js';
import { safeGitReadOnly } from './projectProofs.js';
import type { ProjectRecord, ProjectWorker } from './types.js';

export interface CleanupTarget {
  remote: string;
  repository: string;
  branch: string;
}
export const headRef = (branch: string) => `refs/heads/${branch}`;
const oid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const CLEANUP_PATHSPEC = [':(top)**', ':(top,exclude)sidecar/regression'];

export async function cleanupTarget(
  record: Pick<ProjectRecord, 'cwd' | 'integrationBranch'>,
): Promise<CleanupTarget | undefined> {
  const branch = record.integrationBranch?.replace(/^refs\/heads\//, '');
  if (!branch) return undefined;
  const { cwd } = record;
  const names = (await git(cwd, ['remote']).catch(() => '')).split('\n').filter(Boolean);
  const configured = await git(cwd, ['config', '--get', `branch.${branch}.remote`]).catch(() => '');
  const remote =
    configured || (names.includes('fork') ? 'fork' : names.length === 1 ? names[0] : '');
  if (!names.includes(remote)) return undefined;
  const url = await git(cwd, ['remote', 'get-url', remote]);
  const repository = canonicalRemoteRepo(url);
  if (!repository?.startsWith('github.com/')) return undefined;
  return { remote, repository, branch };
}

export async function createCleanupAuthorization(
  record: Pick<ProjectRecord, 'cwd' | 'integrationBranch'>,
  remote: boolean,
): Promise<NonNullable<ProjectRecord['cleanupAuthorization']>> {
  const target = await cleanupTarget(record);
  if (!target) throw new Error('Set a GitHub integration repository before authorizing cleanup.');
  const { repository, branch } = target;
  return { id: randomUUID(), repository, branch, ...(remote && { remote: true }) };
}

const prHead = z.object({
  ref: z.string(),
  sha: oid,
  repo: z.object({ full_name: z.string() }).nullable(),
});
const mergedPr = z.object({
  merged: z.literal(true),
  merge_commit_sha: oid,
  head: prHead,
  base: prHead,
});

async function api(run: GhRunner, cwd: string, endpoint: string): Promise<unknown> {
  return JSON.parse(await run(['api', '--hostname', 'github.com', endpoint], cwd));
}

export async function remoteHeads(cwd: string, remote: string, branches: string[]) {
  const output = await git(
    cwd,
    ['ls-remote', '--symref', '--', remote, 'HEAD', ...branches.map(headRef)],
    8_000,
  );
  return new Map(
    output
      .split('\n')
      .map((row) => {
        const [value, name] = row.split('\t');
        return [name, value] as const;
      })
      .filter(([name, value]) => name !== 'HEAD' || value.startsWith('ref: ')),
  );
}

export async function refreshCleanupTarget(record: Readonly<ProjectRecord>) {
  const target = await cleanupTarget(record);
  if (!target) return;
  const refs = await remoteHeads(record.cwd, target.remote, [target.branch, 'main']);
  const missing = [];
  for (const branch of new Set([target.branch, 'main'])) {
    const tip = oid.safeParse(refs.get(headRef(branch)));
    if (tip.success && !(await git(record.cwd, ['cat-file', '-t', tip.data]).catch(() => '')))
      missing.push(branch);
  }
  if (missing.length)
    await git(
      record.cwd,
      [
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        '--',
        target.remote,
        ...missing.map((branch) => `+${headRef(branch)}:refs/remotes/${target.remote}/${branch}`),
      ],
      12_000,
    );
}

interface Landing {
  head: string;
  base: string;
  targetBranch: string;
  targetHead: string;
  remotePath: string;
  remoteExists: boolean;
}
export type CleanupLanding = Landing | { keep: string; remotePath?: string };

export async function cleanupLanding(
  cwd: string,
  target: CleanupTarget,
  worker: Pick<ProjectWorker, 'pullRequestUrl'> & { branch: string },
  head: string,
  run = ghRunner(),
): Promise<CleanupLanding> {
  const { branch, pullRequestUrl } = worker;
  const repo = target.repository.slice('github.com/'.length);
  const remotePath = `${repo}:${headRef(branch)}`;
  const keep = (reason: string) => ({ keep: reason, remotePath });
  if (pullRequestUrl && canonicalPrRepo(pullRequestUrl) !== target.repository)
    return keep('The recorded pull request belongs to a different repository.');
  try {
    const endpoint = `repos/${repo}/pulls`;
    const owner = repo.split('/')[0];
    const filter = `head=${encodeURIComponent(`${owner}:${branch}`)}`;
    const number = pullRequestUrl
      ? new URL(pullRequestUrl).pathname.split('/')[4]
      : await mergedPullNumber(run, cwd, `${endpoint}?state=closed&${filter}&per_page=100`, head);
    if (!number || !/^\d+$/.test(number))
      return keep('No unique merged pull request could be identified for this branch.');
    const pull = mergedPr.safeParse(await api(run, cwd, `${endpoint}/${number}`));
    if (!pull.success) return keep('The recorded pull request has not been verified as merged.');
    const pr = pull.data;
    if (
      pr.head.ref !== branch ||
      pr.head.sha !== head ||
      pr.head.repo?.full_name.toLowerCase() !== repo ||
      pr.base.repo?.full_name.toLowerCase() !== repo ||
      ![target.branch, 'main'].includes(pr.base.ref)
    )
      return keep(
        'The branch, current commit, or merge destination differs from the merged pull request.',
      );

    const refs = await remoteHeads(cwd, target.remote, [branch, pr.base.ref]);
    const defaultRef = refs.get('HEAD');
    if (!defaultRef?.startsWith('ref: refs/heads/'))
      return keep('The repository default branch could not be verified.');
    if (branch === 'main' || branch === target.branch || defaultRef === `ref: ${headRef(branch)}`)
      return keep('This is a protected branch.');
    const remoteHead = refs.get(headRef(branch));
    if (remoteHead && remoteHead !== head)
      return keep('The remote task branch has a different tip.');
    const latest = oid.parse(refs.get(headRef(pr.base.ref)));
    if (await branchHasPullRequest(cwd, target, branch, run))
      return keep('An open pull request uses this branch as its head or base.');
    const base = await preservedChange(cwd, head, pr.merge_commit_sha, latest);
    if (!base)
      return keep(
        'The current remote target does not prove that the merged changes are still present.',
      );
    return {
      head,
      base,
      targetBranch: pr.base.ref,
      targetHead: latest,
      remotePath,
      remoteExists: remoteHead !== undefined,
    };
  } catch {
    return keep('The remote, open pull requests, or current target commit could not be verified.');
  }
}

export async function branchHasPullRequest(
  cwd: string,
  target: CleanupTarget,
  branch: string,
  run = ghRunner(),
  deletedSince?: string,
): Promise<boolean> {
  const repo = target.repository.slice('github.com/'.length);
  const owner = repo.split('/')[0];
  const query = `repos/${repo}/pulls?state=open&per_page=1`;
  const search = async (qualifiers: string) => {
    const result = z
      .object({ incomplete_results: z.boolean(), total_count: z.number().int().nonnegative() })
      .parse(await api(run, cwd, `search/issues?q=${encodeURIComponent(qualifiers)}&per_page=1`));
    if (result.incomplete_results) throw new Error('GitHub pull request search was incomplete.');
    return result.total_count > 0;
  };
  const list = async (filter: string) => z.array(z.unknown()).parse(await api(run, cwd, filter));
  const [asHead, asBase, acrossRepositories, closedDuringDelete, baseChanged] = await Promise.all([
    list(`${query}&head=${encodeURIComponent(`${owner}:${branch}`)}`),
    list(`${query}&base=${encodeURIComponent(branch)}`),
    search(`is:open is:pr head:${branch}`),
    // GitHub can close a PR when its head disappears before the second open-PR check.
    deletedSince && search(`is:closed is:unmerged is:pr head:${branch} closed:>=${deletedSince}`),
    deletedSince && pullRequestBaseChanged(run, cwd, repo, branch, deletedSince),
  ]);
  return (
    asHead.length > 0 ||
    asBase.length > 0 ||
    acrossRepositories ||
    closedDuringDelete === true ||
    baseChanged === true
  );
}

async function pullRequestBaseChanged(
  run: GhRunner,
  cwd: string,
  repo: string,
  branch: string,
  since: string,
) {
  const [owner, name] = repo.split('/');
  // A PR that GitHub retargeted no longer appears under the original base filter.
  const query = `query($owner: String!, $name: String!, $since: DateTime!) {
    repository(owner: $owner, name: $name) {
      pullRequests(first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) {
        pageInfo { hasNextPage }
        nodes {
          updatedAt
          timelineItems(first: 10, since: $since, itemTypes: [BASE_REF_CHANGED_EVENT, BASE_REF_DELETED_EVENT]) {
            pageInfo { hasNextPage }
            nodes {
              ... on BaseRefChangedEvent { previousRefName }
              ... on BaseRefDeletedEvent { baseRefName }
            }
          }
        }
      }
    }
  }`;
  const raw = await run(
    [
      'api',
      '--hostname',
      'github.com',
      'graphql',
      '-f',
      `query=${query}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-f',
      `since=${since}`,
    ],
    cwd,
  );
  const pageInfo = z.object({ hasNextPage: z.boolean() });
  const timelineItems = z.object({
    pageInfo,
    nodes: z.array(
      z.union([
        z.object({ previousRefName: z.string() }),
        z.object({ baseRefName: z.string().nullable() }),
      ]),
    ),
  });
  const pulls = z.object({
    pageInfo,
    nodes: z.array(z.object({ updatedAt: z.string().datetime(), timelineItems })),
  });
  const { data } = z
    .object({
      data: z.object({ repository: z.object({ pullRequests: pulls }) }),
      errors: z.never().optional(),
    })
    .parse(JSON.parse(raw));
  const { nodes, pageInfo: page } = data.repository.pullRequests;
  const recent = nodes.filter((pr) => Date.parse(pr.updatedAt) >= Date.parse(since));
  if (
    (page.hasNextPage && recent.length === nodes.length) ||
    recent.some((pr) => pr.timelineItems.pageInfo.hasNextPage)
  )
    throw new Error('GitHub pull request timeline was incomplete.');
  return recent.some((pr) =>
    pr.timelineItems.nodes.some(
      (event) =>
        ('previousRefName' in event ? event.previousRefName : event.baseRefName) === branch,
    ),
  );
}

async function mergedPullNumber(run: GhRunner, cwd: string, endpoint: string, head: string) {
  const results = z
    .array(
      z.object({
        number: z.number().int().positive(),
        merged_at: z.string().nullable(),
        head: prHead,
      }),
    )
    .parse(await api(run, cwd, endpoint));
  if (results.length === 100) return undefined;
  const matches = results.filter((pr) => pr.merged_at && pr.head.sha === head);
  return matches.length === 1 ? String(matches[0].number) : undefined;
}

async function preservedChange(cwd: string, source: string, merge: string, target: string) {
  const run = (args: string[]) => safeGitReadOnly(cwd, args);
  await run(['merge-base', '--is-ancestor', merge, target]);
  const parent = await run(['rev-parse', `${merge}^1`]);
  const sourceBase = await run(['merge-base', source, parent]);
  const names = await run([
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    sourceBase,
    source,
    '--',
    ...CLEANUP_PATHSPEC,
  ]);
  if (!names) return undefined;
  const paths = names
    .split('\0')
    .filter(Boolean)
    .map((name) => `:(top,literal)${name}`);
  // GitHub's merge commit is the end of the replay for squash and rebase.
  // Use the original number of commits to find the other possible first parent.
  const count = await run(['rev-list', '--count', `${sourceBase}..${source}`]);
  const replayBase = await run(['rev-parse', `--verify`, `${merge}~${count}`]).catch(() => '');
  const patch = (from: string, to: string) =>
    run([
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--binary',
      '--full-index',
      from,
      to,
      '--',
      ...CLEANUP_PATHSPEC,
    ]);
  const expected = await patch(sourceBase, source);
  for (const from of new Set([parent, replayBase].filter(Boolean))) {
    if ((await patch(from, merge)) === expected) {
      // A later edit to these same paths leaves the result uncertain.
      await run(['diff', '--quiet', '--no-ext-diff', source, target, '--', ...paths]);
      return sourceBase;
    }
  }
  return undefined;
}
