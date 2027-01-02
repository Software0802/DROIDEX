import fs from 'node:fs/promises';
import path from 'node:path';
import { branches } from '../../../electron/gitBranches.cjs';
import { worktrees } from '../../../electron/gitWorktrees.cjs';
import type {
  AuthorizedDirectoryEntry,
  RemoteProjectEntry,
  RemoteProjectBranchesResult,
  RemoteWorktreeInfo,
  RemoteBranchInfo,
} from '../../../packages/remote/src/computerA4.js';
import type { ComputerAuthorizedDirs } from './computerAuthorizedDirs.js';
const MAX_PROJECTS_PER_ROOT = 200;
async function hasGitMarker(dir: string): Promise<boolean> {
  try {
    await fs.lstat(path.join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}
export function createDecisionWorkspaces(authorizedDirs: ComputerAuthorizedDirs) {
  const options = { authorizedDirs };
  const git: {
    branches(
      dir: string,
    ): Promise<{
      current: string | null;
      detached: boolean;
      local: RemoteBranchInfo[];
      remote: { name: string }[];
    }>;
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
  } = { branches, worktrees };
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
  return { listProjects, getProjectBranches };
}
