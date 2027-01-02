import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ComputerGitFilesErrorCode,
  ComputerRemoteFileEol,
} from '../../../packages/remote/src/computerGitFiles.js';

export type PathPlatform = 'win32' | 'posix';

export const BINARY_PROBE_BYTES = 8 * 1024;
const MAX_PATH_LENGTH = 4_096;
const MAX_SYMLINK_DEPTH = 40;
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;
const WINDOWS_DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/;
const WINDOWS_RESERVED_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const GIT_REF_INVALID_CHARS = /[\x00-\x1f\x7f ~^:?*[\]\\]/;

export class ComputerGitFilesError extends Error {
  constructor(
    readonly code: ComputerGitFilesErrorCode | 'invalid_request',
    message: string,
  ) {
    super(message);
    this.name = 'ComputerGitFilesError';
  }
}

export function currentPathPlatform(): PathPlatform {
  return process.platform === 'win32' ? 'win32' : 'posix';
}

function pathModuleFor(platform: PathPlatform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isUncOrDevicePath(raw: string): boolean {
  return (
    raw.startsWith('\\\\') ||
    raw.startsWith('//') ||
    raw.startsWith('\\/') ||
    raw.startsWith('/\\') ||
    raw.startsWith('\\??\\') ||
    raw.startsWith('/??/')
  );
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
 * Strips Windows verbatim drive prefix (`\\?\C:\...`) returned by OS `realpath`
 * calls while never stripping verbatim UNC prefixes (`\\?\UNC\...`).
 */
export function normalizeOsRealPath(realPath: string, platform = currentPathPlatform()): string {
  if (platform !== 'win32') return realPath;
  if (/^\\\\\?\\[A-Za-z]:\\/.test(realPath) || /^\\\?\?\\[A-Za-z]:\\/.test(realPath)) {
    return realPath.slice(4);
  }
  return realPath;
}

export function normalizePathForComparison(
  value: string,
  platform = currentPathPlatform(),
): string {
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
 * Strict lexical check for a workspace path sent by a remote client.
 * Mirrors A4's authorized-directory syntax checks so paths rejected on Windows
 * (UNC, device prefixes, drive-relative, NTFS ADS, `..`, reserved names) are
 * also rejected deterministically on every platform.
 */
export function validateWorkspacePathSyntax(
  rawPath: string,
  platform = currentPathPlatform(),
): string {
  if (typeof rawPath !== 'string') {
    throw new ComputerGitFilesError('path_not_authorized', 'Workspace path must be a string.');
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH) {
    throw new ComputerGitFilesError('path_not_authorized', 'Invalid workspace path.');
  }
  if (hasControlCharacters(trimmed)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Workspace path contains forbidden control characters.',
    );
  }
  if (isUncOrDevicePath(trimmed)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'UNC network paths and Windows device prefixes are not allowed.',
    );
  }
  if (WINDOWS_DRIVE_RELATIVE.test(trimmed)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Drive-relative Windows paths are not allowed.',
    );
  }
  if (hasTraversalSegment(trimmed)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Path traversal segments ("..") are not allowed.',
    );
  }
  if (hasWindowsReservedSegment(trimmed)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Windows reserved device names are not allowed in paths.',
    );
  }
  const afterDrive = WINDOWS_DRIVE_PREFIX.test(trimmed) ? trimmed.slice(2) : trimmed;
  if (afterDrive.includes(':')) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Colons and alternate data streams are not allowed in paths.',
    );
  }
  const mod = pathModuleFor(platform);
  if (platform === 'win32') {
    if (!WINDOWS_DRIVE_PREFIX.test(trimmed)) {
      throw new ComputerGitFilesError(
        'path_not_authorized',
        'Windows workspace paths must be absolute drive paths.',
      );
    }
  } else if (WINDOWS_DRIVE_PREFIX.test(trimmed) || !trimmed.startsWith('/')) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Workspace path must be an absolute path on the host platform.',
    );
  }
  const resolved = mod.resolve(trimmed);
  if (isFilesystemRoot(resolved, platform)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Filesystem root cannot be used as a workspace path.',
    );
  }
  return resolved;
}

