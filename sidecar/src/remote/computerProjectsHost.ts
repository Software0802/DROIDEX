import fs from 'node:fs/promises';
import path from 'node:path';
import {
  branches as defaultGitBranches,
  checkout as defaultGitCheckout,
  createBranch as defaultGitCreateBranch,
  validBranchName,
} from '../../../electron/gitBranches.cjs';
import {
  createWorktree as defaultGitCreateWorktree,
  worktrees as defaultGitWorktrees,
} from '../../../electron/gitWorktrees.cjs';
import type {
  AuthorizedDirectoryEntry,
  ComputerA4ErrorCode,
  RemoteBranchCheckoutResult,
  RemoteBranchInfo,
  RemoteProjectBranchesResult,
  RemoteProjectEntry,
  RemoteWorktreeCreateResult,
  RemoteWorktreeInfo,
} from '../../../packages/remote/src/computerA4.js';
import type { SharedSessionSummary } from '../../../packages/remote/src/computer.js';
import type { ComputerAuthorizedDirs } from './computerAuthorizedDirs.js';
import type { ComputerSessionPolicy } from './computerSessionPolicy.js';
import type { ComputerUploadsHost } from './computerUploadsHost.js';
import { createComputerWorktreeRequests } from './computerWorktreeRequests.js';

const MAX_PROJECTS_PER_ROOT = 200;
const MAX_IDEMPOTENCY_ENTRIES = 500;

class ComputerProjectError extends Error {
  constructor(
    readonly code: ComputerA4ErrorCode | 'invalid_request' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'ComputerProjectError';
  }
}

export interface RemoteGitOperations {
  branches(dir: string): Promise<{
    current: string | null;
    detached: boolean;
    local: {
      name: string;
      upstream: string | null;
      ahead: number;
      behind: number;
      current: boolean;
      merged?: boolean;
    }[];
    remote: { name: string }[];
  }>;
  createBranch(
    dir: string,
    options: { name: string; base?: string },
  ): Promise<{ ok: boolean; reason?: string; message?: string }>;
  checkout(
    dir: string,
    options: { ref: string; allowDirty?: boolean },
  ): Promise<{ ok: boolean; reason?: string; message?: string }>;
  worktrees(
    dir: string,
    options?: { live?: boolean },
  ): Promise<
    {
      path: string | null;
      head: string | null;
      branch: string | null;
      bare: boolean;
      detached?: boolean;
      locked: boolean;
      isMain: boolean;
      isCurrent?: boolean;
    }[]
  >;
  createWorktree(
    dir: string,
    options: {
      branch?: string;
      base?: string;
      newBranch?: boolean;
      detached?: boolean;
      name?: string;
    },
  ): Promise<{ ok: boolean; path?: string; branch?: string; reason?: string; message?: string }>;
}

export interface RemoteSessionCreateBackendInput {
  clientRequestId: string;
  cwd: string;
  title: string;
  goal: string;
  provider?: string;
  modelId?: string;
  reasoningEffort?: string;
  interactionMode: 'auto' | 'spec';
  autonomy: 'off';
  fileBlock?: { paths: string[]; after: number };
}

interface ComputerProjectsBackend {
  hasKnownSession(appSessionId: string, signal?: AbortSignal): Promise<boolean>;
  createSession?(
    input: RemoteSessionCreateBackendInput,
    signal?: AbortSignal,
  ): Promise<SharedSessionSummary>;
}

interface RemoteCreateSessionInput {
  clientRequestId: string;
  cwd: string;
  title?: string;
  goal?: string;
  provider?: string;
  modelId?: string;
  reasoningEffort?: string;
  interactionMode?: 'auto' | 'spec';
  autonomy?: string;
  attachmentIds?: string[];
}

interface ComputerProjectsHostOptions {
  authorizedDirs: ComputerAuthorizedDirs;
  policy: ComputerSessionPolicy;
  backend: ComputerProjectsBackend;
  uploads?: ComputerUploadsHost;
  git?: RemoteGitOperations;
  worktreeRequestFile?: string;
  onSessionsChanged?: () => void;
}

