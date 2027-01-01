import { statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import type {
  ProjectEnvironment,
  ProjectEnvironmentChange,
  ProjectPreferenceChange,
} from '@droidex/protocol';

import { effectivePermissionToolUses } from '../automations/permissionPolicy.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { git, HOOKS_OFF, resolveCommit } from '../gitWorktrees.js';
import { objectValue } from '../values.js';
import {
  classifyApproval,
  gatePrompts,
  type GateApproval,
  type MemberGate,
} from './gateApproval.js';
import { updateIntegrationCheckout } from './threadWorkspace.js';
import type { ProjectRecord } from './types.js';

/* Which branch a Project's new tasks start from, and which folders besides their
   own checkout its members may change. A branch or folder that is gone is said
   so; nothing else is quietly used in its place. */

const MAX_EXTRA_FOLDERS = 20;
/** The checkouts' own branches, which DROIDEX cuts for members. */
const MEMBER_BRANCH = /^refs\/(?:heads|remotes\/origin)\/(?:thread\/|project-[0-9a-f]{8}-)/;
const REMOTE = 'refs/remotes/origin/';

/** Still the folder the user chose: not moved, removed or swapped for a link elsewhere. */
function isStillThere(folder: string): boolean {
  try {
    return canonicalPath(folder) === folder && statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

async function branchesOf(record: ProjectRecord): Promise<string[]> {
  // A folder outside Git has none to offer.
  const list = ['for-each-ref', '--format=%(refname)', 'refs/heads', REMOTE];
  const refs = await git(record.cwd, list).catch(() => '');
  return (
    refs
      .split('\n')
      .filter((ref) => ref && ref !== `${REMOTE}HEAD` && !MEMBER_BRANCH.test(ref))
      // The Project branch is the choice made by choosing none.
      .filter((ref) => ref !== `refs/heads/${record.integrationBranch ?? ''}`)
  );
}

export const isEnvironmentChange = (
  change: ProjectPreferenceChange,
): change is ProjectEnvironmentChange =>
  change.kind === 'base' || change.kind === 'add-folder' || change.kind === 'remove-folder';

export async function environmentChanged(
  record: ProjectRecord,
  change: ProjectEnvironmentChange,
): Promise<ProjectRecord> {
  if (change.kind === 'base') {
    const { branch } = change;
    if (branch !== null && !(await branchesOf(record)).includes(branch))
      throw new Error(`${shortName(branch)} is not a branch in this repository any more.`);
    return { ...record, baseBranch: branch ?? undefined };
  }
  const folders = record.extraFolders ?? [];
  let next: string[];
  if (change.kind === 'remove-folder') next = folders.filter((folder) => folder !== change.path);
  else {
    if (!isAbsolute(change.path)) throw new Error('Choose a folder by its full path.');
    const folder = canonicalPath(change.path);
    if (!isStillThere(folder)) throw new Error(`${change.path} is not a folder on this computer.`);
    if (pathWithin(canonicalPath(record.cwd), folder))
      throw new Error(
        'That folder is inside the Project’s own folder, which each task works on as its own copy.',
      );
    next = folders.includes(folder) ? folders : [...folders, folder];
    if (next.length > MAX_EXTRA_FOLDERS)
      throw new Error(`A Project can use ${String(MAX_EXTRA_FOLDERS)} added folders at most.`);
  }
  return { ...record, extraFolders: next.length ? next : undefined };
}

export async function readEnvironment(record: ProjectRecord): Promise<ProjectEnvironment> {
  const branches = await branchesOf(record);
  const copies = record.tasks
    .filter((task) => task.state !== 'done')
    .flatMap((task) =>
      task.workers.flatMap(({ worktree }) =>
        worktree && isStillThere(canonicalPath(worktree))
          ? [{ taskId: task.id, title: task.title ?? task.id, path: worktree }]
          : [],
      ),
    );
  return {
    folder: record.cwd,
    ...(record.integrationBranch && { branch: record.integrationBranch }),
    ...(record.baseBranch && {
      base: record.baseBranch,
      baseMissing: !branches.includes(record.baseBranch),
    }),
    branches,
    folders: (record.extraFolders ?? []).map((path) => ({ path, missing: !isStillThere(path) })),
    copies,
  };
}

const shortName = (ref: string) => ref.replace(/^refs\/(?:heads|remotes)\//, '');

async function integrationStartingPoint(cwd: string, branch: string, fetch: boolean) {
  const name = branch.replace(/^refs\/heads\//, '');
  const local = `refs/heads/${name}`;
  const fork = `refs/remotes/fork/${name}`;
  const hasFork = (await git(cwd, ['remote'])).split('\n').includes('fork');
  let stale = false;
  if (hasFork && fetch) {
    try {
      await git(
        cwd,
        [...HOOKS_OFF, 'fetch', '--quiet', '--no-write-fetch-head', 'fork', `+${local}:${fork}`],
        10_000,
      );
    } catch {
      stale = true;
    }
  } else if (!hasFork && fetch) {
    await updateIntegrationCheckout(cwd, name);
  }
  const integration =
    (hasFork && (await resolveCommit(cwd, fork))) || (await resolveCommit(cwd, local));
  const commit = integration || (await resolveCommit(cwd));
  if (stale) console.warn(`Could not refresh fork/${name}. Starting from local commit ${commit}.`);
  else if (!integration)
    console.warn(`No local ref for ${name}. Starting from checkout commit ${commit}.`);
  return commit || undefined;
}

/**
 * The commit-ish a new task's checkout starts from. `fetch` is off where the
 * user forbade the network.
 */
export async function startingPoint(
  record: Pick<ProjectRecord, 'cwd' | 'baseBranch' | 'integrationBranch'>,
  fetch: boolean,
): Promise<string | undefined> {
  const ref = record.baseBranch;
  if (!ref) {
    return record.integrationBranch
      ? integrationStartingPoint(record.cwd, record.integrationBranch, fetch)
      : undefined;
  }
  const gone = () =>
    new Error(
      `This Project starts new tasks from ${shortName(ref)}, which no longer exists. Nothing was started. Tell the user, who can choose another branch in the Project's settings.`,
    );
  if (fetch && ref.startsWith(REMOTE)) {
    const name = ref.slice(REMOTE.length);
    try {
      await git(record.cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${name}:${ref}`]);
    } catch (error) {
      // Offline, the branch as last fetched stands. Deleted on the remote, it is gone.
      if (String(error).includes("couldn't find remote ref")) throw gone();
    }
  }
  await git(record.cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(() => {
    throw gone();
  });
  return ref;
}

function requireFolders(folders: readonly string[]): void {
  const lost = folders.find((folder) => !isStillThere(folder));
  if (lost)
    throw new Error(
      `This Project lets its members use ${lost}, which has been moved or removed. Nothing was started. Tell the user, who can change it in the Project's settings.`,
    );
}

const WRITES = new Set<unknown>(['edit', 'create', 'apply_patch']);
/** Where a command sends output it does not keep. Nothing is changed there. */
const DEVICE = /^\/dev\/(?:null|zero|tty|std(?:in|out|err)|fd\/\d+)$/;

/**
 * The part of a step that writes files. A read names its file too, and the gates
 * list it as they list an edit, so what writes is told by the step's own kind.
 */
function writing(approval: GateApproval): GateApproval | undefined {
  const raw = objectValue(approval.request.raw);
  if (!raw || !Array.isArray(raw.toolUses))
    return WRITES.has(approval.request.kind) ? approval : undefined;
  const toolUses = effectivePermissionToolUses(raw).filter((use) =>
    WRITES.has(objectValue(use.details)?.type),
  );
  if (!toolUses.length) return undefined;
  return { ...approval, request: { ...approval.request, raw: { ...raw, toolUses } } };
}

/**
 * The gate on a change outside the folders a member may change: its own
 * checkout, the temporary folders, `own` and the Project's added folders. It
 * sees what a file tool names and what a command says it writes, not what a
 * script does once it runs.
 */
function outsideEdit(
  approval: GateApproval,
  worktree: string,
  folders: readonly string[],
  own: readonly string[],
): Exclude<MemberGate, 'none' | 'unreadable'> | undefined {
  const step = writing(approval);
  const roots = [worktree, tmpdir(), '/tmp', ...own]
    .map(canonicalPath)
    .concat(folders.filter(isStillThere));
  const outside = new Set<string>();
  const check = (path: string) => {
    const real = canonicalPath(path);
    if (!roots.some((root) => pathWithin(root, real))) outside.add(real);
  };
  for (const { toolKind, filePaths, cwd } of step ? gatePrompts(step) : []) {
    if (toolKind !== 'edit') continue;
    for (const path of filePaths ?? []) {
      const named = path.replace(/^~(?=\/|$)/, () => homedir());
      check(resolve(cwd ?? worktree, named));
    }
  }
  // Merges are only noted, so that what follows one in the same command is read too.
  const mergeNotes = { merges: [], mayHaveSwitched: false };
  const onShellWrite = (path: string) => {
    if (!DEVICE.test(path)) check(path);
  };
  classifyApproval(approval, { worktree, mergeNotes, onShellWrite });
  if (!outside.size) return undefined;
  const command = gatePrompts(approval).find((prompt) => prompt.command)?.command;
  return { kind: 'outside-folders', detail: [...outside].join(', '), command };
}

interface Member {
  projectId: string;
  taskId: string;
  worktree: string;
  worker: { id: string };
}

/**
 * The added folders each member started with. A change to the setting reaches a
 * member the next time it starts, so one already working is left as it was.
 */
export class MemberFolders {
  private readonly started = new Map<string, readonly string[]>();

  constructor(
    private readonly projects: {
      find(projectId: string): ProjectRecord | undefined;
      memberFiles(projectId: string, taskId: string): string[];
    },
  ) {}

  /** Refuses the start while a folder the member would get is gone. */
  start(projectId: string, workerId: string): void {
    const folders = this.projects.find(projectId)?.extraFolders ?? [];
    requireFolders(folders);
    this.started.set(`${projectId}/${workerId}`, folders);
  }

  gate(member: Member, approval: GateApproval) {
    const { projectId, taskId, worktree, worker } = member;
    const key = `${projectId}/${worker.id}`;
    // After a restart of DROIDEX a member takes the setting as it stands.
    const folders = this.started.get(key) ?? this.projects.find(projectId)?.extraFolders ?? [];
    this.started.set(key, folders);
    return outsideEdit(approval, worktree, folders, this.projects.memberFiles(projectId, taskId));
  }
}