export function isPathWithinRoot(
  rootReal: string,
  candidate: string,
  platform = currentPathPlatform(),
): boolean {
  if (platform === 'win32') {
    const rootDrive = driveLetterOf(rootReal);
    const candDrive = driveLetterOf(candidate);
    if (!rootDrive || !candDrive || rootDrive !== candDrive) return false;
  }
  const normRoot = normalizePathForComparison(rootReal, platform);
  const normCand = normalizePathForComparison(candidate, platform);
  if (normCand === normRoot) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normCand.startsWith(prefix);
}

/**
 * Walks every existing path component beneath `rootReal` and rejects any symlink
 * or Windows junction/reparse point whose target escapes `rootReal`.
 */
export async function assertNoSymlinkEscapeWithinRoot(
  rootReal: string,
  targetLexical: string,
  options?: { platform?: PathPlatform; forbidFinalSymlink?: boolean },
): Promise<void> {
  const platform = options?.platform ?? currentPathPlatform();
  const mod = pathModuleFor(platform);
  if (!isPathWithinRoot(rootReal, targetLexical, platform)) {
    throw new ComputerGitFilesError('path_not_authorized', 'Path escapes the authorized root.');
  }
  const rel = mod.relative(rootReal, targetLexical);
  if (!rel) return;

  const pending = rel.split(/[\\/]+/).filter(Boolean);
  const seen = new Set<string>();
  let current = rootReal;
  let followed = 0;

  while (pending.length > 0) {
    const segment = pending.shift()!;
    const isFinal = pending.length === 0;
    const candidate = mod.join(current, segment);
    let stat: fsSync.Stats;
    try {
      stat = await fs.lstat(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }

    const isSymlink = stat.isSymbolicLink();
    // On Windows, NTFS directory junctions may not report `isSymbolicLink()`
    // consistently across all Node/libuv combinations, so also compare realpath.
    if (isSymlink || (platform === 'win32' && stat.isDirectory())) {
      if (isSymlink && isFinal && options?.forbidFinalSymlink) {
        throw new ComputerGitFilesError(
          'path_not_authorized',
          'Writing through a symbolic link is not allowed.',
        );
      }
      if (isSymlink) {
        const key = normalizePathForComparison(candidate, platform);
        if (seen.has(key)) {
          throw new ComputerGitFilesError('path_not_authorized', 'Symbolic link loop detected.');
        }
        seen.add(key);
        followed += 1;
        if (followed > MAX_SYMLINK_DEPTH) {
          throw new ComputerGitFilesError(
            'path_not_authorized',
            'Symbolic link chain exceeds maximum depth.',
          );
        }
        const linkTarget = await fs.readlink(candidate);
        const resolved = mod.isAbsolute(linkTarget)
          ? mod.resolve(linkTarget)
          : mod.resolve(mod.dirname(candidate), linkTarget);
        const normalizedResolved = normalizeOsRealPath(resolved, platform);
        if (
          isUncOrDevicePath(normalizedResolved) ||
          !isPathWithinRoot(rootReal, normalizedResolved, platform)
        ) {
          throw new ComputerGitFilesError(
            'path_not_authorized',
            'Symbolic link points outside the authorized workspace.',
          );
        }
        const nextRel = mod.relative(rootReal, normalizedResolved);
        pending.unshift(...nextRel.split(/[\\/]+/).filter(Boolean));
        current = rootReal;
        continue;
      }

      const realDir = normalizeOsRealPath(await fs.realpath(candidate), platform);
      if (isUncOrDevicePath(realDir) || !isPathWithinRoot(rootReal, realDir, platform)) {
        throw new ComputerGitFilesError(
          'path_not_authorized',
          'Directory junction points outside the authorized workspace.',
        );
      }
    }

    current = candidate;
  }
}

/**
 * Validates that `rawWorkspacePath` is a real directory strictly contained in at
 * least one directory from `authorizedRoots`, with zero traversal, UNC, cross-drive,
 * or symlink/junction escapes.
 */
export async function assertWorkspaceWithinAuthorizedRoots(
  rawWorkspacePath: string,
  authorizedRoots: readonly string[],
  platform = currentPathPlatform(),
): Promise<string> {
  const lexical = validateWorkspacePathSyntax(rawWorkspacePath, platform);
  if (authorizedRoots.length === 0) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'No authorized development directories are configured on this host.',
    );
  }
  const mod = pathModuleFor(platform);
  const resolvedRoots: string[] = [];
  for (const root of authorizedRoots) {
    try {
      const rootReal = normalizeOsRealPath(await fs.realpath(root), platform);
      if (isUncOrDevicePath(rootReal)) continue;
      const stat = await fs.stat(rootReal);
      if (stat.isDirectory()) resolvedRoots.push(rootReal);
    } catch {
      continue;
    }
  }
  if (resolvedRoots.length === 0) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'No accessible authorized development directories are available on this host.',
    );
  }

  const parentReal = await fs
    .realpath(mod.dirname(lexical))
    .then((value) => normalizeOsRealPath(value, platform))
    .catch(() => null);
  const parentAnchored = parentReal !== null ? mod.join(parentReal, mod.basename(lexical)) : null;

  for (const rootReal of resolvedRoots) {
    if (isPathWithinRoot(rootReal, lexical, platform)) {
      await assertNoSymlinkEscapeWithinRoot(rootReal, lexical, { platform });
    } else if (parentAnchored && isPathWithinRoot(rootReal, parentAnchored, platform)) {
      await assertNoSymlinkEscapeWithinRoot(rootReal, parentAnchored, { platform });
    }
  }

  let targetReal: string;
  try {
    targetReal = normalizeOsRealPath(await fs.realpath(lexical), platform);
  } catch {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Workspace directory does not exist or is not accessible inside authorized directories.',
    );
  }
  if (isUncOrDevicePath(targetReal) || WINDOWS_DRIVE_RELATIVE.test(targetReal)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Resolved workspace path escapes to a disallowed location.',
    );
  }
  const stat = await fs.stat(targetReal).catch(() => null);
  if (!stat?.isDirectory()) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Workspace path must be an existing directory.',
    );
  }

  let bestRoot: string | null = null;
  for (const rootReal of resolvedRoots) {
    if (!isPathWithinRoot(rootReal, targetReal, platform)) continue;
    if (!bestRoot || rootReal.length > bestRoot.length) bestRoot = rootReal;
  }
  if (!bestRoot) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Workspace path is outside the authorized development directories.',
    );
  }
  await assertNoSymlinkEscapeWithinRoot(bestRoot, targetReal, { platform });
  return targetReal;
}