export interface ComputerProjectsHost {
  listProjects(rootPath?: string): Promise<{
    authorizedDirs: AuthorizedDirectoryEntry[];
    projects: RemoteProjectEntry[];
  }>;
  getProjectBranches(projectPath: string): Promise<RemoteProjectBranchesResult>;
  checkoutBranch(input: {
    projectPath: string;
    branch: string;
    create?: boolean;
    base?: string;
    allowDirty?: boolean;
  }): Promise<RemoteBranchCheckoutResult>;
  createWorktree(
    deviceId: string,
    input: {
      clientRequestId: string;
      projectPath: string;
      branch?: string;
      base?: string;
      newBranch?: boolean;
      detached?: boolean;
      name?: string;
    },
  ): Promise<RemoteWorktreeCreateResult>;
  close(): Promise<void>;
  createSessionIdempotent(
    deviceId: string,
    input: RemoteCreateSessionInput,
    signal?: AbortSignal,
  ): Promise<{ session: SharedSessionSummary; deduplicated: boolean }>;
}

const defaultGitOperations: RemoteGitOperations = {
  branches: defaultGitBranches,
  createBranch: defaultGitCreateBranch,
  checkout: defaultGitCheckout,
  worktrees: defaultGitWorktrees,
  createWorktree: defaultGitCreateWorktree,
};

