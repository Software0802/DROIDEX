import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type {
  AuthorizedDirectoryEntry,
  ComputerAuthorizedDirsState,
} from '../../../packages/remote/src/computerA4.js';

type PathPlatform = 'win32' | 'posix';

const MAX_AUTHORIZED_DIRS = 64;
const MAX_PATH_LENGTH = 4_096;
const MAX_SYMLINK_DEPTH = 40;

const WINDOWS_RESERVED_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;
const WINDOWS_DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/;

const persistedAuthorizedDirsSchema = z
  .object({
    version: z.literal(1),
    directories: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            path: z.string().min(1).max(MAX_PATH_LENGTH),
            label: z.string().min(1).max(120),
            addedAt: z.number().finite(),
          })
          .strict(),
      )
      .max(MAX_AUTHORIZED_DIRS),
  })
  .strict();

class ComputerPathSecurityError extends Error {
  readonly code = 'path_not_authorized' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ComputerPathSecurityError';
  }
}

function currentPathPlatform(): PathPlatform {
  return process.platform === 'win32' ? 'win32' : 'posix';
}

function pathModuleFor(platform: PathPlatform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isUncOrDevicePath(raw: string): boolean {
  if (
    raw.startsWith('\\\\') ||
    raw.startsWith('//') ||
    raw.startsWith('\\/') ||
    raw.startsWith('/\\') ||
    raw.startsWith('\\??\\') ||
    raw.startsWith('/??/')
  ) {
    return true;
  }
  return false;
}

function hasTraversalSegment(raw: string): boolean {
  return raw.split(/[\\/]+/).some((segment) => segment === '..');
}

function hasWindowsReservedSegment(raw: string): boolean {
  const withoutDrive = WINDOWS_DRIVE_PREFIX.test(raw) ? raw.slice(3) : raw;
  return withoutDrive
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((segment) => WINDOWS_RESERVED_BASENAME.test(segment.trim()));
}

/**
 * Strips Windows verbatim drive prefix (`\\?\C:\...`) from OS-returned realpath
 * values while NEVER stripping UNC verbatim paths (`\\?\UNC\...`).
 * Raw user input is always rejected earlier if it contains `\\?\`.
 */
function normalizeOsRealPath(realPath: string, platform: PathPlatform): string {
  if (platform !== 'win32') return realPath;
  if (/^\\\\\?\\[A-Za-z]:\\/.test(realPath) || /^\\\?\?\\[A-Za-z]:\\/.test(realPath)) {
    return realPath.slice(4);
  }
  return realPath;
}

function normalizeForComparison(value: string, platform: PathPlatform): string {
  const mod = pathModuleFor(platform);
  const resolved = mod.resolve(value);
  if (platform === 'win32') {
    const trimmed = resolved.length > 3 ? resolved.replace(/\\+$/, '') : resolved;
    return trimmed.toLowerCase();
  }
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved;
}

function driveLetterOf(value: string): string | null {
  if (!WINDOWS_DRIVE_PREFIX.test(value)) return null;
  return value[0].toUpperCase();
}

function isFilesystemRoot(value: string, platform: PathPlatform): boolean {
  const mod = pathModuleFor(platform);
  const normalized = mod.resolve(value);
  return mod.dirname(normalized) === normalized;
}

/**
 * Strict syntax validator for remote path inputs (no filesystem I/O).
 * Rejects:
 * - empty / oversized / control characters / NUL bytes
 * - UNC paths (`\\server\share`, `//server/share`)
 * - Windows device / NT namespace prefixes (`\\?\`, `\\.\`, `\??\`)
 * - drive-relative Windows paths (`C:foo`) and alternate data streams (`C:\a:stream`)
 * - Windows reserved device names (`CON`, `NUL`, `PRN`, `AUX`, `COM1`..`LPT9`)
 * - explicit `..` traversal segments
 * - relative or drive-less root-relative paths
 */
export function validateRemotePathSyntax(
  rawPath: unknown,
  platform: PathPlatform = currentPathPlatform(),
): string {
  if (typeof rawPath !== 'string') {
    throw new ComputerPathSecurityError('Path must be a string.');
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) {
    throw new ComputerPathSecurityError('Path is empty or exceeds the maximum length.');
  }
  if (hasControlCharacters(rawPath)) {
    throw new ComputerPathSecurityError('Path contains invalid control characters.');
  }
  if (isUncOrDevicePath(trimmed)) {
    throw new ComputerPathSecurityError('UNC paths and device prefixes are not allowed.');
  }
  if (WINDOWS_DRIVE_RELATIVE.test(trimmed)) {
    throw new ComputerPathSecurityError('Drive-relative paths are not allowed.');
  }
  if (hasTraversalSegment(trimmed)) {
    throw new ComputerPathSecurityError('Path traversal segments ("..") are not allowed.');
  }

  if (platform === 'win32') {
    if (!WINDOWS_DRIVE_PREFIX.test(trimmed)) {
      throw new ComputerPathSecurityError('Windows path must include a local drive letter root.');
    }
    // Any colon after the leading drive letter (`C:`) is an Alternate Data Stream or invalid syntax.
    if (trimmed.slice(2).includes(':')) {
      throw new ComputerPathSecurityError(
        'Alternate data streams and extra colons are not allowed.',
      );
    }
    if (hasWindowsReservedSegment(trimmed)) {
      throw new ComputerPathSecurityError(
        'Windows reserved device names are not allowed in paths.',
      );
    }
    return path.win32.resolve(trimmed);
  }

  // POSIX runtime: reject Windows drive syntax and non-absolute paths.
  if (/^[A-Za-z]:/.test(trimmed)) {
    throw new ComputerPathSecurityError('Windows drive paths are not valid on this host.');
  }
  if (!trimmed.startsWith('/')) {
    throw new ComputerPathSecurityError('Path must be an absolute path.');
  }
  if (trimmed.includes('\\')) {
    throw new ComputerPathSecurityError('Backslashes are not allowed in POSIX paths.');
  }
  return path.posix.resolve(trimmed);
}

/**
 * Pure lexical containment check between a candidate path and a canonical root.
 * Enforces drive-letter equality on Windows and strict directory separator boundaries
 * so `/dev-evil` or `C:\dev-evil` never matches `/dev` or `C:\dev`.
 */
function isPathWithinRoot(
  rootPath: string,
  candidatePath: string,
  platform: PathPlatform = currentPathPlatform(),
): boolean {
  if (isUncOrDevicePath(rootPath) || isUncOrDevicePath(candidatePath)) return false;
  if (platform === 'win32') {
    const rootDrive = driveLetterOf(rootPath);
    const candidateDrive = driveLetterOf(candidatePath);
    if (!rootDrive || !candidateDrive || rootDrive !== candidateDrive) return false;
  }
  const normalizedRoot = normalizeForComparison(rootPath, platform);
  const normalizedCandidate = normalizeForComparison(candidatePath, platform);
  if (normalizedCandidate === normalizedRoot) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  return normalizedCandidate.startsWith(prefix);
}

/**
 * Validates `candidatePath` lexically against an authorized root list without touching disk.
 * Returns the matched root if allowed, or throws `ComputerPathSecurityError`.
 */
export function assertPathWithinAuthorizedRootsLexical(
  candidatePath: string,
  authorizedRoots: readonly string[],
  platform: PathPlatform = currentPathPlatform(),
): { root: string; normalizedPath: string } {
  const normalizedPath = validateRemotePathSyntax(candidatePath, platform);
  for (const root of authorizedRoots) {
    const normalizedRoot = validateRemotePathSyntax(root, platform);
    if (isPathWithinRoot(normalizedRoot, normalizedPath, platform)) {
      return { root: normalizedRoot, normalizedPath };
    }
  }
  throw new ComputerPathSecurityError(
    'Path is outside the host authorized development directories.',
  );
}

async function assertNoSymlinkEscapeWithinRoot(
  rootReal: string,
  candidateLexical: string,
  platform: PathPlatform,
): Promise<void> {
  const mod = pathModuleFor(platform);
  const rel = mod.relative(rootReal, candidateLexical);
  if (!rel) return;
  if (mod.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${mod.sep}`)) {
    throw new ComputerPathSecurityError('Path escapes authorized directory.');
  }

  const pending = rel.split(/[\\/]+/).filter(Boolean);
  const seen = new Set<string>();
  let current = rootReal;
  let depth = 0;

  while (pending.length > 0) {
    const segment = pending.shift();
    if (!segment) continue;
    const next = mod.join(current, segment);
    let stat;
    try {
      stat = await fs.lstat(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ComputerPathSecurityError('Directory does not exist inside authorized roots.');
      }
      throw new ComputerPathSecurityError('Could not inspect target directory.');
    }

    if (stat.isSymbolicLink()) {
      const seenKey = platform === 'win32' ? next.toLowerCase() : next;
      if (seen.has(seenKey)) {
        throw new ComputerPathSecurityError('Symlink loop detected inside authorized directory.');
      }
      seen.add(seenKey);
      depth += 1;
      if (depth > MAX_SYMLINK_DEPTH) {
        throw new ComputerPathSecurityError('Symlink chain exceeds maximum allowed depth.');
      }
      const linkTarget = await fs.readlink(next).catch(() => null);
      if (!linkTarget) {
        throw new ComputerPathSecurityError('Could not inspect symbolic link target.');
      }
      const cleanedLinkTarget = normalizeOsRealPath(linkTarget, platform);
      if (isUncOrDevicePath(cleanedLinkTarget) || WINDOWS_DRIVE_RELATIVE.test(cleanedLinkTarget)) {
        throw new ComputerPathSecurityError(
          'Symbolic link or junction points to a disallowed UNC or device path.',
        );
      }
      const resolvedLink = mod.isAbsolute(cleanedLinkTarget)
        ? mod.resolve(cleanedLinkTarget)
        : mod.resolve(mod.dirname(next), cleanedLinkTarget);
      let effectiveLinkTarget = resolvedLink;
      if (!isPathWithinRoot(rootReal, effectiveLinkTarget, platform)) {
        // Handle OS-level root aliases (e.g. macOS /var -> /private/var) by canonicalizing
        // the link target's parent directory without following a symlink that lives outside root.
        const targetParentReal = await fs
          .realpath(mod.dirname(resolvedLink))
          .then((value) => normalizeOsRealPath(value, platform))
          .catch(() => null);
        if (targetParentReal !== null) {
          effectiveLinkTarget = mod.join(targetParentReal, mod.basename(resolvedLink));
        }
      }
      if (!isPathWithinRoot(rootReal, effectiveLinkTarget, platform)) {
        throw new ComputerPathSecurityError(
          'Symbolic link or junction escapes the authorized development directory.',
        );
      }
      const nextRel = mod.relative(rootReal, effectiveLinkTarget);
      pending.unshift(...nextRel.split(/[\\/]+/).filter(Boolean));
      current = rootReal;
      continue;
    }

    if (platform === 'win32') {
      // Catch any NTFS reparse point/mount point whose realpath leaves rootReal even if lstat reports directory.
      const stepReal = normalizeOsRealPath(await fs.realpath(next), platform);
      if (!isPathWithinRoot(rootReal, stepReal, platform)) {
        throw new ComputerPathSecurityError(
          'Directory junction or reparse point escapes the authorized development directory.',
        );
      }
    }
    current = next;
  }
}

async function writeAtomically(filePath: string, payload: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${String(process.pid)}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const handle = await fs.open(temp, 'w', 0o600);
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temp, filePath);
}

interface ComputerAuthorizedDirsOptions {
  filePath: string;
  onChanged?: (state: ComputerAuthorizedDirsState) => void;
  now?: () => number;
  platform?: PathPlatform;
}

export interface ComputerAuthorizedDirs {
  load(): Promise<ComputerAuthorizedDirsState>;
  snapshot(): ComputerAuthorizedDirsState;
  addDirectory(rawPath: string, label?: string): Promise<ComputerAuthorizedDirsState>;
  removeDirectory(pathOrId: string): Promise<ComputerAuthorizedDirsState>;
  assertAuthorizedDirectory(
    rawPath: string,
  ): Promise<{ root: AuthorizedDirectoryEntry; resolvedPath: string }>;
  isAuthorizedDirectory(rawPath: string): Promise<boolean>;
  flush(): Promise<void>;
}

/**
 * Owns the Windows host's persistent list of authorized development root directories
 * and enforces strict filesystem path containment on all remote project/git/session requests.
 *
 * Adding or removing authorized roots is strictly local-host only; remote peers have
 * zero protocol capability to expand or alter this list.
 */
export function createComputerAuthorizedDirs(
  options: ComputerAuthorizedDirsOptions,
): ComputerAuthorizedDirs {
  const clock = options.now ?? Date.now;
  const platform = options.platform ?? currentPathPlatform();
  const mod = pathModuleFor(platform);

  let directories: AuthorizedDirectoryEntry[] = [];
  let loaded = false;
  let writes: Promise<void> = Promise.resolve();

  function snapshot(): ComputerAuthorizedDirsState {
    return {
      directories: directories.map((entry) => ({ ...entry })),
    };
  }

  function persist(): Promise<void> {
    const payload = `${JSON.stringify({ version: 1, directories })}\n`;
    const run = writes.then(() => writeAtomically(options.filePath, payload));
    writes = run.catch(() => undefined);
    return run;
  }

  async function load(): Promise<ComputerAuthorizedDirsState> {
    if (loaded) return snapshot();
    loaded = true;
    try {
      const raw = await fs.readFile(options.filePath, 'utf8');
      const parsed = persistedAuthorizedDirsSchema.parse(JSON.parse(raw));
      directories = parsed.directories.map((entry) => ({ ...entry }));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Fail closed on corrupt config file: authorize no directories.
        directories = [];
      }
    }
    return snapshot();
  }

  async function addDirectory(
    rawPath: string,
    label?: string,
  ): Promise<ComputerAuthorizedDirsState> {
    await load();
    const lexical = validateRemotePathSyntax(rawPath, platform);
    if (isFilesystemRoot(lexical, platform)) {
      throw new ComputerPathSecurityError(
        'Cannot authorize an entire drive or filesystem root. Choose a specific development folder.',
      );
    }

    let real: string;
    try {
      real = normalizeOsRealPath(await fs.realpath(lexical), platform);
    } catch {
      throw new ComputerPathSecurityError('Authorized directory does not exist on this host.');
    }
    if (isUncOrDevicePath(real) || isFilesystemRoot(real, platform)) {
      throw new ComputerPathSecurityError(
        'Authorized directory must resolve to a local non-root folder.',
      );
    }
    const stat = await fs.stat(real).catch(() => null);
    if (!stat?.isDirectory()) {
      throw new ComputerPathSecurityError('Authorized path must be a real directory.');
    }

    const normalizedKey = normalizeForComparison(real, platform);
    const existing = directories.find(
      (entry) => normalizeForComparison(entry.path, platform) === normalizedKey,
    );
    const trimmedLabel = label?.trim().slice(0, 120);
    const cleanedLabel =
      (trimmedLabel && trimmedLabel.length > 0 ? trimmedLabel : undefined) ??
      (mod.basename(real) || real);
    if (existing) {
      if (label && label.trim() && existing.label !== cleanedLabel) {
        existing.label = cleanedLabel;
        await persist();
        const next = snapshot();
        options.onChanged?.(next);
        return next;
      }
      return snapshot();
    }

    if (directories.length >= MAX_AUTHORIZED_DIRS) {
      throw new ComputerPathSecurityError(
        `At most ${String(MAX_AUTHORIZED_DIRS)} authorized directories can be configured.`,
      );
    }

    directories = [
      ...directories,
      {
        id: crypto.randomUUID(),
        path: real,
        label: cleanedLabel,
        addedAt: clock(),
      },
    ];
    await persist();
    const next = snapshot();
    options.onChanged?.(next);
    return next;
  }

  async function removeDirectory(pathOrId: string): Promise<ComputerAuthorizedDirsState> {
    await load();
    if (typeof pathOrId !== 'string' || !pathOrId.trim()) {
      throw new ComputerPathSecurityError('Specify an authorized directory ID or path to remove.');
    }
    const trimmed = pathOrId.trim();
    const before = directories.length;
    let normalizedTarget: string | null = null;
    try {
      normalizedTarget = normalizeForComparison(
        normalizeOsRealPath(await fs.realpath(trimmed), platform),
        platform,
      );
    } catch {
      try {
        normalizedTarget = normalizeForComparison(
          validateRemotePathSyntax(trimmed, platform),
          platform,
        );
      } catch {
        normalizedTarget = null;
      }
    }
    directories = directories.filter((entry) => {
      if (entry.id === trimmed) return false;
      if (
        normalizedTarget !== null &&
        normalizeForComparison(entry.path, platform) === normalizedTarget
      ) {
        return false;
      }
      return true;
    });
    if (directories.length !== before) {
      await persist();
      const next = snapshot();
      options.onChanged?.(next);
      return next;
    }
    return snapshot();
  }

  async function assertAuthorizedDirectory(
    rawPath: string,
  ): Promise<{ root: AuthorizedDirectoryEntry; resolvedPath: string }> {
    await load();
    const lexical = validateRemotePathSyntax(rawPath, platform);
    if (directories.length === 0) {
      throw new ComputerPathSecurityError(
        'No authorized development directories are configured on this host.',
      );
    }

    const resolvedRoots: { entry: AuthorizedDirectoryEntry; rootReal: string }[] = [];
    for (const entry of directories) {
      try {
        const rootReal = normalizeOsRealPath(await fs.realpath(entry.path), platform);
        if (isUncOrDevicePath(rootReal)) continue;
        const stat = await fs.stat(rootReal);
        if (!stat.isDirectory()) continue;
        resolvedRoots.push({ entry, rootReal });
      } catch {
        continue;
      }
    }
    if (resolvedRoots.length === 0) {
      throw new ComputerPathSecurityError(
        'No accessible authorized development directories are available on this host.',
      );
    }

    // Check component-by-component symlink/junction escape whenever the lexical input
    // (or its real parent directory, e.g. macOS /var -> /private/var) sits inside a root.
    const parentReal = await fs
      .realpath(mod.dirname(lexical))
      .then((value) => normalizeOsRealPath(value, platform))
      .catch(() => null);
    const parentAnchored = parentReal !== null ? mod.join(parentReal, mod.basename(lexical)) : null;
    for (const { rootReal } of resolvedRoots) {
      if (isPathWithinRoot(rootReal, lexical, platform)) {
        await assertNoSymlinkEscapeWithinRoot(rootReal, lexical, platform);
      } else if (parentAnchored && isPathWithinRoot(rootReal, parentAnchored, platform)) {
        await assertNoSymlinkEscapeWithinRoot(rootReal, parentAnchored, platform);
      }
    }

    let targetReal: string;
    try {
      targetReal = normalizeOsRealPath(await fs.realpath(lexical), platform);
    } catch {
      throw new ComputerPathSecurityError(
        'Directory does not exist or is not accessible inside authorized development directories.',
      );
    }
    if (isUncOrDevicePath(targetReal) || WINDOWS_DRIVE_RELATIVE.test(targetReal)) {
      throw new ComputerPathSecurityError(
        'Resolved path escapes to a disallowed UNC or device location.',
      );
    }

    const targetStat = await fs.stat(targetReal).catch(() => null);
    if (!targetStat?.isDirectory()) {
      throw new ComputerPathSecurityError('Target path must be an existing directory.');
    }

    // Prefer the most specific (longest) authorized root that contains targetReal.
    let bestMatch: { entry: AuthorizedDirectoryEntry; rootReal: string } | null = null;
    for (const item of resolvedRoots) {
      if (!isPathWithinRoot(item.rootReal, targetReal, platform)) continue;
      if (!bestMatch || item.rootReal.length > bestMatch.rootReal.length) {
        bestMatch = item;
      }
    }
    if (!bestMatch) {
      throw new ComputerPathSecurityError(
        'Path is outside the host authorized development directories.',
      );
    }

    await assertNoSymlinkEscapeWithinRoot(bestMatch.rootReal, targetReal, platform);
    return { root: { ...bestMatch.entry }, resolvedPath: targetReal };
  }

  async function isAuthorizedDirectory(rawPath: string): Promise<boolean> {
    try {
      await assertAuthorizedDirectory(rawPath);
      return true;
    } catch {
      return false;
    }
  }

  return {
    load,
    snapshot,
    addDirectory,
    removeDirectory,
    assertAuthorizedDirectory,
    isAuthorizedDirectory,
    flush: () => writes,
  };
}
