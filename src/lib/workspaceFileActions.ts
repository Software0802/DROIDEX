import { authorizeFilesRoot, desktopApi, openFileDefault, revealFile } from './desktop';
import { isWorkspaceFilePath, pathFileName, relativeWorkspaceFilePath } from './pathDisplay';

/** Preview and reveal must ask for the same workspace even through a directory alias. */
export async function workspaceDocument(path: string, cwd?: string) {
  if (!cwd) return null;
  // Keep the host's symlink checks for paths that start inside the workspace.
  if (isWorkspaceFilePath(path, [cwd])) return { root: cwd, path };

  // Unlike workspace discovery, a failed lookup cannot fall back to attachment access.
  const api = desktopApi();
  if (!api) throw new Error('Files are only available in the desktop app.');
  const root = await api.canonicalPath(cwd);
  const target = await api.canonicalPath(path, root);
  if (!isWorkspaceFilePath(target, [root])) return null;

  // An external link cannot follow a file symlink outside its own folder.
  const parent = await api.canonicalPath(path.slice(0, -pathFileName(path).length), root);
  if (!isWorkspaceFilePath(target, [parent])) throw new Error('symlink escapes root');
  return { root, path: target };
}

async function authorizedWorkspaceFile(cwd: string, path: string) {
  return {
    accessToken: await authorizeFilesRoot(cwd),
    relative: relativeWorkspaceFilePath(path, cwd),
  };
}

/** Opens a workspace file with the operating system's default application. */
export async function openWorkspaceFile(cwd: string, path: string): Promise<void> {
  const { accessToken, relative } = await authorizedWorkspaceFile(cwd, path);
  await openFileDefault(accessToken, relative);
}

/** Reveals a workspace file in the operating system's file manager. */
export async function revealWorkspaceFile(cwd: string, path: string): Promise<void> {
  const { accessToken, relative } = await authorizedWorkspaceFile(cwd, path);
  await revealFile(accessToken, relative);
}
