import { existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dedicatedBotsRoot, dedicatedDataRoot } from '../dedicatedDir/index.js';
import { droidexHistoryDir, droidexUserDataDir } from '../droidexPaths.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { repositoryRoot } from '../gitWorktrees.js';
import { repositoryHome } from '../repositoryHome.js';
import { isPathInside } from '../usage/isPathInside.js';
import { BOT_STATE_DIR } from './botDirectory.js';

// The folders a child may work in, each named by its canonical path.

/** Holds each Bot's dedicated folder (`~/.droidex/bot/` or `~/.droidex/profiles/dev/bot/`). */
export const botFolder = () => canonicalPath(dedicatedBotsRoot());

/** Pre-B3 legacy home root, retained for migration and containment checks. */
export const legacyBotHomeFolder = () => canonicalPath(join(droidexUserDataDir(), 'bot', 'home'));

/** The user has to let Bot work in this folder, by answering a card or in Customize. */
export class FolderGrantError extends Error {
  constructor(readonly folder: string) {
    super(`The user has not let you work in ${folder}.`);
  }
}

/** Whether the folder is for passing work or the Bot's `own`, and so holds none of the user's files. */
export function isScratchFolder(folder: string, own: string | undefined): boolean {
  if (own !== undefined && pathWithin(canonicalPath(own), folder)) return true;
  return [canonicalPath(tmpdir()), canonicalPath('/tmp')].some((parent) =>
    isPathInside(parent, folder),
  );
}

/** Refuses the folder another Bot works in, the root holding them all, and any `.state/` folder. */
export function requireNotAnotherBots(folder: string, own: string | undefined): void {
  const canonical = canonicalPath(folder);
  const canonicalOwn = own !== undefined ? canonicalPath(own) : undefined;
  const ownState =
    canonicalOwn !== undefined ? canonicalPath(join(canonicalOwn, BOT_STATE_DIR)) : undefined;
  if (ownState !== undefined && pathWithin(ownState, canonical))
    throw new Error(`${folder} holds DROIDEX's internal Bot state, so no agent may work in it.`);
  const isOwn = canonicalOwn !== undefined && pathWithin(canonicalOwn, canonical);
  if (
    !isOwn &&
    (pathWithin(botFolder(), canonical) || pathWithin(legacyBotHomeFolder(), canonical))
  )
    throw new Error(`${folder} belongs to another Bot. Work in your own folder.`);
}

/** Whether the folder is a Git checkout or a plain one. Throws when no child may work in it. */
export async function folderKind(folder: string): Promise<'checkout' | 'plain'> {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(`There is no folder ${folder}.`);
  const canonical = canonicalPath(folder);
  const botsRoot = botFolder();
  const legacyRoot = legacyBotHomeFolder();
  const inBotHomes = isPathInside(botsRoot, canonical) || isPathInside(legacyRoot, canonical);
  // Even inside a Bot's own folder, `.state` is sidecar-only.
  if (inBotHomes) {
    const root = isPathInside(botsRoot, canonical) ? botsRoot : legacyRoot;
    const relParts = canonical.slice(root.length).split(/[\\/]/).filter(Boolean);
    if (relParts[1] === BOT_STATE_DIR) {
      throw new Error(
        `${folder} holds DROIDEX's internal Bot state, so no agent may work anywhere in it.`,
      );
    }
  }
  const holdsOurData = [droidexUserDataDir(), droidexHistoryDir(), dedicatedDataRoot().root]
    .map((path) => canonicalPath(path))
    .some((data) => pathWithin(canonical, data) || pathWithin(data, canonical));
  if (holdsOurData && !inBotHomes)
    throw new Error(
      `${folder} holds DROIDEX's own data, so no agent may work anywhere in it. Choose another folder.`,
    );
  // Read from the disk: Git gives the same empty answer when it is slow or refuses the folder.
  if (repositoryHome(folder) === folder && !existsSync(join(folder, '.git'))) return 'plain';
  const root = await repositoryRoot(folder);
  if (root === folder) return 'checkout';
  throw new Error(
    root
      ? `${folder} is inside the Git repository ${root}. Choose that folder instead.`
      : `Git could not read the repository that ${folder} is in.`,
  );
}
