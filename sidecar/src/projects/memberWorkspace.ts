import { git } from '../gitWorktrees.js';
import { prepareMemberDependencies } from './memberDependencies.js';
import { createThreadWorkspace, removeThreadWorkspace } from './threadWorkspace.js';

export async function createMemberWorkspace(
  request: Parameters<typeof createThreadWorkspace>[0],
  requireCurrent: () => void,
) {
  const seed = await git(request.cwd, [
    'config',
    '--worktree',
    '--get',
    'droidex.dependencySeed',
  ]).catch(() => '');
  requireCurrent();
  const workspace = await createThreadWorkspace({
    ...request,
    ...(seed ? { withoutHooks: true } : {}),
  });
  let discardDependencies: (() => Promise<void>) | undefined;
  const remove = async () => {
    await discardDependencies?.();
    await removeThreadWorkspace(request.cwd, workspace);
  };
  try {
    requireCurrent();
    discardDependencies = await prepareMemberDependencies(workspace.cwd, seed, requireCurrent);
    requireCurrent();
    return { ...workspace, remove };
  } catch (error) {
    await remove().catch((failure: unknown) => {
      console.warn('Could not remove unused member worktree:', failure);
    });
    throw error;
  }
}