/**
 * Validates a workspace-relative path (file or git pathspec) and returns its
 * normalized POSIX form (`a/b/c.ts`) and path segments.
 *
 * Strictly rejects:
 * - absolute paths (POSIX `/...` or Windows `C:\...`)
 * - UNC paths (`\\server\share`, `//server/share`) and device prefixes
 * - drive-relative paths (`C:foo`) and NTFS alternate data streams (`foo:bar`)
 * - traversal segments (`..`) and control/NUL characters
 * - Windows reserved basenames (`CON`, `NUL`, `AUX.txt`, `COM1`, ...)
 * - `.git` metadata directory access (`.git`, `.git/config`, `sub/.git/...`)
 */
export function validateRelativeWorkspacePath(
  rawRelativePath: string,
  options?: { allowGitMetadata?: boolean },
): { posixPath: string; segments: string[] } {
  if (typeof rawRelativePath !== 'string') {
    throw new ComputerGitFilesError('path_not_authorized', 'File path must be a string.');
  }
  if (!rawRelativePath || rawRelativePath.length > MAX_PATH_LENGTH) {
    throw new ComputerGitFilesError('path_not_authorized', 'File path is empty or too long.');
  }
  if (hasControlCharacters(rawRelativePath)) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'File path contains forbidden control characters.',
    );
  }
  if (
    isUncOrDevicePath(rawRelativePath) ||
    WINDOWS_DRIVE_PREFIX.test(rawRelativePath) ||
    WINDOWS_DRIVE_RELATIVE.test(rawRelativePath) ||
    rawRelativePath.startsWith('/') ||
    rawRelativePath.startsWith('\\')
  ) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Absolute, cross-drive, and UNC file paths are not allowed.',
    );
  }
  if (rawRelativePath.includes(':')) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Drive letters and alternate data streams are not allowed in relative file paths.',
    );
  }

  const rawSegments = rawRelativePath.split(/[\\/]+/);
  const segments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      throw new ComputerGitFilesError(
        'path_not_authorized',
        'Path traversal ("..") is not allowed.',
      );
    }
    if (WINDOWS_RESERVED_BASENAME.test(segment.trim())) {
      throw new ComputerGitFilesError(
        'path_not_authorized',
        'Windows reserved device names are not allowed in file paths.',
      );
    }
    if (!options?.allowGitMetadata && segment.toLowerCase() === '.git') {
      throw new ComputerGitFilesError(
        'path_not_authorized',
        'Direct access to .git internal metadata is not allowed.',
      );
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new ComputerGitFilesError('path_not_authorized', 'File path must name a file.');
  }
  return { posixPath: segments.join('/'), segments };
}

