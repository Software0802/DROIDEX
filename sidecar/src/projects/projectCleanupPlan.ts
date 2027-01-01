import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { worktrees } from '../../../electron/gitWorktrees.cjs';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { git } from '../gitWorktrees.js';
import { canonicalPrRepo } from '../pullRequests/prRepo.js';
import { cleanupLanding, cleanupTarget, type CleanupLanding } from './cleanupLanding.js';
import {
  cleanupEntry,
  currentOriginDeviceId,
  probeWorktreeCleanupReadOnly,
  type WorktreeCleanupPreviewResult,
} from './projectCleanupPreview.js';
import { inspectCleanupResources } from './projectCleanupResources.js';
import type { ProjectFolder } from './projectFolder.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectRecord, ProjectTask, ProjectWorker, WorktreeRegistration } from './types.js';

interface CleanupPlan {
  entries: WorktreeCleanupPreviewResult[];
  landing?: Extract<CleanupLanding, { head: string }>;
  registration?: WorktreeRegistration;
  worktreeGone?: true;
  branchGone?: true;
  resources?: Awaited<ReturnType<typeof inspectCleanupResources>>['eligible'];
  tests?: Awaited<ReturnType<typeof inspectCleanupResources>>['tests'];
}

interface WorkerContext {
  task: ProjectTask;
  worker: ProjectWorker;
}
interface PlanOptions {
  network: boolean;
  otherFolders: readonly string[];
  activeAutoFixSessionIds: ReadonlySet<string>;
  authorized: boolean;
}

export function cleanupWorkers(record: Readonly<ProjectRecord>) {
  return record.tasks.flatMap((task) =>
    task.workers
      .filter((worker) => worker.branch ?? worker.worktree)
      .map((worker) => ({ task, worker })),
  );
}

const dependencyPaths = ['node_modules', 'sidecar/node_modules'];
const buildPaths = ['dist', 'release', 'sidecar/dist'];
const temporaryPaths = ['.tmp', '.cache'];

const absent = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if (absent(error)) return false;
      throw error;
    },
  );
}

async function unregisteredResources(path: string, branch: string) {
  const kinds = [
    ['dependencies', dependencyPaths],
    ['build', buildPaths],
    ['temporary', temporaryPaths],
  ] as const;
  const entries: WorktreeCleanupPreviewResult[] = [];
  for (const [kind, paths] of kinds)
    for (const name of paths) {
      const resource = join(path, name);
      if (await exists(resource))
        entries.push(
          cleanupEntry(resource, branch, kind, [
            'No Project cleanup registration for this resource.',
          ]),
        );
    }
  return entries;
}