async function hasGitMarker(dir: string): Promise<boolean> {
  try {
    await fs.lstat(path.join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

function validateRefInput(ref: string | undefined, label: string): void {
  if (ref === undefined) return;
  if (!ref || ref.length > 256 || ref.startsWith('-')) {
    throw new ComputerProjectError('invalid_request', `Invalid ${label}.`);
  }
  for (let i = 0; i < ref.length; i++) {
    if (ref.charCodeAt(i) <= 0x1f || ref.charCodeAt(i) === 0x7f) {
      throw new ComputerProjectError('invalid_request', `Invalid ${label}.`);
    }
  }
}

export function formatPromptWithAttachments(
  text: string,
  paths: readonly string[],
): { text: string; fileBlock?: { paths: string[]; after: number } } {
  if (paths.length === 0) return { text };
  const mentions = paths.map((entry) => `@${entry}`).join(' ');
  const combined = text.trim() ? `${text}\n\n${mentions}` : mentions;
  return {
    text: combined,
    fileBlock: { paths: [...paths], after: 0 },
  };
}

/**
 * Handles remote project discovery, Git branch inspection/checkout, worktree
 * creation, and idempotent session creation inside the host's authorized
 * development directories.
 */
export function createComputerProjectsHost(
  options: ComputerProjectsHostOptions,
): ComputerProjectsHost {
  const git = options.git ?? defaultGitOperations;
  const inFlightCreates = new Map<string, Promise<SharedSessionSummary>>();
  const completedCreates = new Map<string, SharedSessionSummary>();
  const worktreeRequests = createComputerWorktreeRequests(options.worktreeRequestFile);
  const inFlightWorktrees = new Map<
    string,
    { content: string; promise: Promise<RemoteWorktreeCreateResult> }
  >();

  function rememberCompletedCreate(key: string, session: SharedSessionSummary): void {
    if (completedCreates.size >= MAX_IDEMPOTENCY_ENTRIES) {
      const oldest = completedCreates.keys().next().value;
      if (oldest !== undefined) completedCreates.delete(oldest);
    }
    completedCreates.set(key, session);
  }

  async function listProjects(rootPath?: string): Promise<{
    authorizedDirs: AuthorizedDirectoryEntry[];
    projects: RemoteProjectEntry[];
  }> {
    const state = await options.authorizedDirs.load();
    let targetRoots = state.directories;
    if (rootPath !== undefined) {
      const checked = await options.authorizedDirs.assertAuthorizedDirectory(rootPath);
      targetRoots = [{ ...checked.root, path: checked.resolvedPath }];
    }

    const projects: RemoteProjectEntry[] = [];
    for (const root of targetRoots) {
      let resolvedRoot: string;
      try {
        const checked = await options.authorizedDirs.assertAuthorizedDirectory(root.path);
        resolvedRoot = checked.resolvedPath;
      } catch {
        continue;
      }

      if (await hasGitMarker(resolvedRoot)) {
        const branchInfo = await git.branches(resolvedRoot).catch(() => null);
        projects.push({
          rootId: root.id,
          rootPath: resolvedRoot,
          path: resolvedRoot,
          name: path.basename(resolvedRoot) || root.label,
          isGitRepo: true,
          ...(branchInfo ? { currentBranch: branchInfo.current } : {}),
        });
        continue;
      }

      const entries = await fs.readdir(resolvedRoot, { withFileTypes: true }).catch(() => []);
      const childDirs = entries
        .filter(
          (entry) =>
            !entry.name.startsWith('.') &&
            entry.name !== 'node_modules' &&
            (entry.isDirectory() || entry.isSymbolicLink()),
        )
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, MAX_PROJECTS_PER_ROOT);

      let addedChildren = 0;
      for (const entry of childDirs) {
        const candidate = path.join(resolvedRoot, entry.name);
        let verifiedPath: string;
        try {
          const verified = await options.authorizedDirs.assertAuthorizedDirectory(candidate);
          verifiedPath = verified.resolvedPath;
        } catch {
          // Omit symlinks/junctions pointing outside the authorized root!
          continue;
        }
        const isGitRepo = await hasGitMarker(verifiedPath);
        const branchInfo = isGitRepo ? await git.branches(verifiedPath).catch(() => null) : null;
        projects.push({
          rootId: root.id,
          rootPath: resolvedRoot,
          path: verifiedPath,
          name: entry.name,
          isGitRepo,
          ...(branchInfo ? { currentBranch: branchInfo.current } : {}),
        });
        addedChildren += 1;
      }

      if (addedChildren === 0) {
        projects.push({
          rootId: root.id,
          rootPath: resolvedRoot,
          path: resolvedRoot,
          name: path.basename(resolvedRoot) || root.label,
          isGitRepo: false,
        });
      }
    }

    return {
      authorizedDirs: state.directories,
      projects,
    };
  }

  async function getProjectBranches(projectPath: string): Promise<RemoteProjectBranchesResult> {
    const { resolvedPath } = await options.authorizedDirs.assertAuthorizedDirectory(projectPath);
    const [branchData, rawWorktrees, gitMarker] = await Promise.all([
      git.branches(resolvedPath),
      git.worktrees(resolvedPath, { live: true }),
      hasGitMarker(resolvedPath),
    ]);

    const worktrees: RemoteWorktreeInfo[] = [];
    for (const entry of rawWorktrees) {
      if (!entry.path) continue;
      if (!(await options.authorizedDirs.isAuthorizedDirectory(entry.path))) continue;
      worktrees.push({
        path: entry.path,
        head: entry.head,
        branch: entry.branch,
        bare: entry.bare,
        detached: entry.detached === true,
        locked: entry.locked,
        isMain: entry.isMain,
        isCurrent: entry.isCurrent === true,
      });
    }

    const isGitRepo =
      gitMarker ||
      worktrees.length > 0 ||
      branchData.current !== null ||
      branchData.local.length > 0;

    const localBranches: RemoteBranchInfo[] = branchData.local.map((branch) => ({
      name: branch.name,
      upstream: branch.upstream,
      ahead: branch.ahead,
      behind: branch.behind,
      current: branch.current,
      ...(branch.merged !== undefined ? { merged: branch.merged } : {}),
    }));

    return {
      projectPath: resolvedPath,
      isGitRepo,
      currentBranch: branchData.current,
      detached: branchData.detached,
      localBranches,
      remoteBranches: branchData.remote.map((item) => ({ name: item.name })),
      worktrees,
    };
  }

  async function checkoutBranch(input: {
    projectPath: string;
    branch: string;
    create?: boolean;
    base?: string;
    allowDirty?: boolean;
  }): Promise<RemoteBranchCheckoutResult> {
    const { resolvedPath } = await options.authorizedDirs.assertAuthorizedDirectory(
      input.projectPath,
    );
    if (input.create) {
      if (!validBranchName(input.branch)) {
        throw new ComputerProjectError('git_error', `Invalid branch name "${input.branch}".`);
      }
      validateRefInput(input.base, 'base ref');
      const created = await git.createBranch(resolvedPath, {
        name: input.branch,
        ...(input.base !== undefined ? { base: input.base } : {}),
      });
      if (!created.ok) {
        throw new ComputerProjectError(
          'git_error',
          (created.message && created.message.length > 0 ? created.message : undefined) ??
            (created.reason && created.reason.length > 0 ? created.reason : undefined) ??
            'Could not create branch.',
        );
      }
    } else {
      validateRefInput(input.branch, 'branch');
      const switched = await git.checkout(resolvedPath, {
        ref: input.branch,
        allowDirty: input.allowDirty === true,
      });
      if (!switched.ok) {
        throw new ComputerProjectError(
          'git_error',
          (switched.message && switched.message.length > 0 ? switched.message : undefined) ??
            (switched.reason === 'dirty'
              ? 'Working tree has uncommitted changes.'
              : ((switched.reason && switched.reason.length > 0 ? switched.reason : undefined) ??
                'Could not switch branch.')),
        );
      }
    }

    const updated = await git.branches(resolvedPath);
    return {
      projectPath: resolvedPath,
      currentBranch: updated.current,
      detached: updated.detached,
      ok: true,
    };
  }

  async function createWorktree(
    deviceId: string,
    input: {
      clientRequestId: string;
      projectPath: string;
      branch?: string;
      base?: string;
      newBranch?: boolean;
      detached?: boolean;
      name?: string;
    },
  ): Promise<RemoteWorktreeCreateResult> {
    const { resolvedPath } = await options.authorizedDirs.assertAuthorizedDirectory(
      input.projectPath,
    );
    if (input.detached) {
      validateRefInput(input.name, 'worktree name');
      validateRefInput(input.base, 'base ref');
    } else {
      if (!input.branch || !validBranchName(input.branch)) {
        throw new ComputerProjectError('git_error', `Invalid branch name "${input.branch ?? ''}".`);
      }
      validateRefInput(input.base, 'base ref');
    }

    const content = JSON.stringify([
      resolvedPath,
      input.branch ?? null,
      input.base ?? null,
      Boolean(input.newBranch),
      Boolean(input.detached),
      input.name ?? null,
    ]);
    const key = JSON.stringify([deviceId, input.clientRequestId]);
    const existing = inFlightWorktrees.get(key);
    if (existing) {
      if (existing.content !== content)
        throw new ComputerProjectError(
          'invalid_request',
          'Worktree request differs from the original.',
        );
      return existing.promise;
    }
    const entry = worktreeRequests.begin(deviceId, input.clientRequestId, resolvedPath, content);
    if (entry.status === 'conflict')
      throw new ComputerProjectError(
        'invalid_request',
        'Worktree request differs from the original.',
      );
    if (entry.status === 'pending')
      throw new ComputerProjectError(
        'worktree_unconfirmed',
        'Worktree creation could not be confirmed.',
      );
    if (entry.status === 'completed') {
      await options.authorizedDirs.assertAuthorizedDirectory(entry.result.worktreePath);
      return entry.result;
    }
    const promise = (async () => {
      const created = await git.createWorktree(resolvedPath, {
        ...(input.branch !== undefined ? { branch: input.branch } : {}),
        ...(input.base !== undefined ? { base: input.base } : {}),
        ...(input.newBranch !== undefined ? { newBranch: input.newBranch } : {}),
        ...(input.detached !== undefined ? { detached: input.detached } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
      });
      if (!created.ok || !created.path) {
        throw new ComputerProjectError(
          'git_error',
          (created.message && created.message.length > 0 ? created.message : undefined) ??
            (created.reason && created.reason.length > 0 ? created.reason : undefined) ??
            'Could not create worktree.',
        );
      }

      const verified = await options.authorizedDirs.assertAuthorizedDirectory(created.path);
      const result: RemoteWorktreeCreateResult = {
        projectPath: resolvedPath,
        worktreePath: verified.resolvedPath,
        ...(created.branch ? { branch: created.branch } : {}),
      };
      worktreeRequests.complete(deviceId, input.clientRequestId, result);
      return result;
    })().catch(() => {
      throw new ComputerProjectError(
        'worktree_unconfirmed',
        'Worktree creation could not be confirmed.',
      );
    });
    inFlightWorktrees.set(key, { content, promise });
    try {
      return await promise;
    } finally {
      inFlightWorktrees.delete(key);
    }
  }

  async function createSessionIdempotent(
    deviceId: string,
    input: RemoteCreateSessionInput,
    signal?: AbortSignal,
  ): Promise<{ session: SharedSessionSummary; deduplicated: boolean }> {
    if (input.autonomy !== undefined && input.autonomy !== 'off') {
      throw new ComputerProjectError(
        'host_only_action',
        'Elevating session autonomy or enabling bypass is only allowed locally on the host computer.',
      );
    }
    if (!options.backend.createSession) {
      throw new ComputerProjectError('failed', 'Host backend does not support creating sessions.');
    }

    const { resolvedPath } = await options.authorizedDirs.assertAuthorizedDirectory(input.cwd);
    const idempotencyKey = `${deviceId}:${input.clientRequestId}`;

    const existingCompleted = completedCreates.get(idempotencyKey);
    if (existingCompleted) {
      const stillKnown = await options.backend
        .hasKnownSession(existingCompleted.appSessionId, signal)
        .catch(() => false);
      if (stillKnown) {
        return { session: existingCompleted, deduplicated: true };
      }
      completedCreates.delete(idempotencyKey);
    }

    const existingInFlight = inFlightCreates.get(idempotencyKey);
    if (existingInFlight) {
      const session = await existingInFlight;
      return { session, deduplicated: true };
    }

    let fileBlock: { paths: string[]; after: number } | undefined;
    let goal = input.goal ?? '';
    if (input.attachmentIds && input.attachmentIds.length > 0) {
      if (!options.uploads) {
        throw new ComputerProjectError('failed', 'Host attachment storage is not configured.');
      }
      const resolvedAttachments = await options.uploads.resolveForSend(
        deviceId,
        undefined,
        input.attachmentIds,
      );
      const formatted = formatPromptWithAttachments(
        goal,
        resolvedAttachments.map((item) => item.hostPath),
      );
      goal = formatted.text;
      fileBlock = formatted.fileBlock;
    }

    // Re-check atomically right before creating so concurrent callers that passed
    // async validation simultaneously share a single createSession invocation.
    const completedAfterAwait = completedCreates.get(idempotencyKey);
    if (completedAfterAwait) {
      return { session: completedAfterAwait, deduplicated: true };
    }
    const inFlightAfterAwait = inFlightCreates.get(idempotencyKey);
    if (inFlightAfterAwait) {
      const session = await inFlightAfterAwait;
      return { session, deduplicated: true };
    }

    const requestedTitle = input.title?.trim();
    const fallbackTitle = path.basename(resolvedPath) || 'Remote session';
    const creationPromise = (async () => {
      if (!options.backend.createSession) {
        throw new ComputerProjectError(
          'failed',
          'Host backend does not support creating sessions.',
        );
      }
      const summary = await options.backend.createSession(
        {
          clientRequestId: input.clientRequestId,
          cwd: resolvedPath,
          title: requestedTitle && requestedTitle.length > 0 ? requestedTitle : fallbackTitle,
          goal,
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.modelId ? { modelId: input.modelId } : {}),
          ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
          interactionMode: input.interactionMode ?? 'auto',
          autonomy: 'off',
          ...(fileBlock ? { fileBlock } : {}),
        },
        signal,
      );
      // Apply A1 default sharing rule immediately so the creator can read/subscribe right away.
      await options.policy.onSessionCreated(summary.appSessionId);
      rememberCompletedCreate(idempotencyKey, summary);
      options.onSessionsChanged?.();
      return summary;
    })();

    inFlightCreates.set(idempotencyKey, creationPromise);
    try {
      const session = await creationPromise;
      return { session, deduplicated: false };
    } finally {
      if (inFlightCreates.get(idempotencyKey) === creationPromise) {
        inFlightCreates.delete(idempotencyKey);
      }
    }
  }

  return {
    listProjects,
    getProjectBranches,
    checkoutBranch,
    createWorktree,
    createSessionIdempotent,
    async close() {
      await Promise.allSettled([...inFlightWorktrees.values()].map((entry) => entry.promise));
      worktreeRequests.close();
    },
  };
}