/**
 * Resolves a validated relative path inside an already-canonicalized workspace
 * root, enforcing component-by-component symlink containment and realpath bounds.
 */
export async function resolveSafeFileInWorkspace(
  canonicalWorkspaceRoot: string,
  rawRelativePath: string,
  options?: { forWrite?: boolean; platform?: PathPlatform },
): Promise<{
  workspaceRoot: string;
  relativePath: string;
  absolutePath: string;
}> {
  const platform = options?.platform ?? currentPathPlatform();
  const mod = pathModuleFor(platform);
  const { posixPath, segments } = validateRelativeWorkspacePath(rawRelativePath);
  const workspaceReal = normalizeOsRealPath(await fs.realpath(canonicalWorkspaceRoot), platform);
  const targetLexical = mod.join(workspaceReal, ...segments);

  if (!isPathWithinRoot(workspaceReal, targetLexical, platform)) {
    throw new ComputerGitFilesError('path_not_authorized', 'File path escapes workspace root.');
  }
  await assertNoSymlinkEscapeWithinRoot(workspaceReal, targetLexical, {
    platform,
    forbidFinalSymlink: options?.forWrite === true,
  });

  try {
    const targetReal = normalizeOsRealPath(await fs.realpath(targetLexical), platform);
    if (isUncOrDevicePath(targetReal) || !isPathWithinRoot(workspaceReal, targetReal, platform)) {
      throw new ComputerGitFilesError(
        'path_not_authorized',
        'Symbolic link escapes workspace root.',
      );
    }
    return { workspaceRoot: workspaceReal, relativePath: posixPath, absolutePath: targetReal };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // File does not yet exist; verify the nearest existing ancestor stays inside root.
      let ancestor = mod.dirname(targetLexical);
      while (ancestor !== workspaceReal && isPathWithinRoot(workspaceReal, ancestor, platform)) {
        try {
          const ancestorReal = normalizeOsRealPath(await fs.realpath(ancestor), platform);
          if (!isPathWithinRoot(workspaceReal, ancestorReal, platform)) {
            throw new ComputerGitFilesError(
              'path_not_authorized',
              'Parent directory symlink escapes workspace root.',
            );
          }
          break;
        } catch (ancestorErr) {
          if ((ancestorErr as NodeJS.ErrnoException).code !== 'ENOENT') throw ancestorErr;
          const next = mod.dirname(ancestor);
          if (next === ancestor) break;
          ancestor = next;
        }
      }
      return { workspaceRoot: workspaceReal, relativePath: posixPath, absolutePath: targetLexical };
    }
    throw error;
  }
}