async function planWorkerCleanup(
  record: Readonly<ProjectRecord>,
  { task, worker }: WorkerContext,
  options: PlanOptions,
): Promise<CleanupPlan> {
  const branch = worker.branch ?? '(detached)';
  const ref = `refs/heads/${branch}`;
  const path = worker.worktree;
  const result: CleanupPlan = { entries: [] };
  const keep = (reason: string) => {
    delete result.landing;
    delete result.registration;
    delete result.resources;
    delete result.tests;
    for (const entry of result.entries.filter((item) => item.verdict === 'eligible-candidate')) {
      entry.verdict = 'retain';
      entry.retainReasons.push(reason);
      entry.missingPermission = null;
    }
    if (path && worker.cleanup?.state !== 'removed')
      result.entries.push(cleanupEntry(path, branch, 'worktree', [reason]));
    if (worker.branch) result.entries.push(cleanupEntry(ref, branch, 'local-branch', [reason]));
    const prRepo = worker.pullRequestUrl && canonicalPrRepo(worker.pullRequestUrl);
    if (
      prRepo &&
      worker.branch &&
      !result.entries.some((entry) => entry.resourceKind === 'remote-branch')
    )
      result.entries.push(cleanupEntry(`${prRepo}:${ref}`, branch, 'remote-branch', [reason]));
    return result;
  };
  const registration = record.worktreeRegistrations?.find(
    (entry) =>
      entry.projectId === record.id &&
      entry.taskId === task.id &&
      entry.workerId === worker.id &&
      entry.assignmentId === worker.assignmentId &&
      entry.branch === worker.branch &&
      entry.canonicalPath === path,
  );
  try {
    if (path && canonicalPath(path) === path)
      result.entries.push(...(await unregisteredResources(path, branch)));
    if (!registration || !registration.assignmentId || !path || !worker.branch)
      return keep('This branch or worktree has no Project ownership record for this assignment.');
    if (registration.originDeviceId !== currentOriginDeviceId())
      return keep('The worktree is registered to a different device.');
    if (
      record.archivedAt !== undefined ||
      task.state !== 'done' ||
      task.cancelled ||
      worker.state !== 'done' ||
      worker.pendingStart ||
      worker.queuedLaunch ||
      (worker.appSessionId && options.activeAutoFixSessionIds.has(worker.appSessionId))
    )
      return keep('The task, a member, or PR Auto-fix is still using this work.');
    if (
      !branch.startsWith(`thread/project-${record.id.slice(0, 8)}-`) ||
      branch === record.integrationBranch ||
      path === canonicalPath(record.cwd)
    )
      return keep('This is a protected checkout or branch.');
    const use = options.otherFolders.some((folder) => pathWithin(path, canonicalPath(folder)));
    if (use) return keep('A different Project or member uses this worktree.');
    if (!options.network) return keep('Project restrictions prevent checking the remote.');

    const target = await cleanupTarget(record);
    if (!target) return keep('The Project integration repository could not be identified.');
    const localHead = await git(record.cwd, ['rev-parse', '--verify', '--quiet', ref]).catch(
      () => '',
    );
    const head = localHead || (worker.cleanup?.state !== 'kept' ? worker.cleanup?.head : undefined);
    if (!head)
      return worker.cleanup?.state === 'removed' ? result : keep('The local branch is missing.');
    const landing = await cleanupLanding(record.cwd, target, { ...worker, branch }, head);
    const remotePath = landing.remotePath ?? `${target.repository}/${ref}`;
    if ('keep' in landing || landing.remoteExists) {
      const reasons = [];
      if ('keep' in landing) reasons.push(landing.keep);
      else if (worker.remoteCleanup?.state === 'checking')
        reasons.push('An earlier remote cleanup is still being checked.');
      else if (
        worker.remoteCleanup?.state === 'restored' ||
        worker.remoteCleanup?.state === 'deleted'
      )
        reasons.push('This branch was restored or recreated after automatic cleanup.');
      const authorization = record.cleanupAuthorization;
      result.entries.push(
        cleanupEntry(
          remotePath,
          branch,
          'remote-branch',
          reasons,
          authorization?.remote === true &&
            authorization.repository === target.repository &&
            authorization.branch === target.branch,
        ),
      );
    }
    if ('keep' in landing) return keep(landing.keep);

    const root = registration.resourceRoot;
    if (root) {
      const resources = await inspectCleanupResources(
        root,
        branch,
        options.otherFolders,
        options.authorized,
      );
      result.entries.push(...resources.entries);
      result.resources = resources.eligible;
      result.tests = resources.tests;
    }
    // Resources outside the worktree can be reclaimed independently when its
    // contents are protected. The branch stays with the worktree.
    result.landing = landing;
    result.registration = registration;
    if (worker.cleanup?.state === 'removed') return result;
    const checkoutList = await worktrees(record.cwd, { live: true });
    if (root && (result.resources?.length || result.tests?.length)) {
      for (const other of checkoutList) {
        if (await linksInto(other.path, root.path)) {
          result.resources = [];
          result.tests = [];
          for (const item of result.entries.filter(
            (entry) =>
              entry.verdict === 'eligible-candidate' && entry.resourceKind !== 'remote-branch',
          )) {
            item.verdict = 'retain';
            item.retainReasons.push('A checkout borrows dependencies from this resource folder.');
            item.missingPermission = null;
          }
          break;
        }
      }
    }
    if (
      result.entries.some(
        (entry) => entry.resourceKind === 'test-instance' && entry.verdict === 'retain',
      )
    )
      return keep(
        'A test instance still has the resource open and its launcher could not verify ownership.',
      );
    const checkouts = checkoutList.filter((entry) => entry.branch === branch);
    const gone = !(await exists(path));
    if (gone) {
      if (
        worker.cleanup?.state !== 'removing' ||
        worker.cleanup.head !== head ||
        worker.changeCommits?.head !== head ||
        !checkoutList.length ||
        checkouts.length
      )
        return keep(
          'The branch may still be checked out or the worktree was removed outside cleanup.',
        );
      result.worktreeGone = true;
      if (!localHead) result.branchGone = true;
    } else {
      const [entry] = checkouts;
      if (
        checkouts.length !== 1 ||
        canonicalPath(entry.path) !== path ||
        entry.isMain ||
        entry.locked ||
        entry.bare ||
        canonicalPath(path) !== path ||
        registration.gitCommonDir !==
          (await git(record.cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) ||
        registration.gitCommonDir !==
          (await git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) ||
        head !== (await git(path, ['rev-parse', '--verify', 'HEAD']))
      )
        return keep('Git could not verify the registered linked checkout on this branch.');
      const inbound = [];
      for (const other of checkoutList) {
        if (canonicalPath(other.path) !== path && (await linksInto(other.path, path)))
          inbound.push({ borrowerPath: other.path, linkKind: 'symlink', targetSubpath: '' });
      }
      const preview = await probeWorktreeCleanupReadOnly(registration, {
        expectedHead: head,
        targetHead: landing.targetHead,
        mergeProofVerified: true,
        externalPackageInboundLinks: inbound,
        authorized: options.authorized,
      });
      result.entries.push({ ...preview, resourceKind: 'worktree' });
      if (preview.verdict !== 'eligible-candidate') {
        if (preview.errorCode !== null) {
          delete result.resources;
          const canStopTest = preview.retainReasons.every(
            (reason) =>
              reason === 'active-lock-or-open-file-handles' ||
              reason.startsWith('active-running-process:'),
          );
          if (!canStopTest) delete result.tests;
          for (const entry of result.entries.filter(
            (item) =>
              item.verdict === 'eligible-candidate' &&
              (!canStopTest || item.resourceKind !== 'test-instance'),
          )) {
            entry.verdict = 'retain';
            entry.retainReasons.push('The owning worktree still has work or may be in use.');
            entry.missingPermission = null;
          }
        }
        result.entries.push(
          cleanupEntry(ref, branch, 'local-branch', [
            'The branch is still checked out in a retained worktree.',
          ]),
        );
        return result;
      }
    }
    if (!result.branchGone)
      result.entries.push(cleanupEntry(ref, branch, 'local-branch', [], options.authorized));
    return { ...result, registration, landing };
  } catch {
    return keep('The branch or worktree could not be checked safely.');
  }
}

/** Search conventional dependency roots without walking arbitrary ignored data. */
async function linksInto(folder: string, target: string) {
  const pointsInside = async (path: string) => {
    const resolved = await realpath(path).catch(() => '');
    return resolved === target || resolved.startsWith(`${target}${sep}`);
  };
  const list = (path: string) =>
    readdir(path, { withFileTypes: true }).catch((error: unknown) => {
      if (absent(error)) return [];
      throw error;
    });
  const packageLinks = async (path: string) => {
    if (await pointsInside(path)) return true;
    for (const item of await list(path)) {
      const itemPath = join(path, item.name);
      if (item.isSymbolicLink() && (await pointsInside(itemPath))) return true;
      if (item.isDirectory() && (item.name.startsWith('@') || item.name === '.bin'))
        for (const entry of await list(itemPath))
          if (entry.isSymbolicLink() && (await pointsInside(join(itemPath, entry.name))))
            return true;
    }
    return false;
  };
  for (const name of dependencyPaths) if (await packageLinks(join(folder, name))) return true;
  const packages = join(folder, 'packages');
  for (const entry of await list(packages))
    if (
      (entry.isDirectory() || entry.isSymbolicLink()) &&
      (await packageLinks(join(packages, entry.name, 'node_modules')))
    )
      return true;
  return false;
}

export function withWorkerCleanup(
  record: ProjectRecord,
  current: ProjectWorker,
  update: Pick<ProjectWorker, 'cleanup' | 'changeCommits' | 'remoteCleanup'>,
): ProjectRecord {
  const next = { ...current, ...update };
  if (isDeepStrictEqual(current, next)) return record;
  return {
    ...record,
    tasks: record.tasks.map((task) => ({
      ...task,
      workers: task.workers.map((entry) => (entry === current ? next : entry)),
    })),
  };
}

function cleanupOptions(
  record: Readonly<ProjectRecord>,
  records: readonly ProjectRecord[],
  projectFolders: (id: string) => string,
  activeAutoFixSessionIds: ReadonlySet<string>,
  network: boolean,
  worker: ProjectWorker,
): PlanOptions {
  return {
    network,
    activeAutoFixSessionIds,
    authorized: Boolean(record.cleanupAuthorization),
    otherFolders: records.flatMap((item) => [
      projectFolders(item.id),
      item.cwd,
      ...(item.extraFolders ?? []),
      ...cleanupWorkers(item).flatMap(({ worker: other }) =>
        other !== worker && other.worktree ? [other.worktree] : [],
      ),
    ]),
  };
}

export async function inspectProjectCleanup(
  record: Readonly<ProjectRecord>,
  records: readonly ProjectRecord[],
  projects: Pick<ProjectService, 'activeRestrictions' | 'unsavedRestrictionHold'>,
  folders: Pick<ProjectFolder, 'folder'>,
  autoFixSlots: ReadonlyMap<string, string>,
  workerId?: string,
): Promise<CleanupPlan> {
  const network =
    !projects.unsavedRestrictionHold(record.id) &&
    !projects
      .activeRestrictions(record.id)
      .some(
        ({ kind }) =>
          kind === 'no-network' || kind === 'local-only' || kind === 'ambiguous-restriction',
      );
  const entries = [];
  for (const member of cleanupWorkers(record)) {
    if (workerId && member.worker.id !== workerId) continue;
    const plan = await planWorkerCleanup(
      record,
      member,
      cleanupOptions(
        record,
        records,
        (id) => folders.folder(id),
        new Set(autoFixSlots.keys()),
        network,
        member.worker,
      ),
    );
    if (workerId) return plan;
    entries.push(...plan.entries);
  }
  return { entries };
}

export function precedingRegistration(
  record: ProjectRecord,
  taskId: string,
  worker: ProjectWorker,
) {
  return record.worktreeRegistrations?.find(
    (entry) =>
      entry.assignmentId &&
      entry.projectId === record.id &&
      entry.taskId === taskId &&
      entry.workerId === worker.id &&
      entry.branch === worker.branch &&
      entry.canonicalPath === worker.worktree,
  );
}