export async function openSafeRegularFile(
  absolutePath: string,
): Promise<{ handle: fs.FileHandle; stat: fsSync.BigIntStats }> {
  const noFollow = process.platform === 'win32' ? 0 : fsSync.constants.O_NOFOLLOW;
  const pathStatBefore = await fs.lstat(absolutePath, { bigint: true });
  if (pathStatBefore.isSymbolicLink()) {
    throw new ComputerGitFilesError(
      'path_not_authorized',
      'Direct access to symbolic links is not allowed.',
    );
  }
  const handle = await fs.open(absolutePath, fsSync.constants.O_RDONLY | noFollow);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) {
      throw new ComputerGitFilesError('invalid_request', 'Target path is not a regular file.');
    }
    const pathStatAfter = await fs.lstat(absolutePath, { bigint: true });
    if (pathStatAfter.isSymbolicLink() || stat.dev !== pathStatAfter.dev || stat.ino !== pathStatAfter.ino) {
      throw new ComputerGitFilesError('invalid_request', 'File changed while opening.');
    }
    return { handle, stat };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function hasKnownBinaryMagic(buf: Buffer): boolean {
  if (buf.length >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return true;
    }
  }
  if (buf.length >= 4) {
    // PDF (%PDF), ZIP (PK\x03\x04), ELF (\x7fELF), WASM (\x00asm)
    if (
      (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) ||
      (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) ||
      (buf[0] === 0x00 && buf[1] === 0x61 && buf[2] === 0x73 && buf[3] === 0x6d)
    ) {
      return true;
    }
  }
  if (buf.length >= 3) {
    // JPEG (FF D8 FF), GZIP (1F 8B)
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
    if (buf[0] === 0x1f && buf[1] === 0x8b) return true;
  }
  return false;
}

/**
 * Strips up to 3 trailing bytes of a possibly truncated multi-byte UTF-8 sequence
 * when probing only a prefix of a larger file.
 */
function trimTruncatedUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  let end = buf.length;
  let continuationCount = 0;
  while (end > 0 && continuationCount < 3 && (buf[end - 1] & 0xc0) === 0x80) {
    end -= 1;
    continuationCount += 1;
  }
  if (end > 0) {
    const lead = buf[end - 1];
    const expectedLen =
      (lead & 0x80) === 0
        ? 1
        : (lead & 0xe0) === 0xc0
          ? 2
          : (lead & 0xf0) === 0xe0
            ? 3
            : (lead & 0xf8) === 0xf0
              ? 4
              : 1;
    if (continuationCount + 1 < expectedLen) {
      return buf.subarray(0, end - 1);
    }
  }
  return buf;
}

export function isBinaryBuffer(buf: Buffer, totalSizeBytes = buf.length): boolean {
  if (buf.length === 0) return false;
  const sample = buf.length > BINARY_PROBE_BYTES ? buf.subarray(0, BINARY_PROBE_BYTES) : buf;
  if (sample.includes(0) || hasKnownBinaryMagic(sample)) return true;
  const toDecode = totalSizeBytes > sample.length ? trimTruncatedUtf8Tail(sample) : sample;
  try {
    utf8FatalDecoder.decode(toDecode);
    return false;
  } catch {
    return true;
  }
}

export function detectTextEol(text: string): ComputerRemoteFileEol {
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0x0a) {
      if (i > 0 && text.charCodeAt(i - 1) === 0x0d) crlf += 1;
      else lf += 1;
    }
  }
  if (crlf > 0 && lf > 0) return 'mixed';
  if (crlf > 0) return 'crlf';
  if (lf > 0) return 'lf';
  return 'none';
}

export function detectTextEncoding(buf: Buffer): 'utf-8' | 'utf-8-bom' {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return 'utf-8-bom';
  }
  return 'utf-8';
}

export function sha256HexBuffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function decodeStrictUtf8(buf: Buffer): string | null {
  try {
    return utf8FatalDecoder.decode(buf);
  } catch {
    return null;
  }
}

export function validateGitRefName(rawRef: string, label = 'ref'): string {
  const ref = rawRef.trim();
  if (
    !ref ||
    ref.length > 256 ||
    ref.startsWith('-') ||
    ref.startsWith('/') ||
    ref.endsWith('/') ||
    ref.endsWith('.') ||
    ref.endsWith('.lock') ||
    ref.includes('..') ||
    ref.includes('//') ||
    ref.includes('@{') ||
    ref === '@' ||
    GIT_REF_INVALID_CHARS.test(ref)
  ) {
    throw new ComputerGitFilesError('invalid_request', `Invalid Git ${label} name.`);
  }
  return ref;
}

export function validateGitRemoteName(rawRemote: string): string {
  const remote = rawRemote.trim();
  if (
    !remote ||
    remote.length > 128 ||
    remote.startsWith('-') ||
    remote.includes('://') ||
    GIT_REF_INVALID_CHARS.test(remote)
  ) {
    throw new ComputerGitFilesError('invalid_request', 'Invalid Git remote name.');
  }
  return remote;
}
