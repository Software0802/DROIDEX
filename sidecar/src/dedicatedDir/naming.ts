import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomically } from '../projects/atomicWrite.js';

/**
 * Windows forbids these device names both bare (`CON`) and with any extension
 * (`CON.txt`, `nul.json`, `COM1.foo`), case-insensitively.
 */
const WINDOWS_RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
/** Characters forbidden in filenames on Windows or POSIX (separators, ADS colon). */
const FORBIDDEN_CHARS = /[<>:"/\\|?*]/g;

function replaceForbiddenAndControlChars(text: string): string {
  let out = '';
  for (const ch of text.replace(FORBIDDEN_CHARS, '-')) {
    const code = ch.charCodeAt(0);
    out += code < 0x20 || code === 0x7f ? '-' : ch;
  }
  return out;
}
/** Default max UTF-16 code units for a directory segment (well under NTFS 255 / ext4 255 bytes). */
const DEFAULT_MAX_SEGMENT_UNITS = 64;
/** Max UTF-8 bytes for a directory segment so CJK names stay well under 255-byte filesystem caps. */
const DEFAULT_MAX_SEGMENT_BYTES = 120;
/** Default conservative Windows MAX_PATH ceiling so nested state/attachment paths still fit. */
const DEFAULT_MAX_PATH_LENGTH = 260;
/** Headroom reserved beneath the entity directory for `.state/automation-attachments/...`. */
const DEFAULT_SUBPATH_BUDGET = 120;
const SHORT_ID_LENGTHS = [8, 12, 16, 20, 24, 32] as const;
const RENAME_INTENT_FILE = '.rename-intent.json';

export interface SanitizedBase {
  base: string;
  /** True when the bare base is empty or collides with a reserved name and must carry `--<id>`. */
  forceSuffix: boolean;
}

export interface DirectoryNameOptions {
  fallbackPrefix: 'bot' | 'project';
  /** Number of short-ID characters to append (`0` for no suffix unless forced). */
  suffixLength?: number;
  forceSuffix?: boolean;
  /** Optional parent namespace path used to enforce path-length headroom. */
  rootPath?: string;
  /** Bytes/chars reserved for nested files beneath the entity directory. */
  subpathBudget?: number;
  /** Override maximum total path length (defaults to 260 for Windows compatibility). */
  maxPathLength?: number;
  /** Optional extra counter appended after the short ID if all deterministic lengths collide. */
  collisionCounter?: number;
}

export interface AllocatedDirectory {
  segment: string;
  fullPath: string;
}

interface RenamePlan {
  kind: 'noop' | 'case-only' | 'move';
  targetSegment: string;
  targetPath: string;
}

interface PendingRenameIntent {
  version: 1;
  entityId: string;
  fromSegment: string;
  tempSegment: string;
  toSegment: string;
  createdAt: number;
}

/** Whether `segment` is a Windows reserved device name (bare or with extension). */
export function isWindowsReservedName(segment: string): boolean {
  const trimmed = segment.replace(/[\s.]+$/, '');
  if (!trimmed) return true;
  const stem = trimmed.split('.')[0] ?? '';
  return WINDOWS_RESERVED_DEVICE.test(stem.trim());
}

/** Case-insensitive Unicode NFC collision key shared across macOS, Windows and Linux. */
export function directoryCollisionKey(segment: string): string {
  return segment.normalize('NFC').toLocaleLowerCase('en-US');
}

/** Deterministic lowercase alphanumeric short ID derived from a stable entity ID. */
export function shortEntityId(entityId: string, length = 8): string {
  const alnum = entityId.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (alnum.length >= length) return alnum.slice(0, length);
  const hash = createHash('sha256').update(entityId).digest('hex');
  return `${alnum}${hash}`.slice(0, length);
}

/** Truncates a string to fit both UTF-16 code-unit and UTF-8 byte limits without splitting surrogates. */
function truncateSafely(text: string, maxUnits: number, maxBytes: number): string {
  let out = '';
  let units = 0;
  let bytes = 0;
  for (const ch of text) {
    const chUnits = ch.length;
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (units + chUnits > maxUnits || bytes + chBytes > maxBytes) break;
    out += ch;
    units += chUnits;
    bytes += chBytes;
  }
  return out.replace(/[\s.]+$/, '').replace(/-+$/, '');
}

/**
 * Turns any user-facing display name into a safe cross-platform directory base:
 * preserves Chinese, Unicode and meaningful spaces, replaces illegal characters,
 * strips leading/trailing dots and spaces, and flags Windows reserved device names.
 */
export function sanitizeDirectoryBase(
  displayName: string,
  fallbackPrefix: 'bot' | 'project' = 'bot',
): SanitizedBase {
  const nfc = displayName.normalize('NFC');
  let cleaned = replaceForbiddenAndControlChars(nfc)
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*/g, (match) => (match.includes(' ') ? ' - ' : '-'))
    .replace(/-{2,}/g, '-')
    .trim();
  // Leading dots hide folders or collide with `.state` / `.registry.json` / `.` / `..`.
  // Trailing dots and spaces are silently stripped by Windows.
  cleaned = cleaned
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '')
    .replace(/^-+|-+$/g, '')
    .trim();
  cleaned = cleaned.replace(/[\s.]+$/, '');

  if (!cleaned) {
    return { base: fallbackPrefix, forceSuffix: true };
  }

  if (isWindowsReservedName(cleaned)) {
    // Replace dots so even `CON.txt` becomes `CON-txt--<id>` (stem is no longer `CON`).
    const safeStem = cleaned.replaceAll('.', '-').replace(/-+$/, '') || fallbackPrefix;
    return { base: safeStem, forceSuffix: true };
  }

  return { base: cleaned, forceSuffix: false };
}

/** Builds one valid cross-platform directory segment for `(displayName, entityId)`. */
export function candidateDirectoryName(
  displayName: string,
  entityId: string,
  options: DirectoryNameOptions,
): string {
  const { base, forceSuffix: sanitizedForces } = sanitizeDirectoryBase(
    displayName,
    options.fallbackPrefix,
  );
  const needSuffix =
    sanitizedForces ||
    options.forceSuffix === true ||
    (options.suffixLength !== undefined && options.suffixLength > 0) ||
    options.collisionCounter !== undefined;

  const suffixLen = needSuffix ? Math.max(8, options.suffixLength ?? 8) : 0;
  const counterPart =
    options.collisionCounter !== undefined ? `-${String(options.collisionCounter)}` : '';
  const suffix = needSuffix ? `--${shortEntityId(entityId, suffixLen)}${counterPart}` : '';

  const maxPath = options.maxPathLength ?? DEFAULT_MAX_PATH_LENGTH;
  const subpathBudget = options.subpathBudget ?? DEFAULT_SUBPATH_BUDGET;
  const rootUnits = options.rootPath ? options.rootPath.length + 1 : 0;
  const availableUnits =
    options.rootPath !== undefined
      ? Math.max(suffix.length + 8, maxPath - rootUnits - subpathBudget)
      : DEFAULT_MAX_SEGMENT_UNITS;
  const maxUnits = Math.min(DEFAULT_MAX_SEGMENT_UNITS, availableUnits);
  const maxBytes = DEFAULT_MAX_SEGMENT_BYTES;

  const baseMaxUnits = Math.max(1, maxUnits - suffix.length);
  const baseMaxBytes = Math.max(1, maxBytes - Buffer.byteLength(suffix, 'utf8'));

  let fittedBase = truncateSafely(base, baseMaxUnits, baseMaxBytes);
  if (!fittedBase) fittedBase = options.fallbackPrefix;
  if (isWindowsReservedName(fittedBase) && !suffix) {
    return candidateDirectoryName(displayName, entityId, { ...options, forceSuffix: true });
  }
  if (isWindowsReservedName(fittedBase) && fittedBase.includes('.')) {
    fittedBase = fittedBase.replaceAll('.', '-');
  }
  const result = `${fittedBase}${suffix}`;
  // Final safety invariant: never return a Windows reserved device name or trailing dot/space.
  if (isWindowsReservedName(result) || /[\s.]$/.test(result) || result.startsWith('.')) {
    const id = shortEntityId(entityId, Math.max(8, suffixLen));
    return `${options.fallbackPrefix}--${id}${counterPart}`;
  }
  return result;
}

async function readOccupiedKeys(namespaceRoot: string): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const entries = await readdir(namespaceRoot);
    for (const entry of entries) keys.add(directoryCollisionKey(entry));
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  return keys;
}

/**
 * Atomically allocates a brand-new dedicated directory under `namespaceRoot`.
 * NEVER takes over an existing file, symlink, empty directory, or non-empty directory:
 * any collision on disk or in `takenKeys` deterministically appends `--<shortId>`.
 */
export async function allocateDedicatedDirectory(
  namespaceRoot: string,
  displayName: string,
  entityId: string,
  options: {
    fallbackPrefix: 'bot' | 'project';
    takenKeys?: ReadonlySet<string>;
    subpathBudget?: number;
    maxPathLength?: number;
  },
): Promise<AllocatedDirectory> {
  await mkdir(namespaceRoot, { recursive: true, mode: 0o700 });
  const occupied = await readOccupiedKeys(namespaceRoot);
  if (options.takenKeys) {
    for (const key of options.takenKeys) occupied.add(key);
  }

  const attempts: { suffixLength: number; collisionCounter?: number }[] = [
    { suffixLength: 0 },
    ...SHORT_ID_LENGTHS.map((suffixLength) => ({ suffixLength })),
  ];
  for (let counter = 2; counter <= 100; counter += 1) {
    attempts.push({ suffixLength: 8, collisionCounter: counter });
  }

  for (const attempt of attempts) {
    const segment = candidateDirectoryName(displayName, entityId, {
      fallbackPrefix: options.fallbackPrefix,
      suffixLength: attempt.suffixLength,
      collisionCounter: attempt.collisionCounter,
      rootPath: namespaceRoot,
      subpathBudget: options.subpathBudget,
      maxPathLength: options.maxPathLength,
    });
    const key = directoryCollisionKey(segment);
    if (occupied.has(key)) continue;
    const fullPath = join(namespaceRoot, segment);
    try {
      // Non-recursive mkdir fails atomically with EEXIST if anything already exists here.
      await mkdir(fullPath, { mode: 0o700 });
      return { segment, fullPath };
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        occupied.add(key);
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Could not allocate a unique directory for ${displayName} (${entityId}).`);
}

/**
 * Computes the target segment when renaming an entity's existing directory.
 * Never picks a path that collides with an existing folder on disk (other than a
 * case-only rename of the entity's own current folder).
 */
async function planDedicatedRename(
  namespaceRoot: string,
  currentSegment: string,
  newDisplayName: string,
  entityId: string,
  options: {
    fallbackPrefix: 'bot' | 'project';
    takenKeys?: ReadonlySet<string>;
    subpathBudget?: number;
    maxPathLength?: number;
  },
): Promise<RenamePlan> {
  const occupied = await readOccupiedKeys(namespaceRoot);
  if (options.takenKeys) {
    for (const key of options.takenKeys) occupied.add(key);
  }
  const currentKey = directoryCollisionKey(currentSegment);
  const desiredBase = candidateDirectoryName(newDisplayName, entityId, {
    fallbackPrefix: options.fallbackPrefix,
    suffixLength: 0,
    rootPath: namespaceRoot,
    subpathBudget: options.subpathBudget,
    maxPathLength: options.maxPathLength,
  });
  const desiredKey = directoryCollisionKey(desiredBase);

  if (desiredBase === currentSegment) {
    return {
      kind: 'noop',
      targetSegment: currentSegment,
      targetPath: join(namespaceRoot, currentSegment),
    };
  }
  if (desiredKey === currentKey && !options.takenKeys?.has(desiredKey)) {
    return {
      kind: 'case-only',
      targetSegment: desiredBase,
      targetPath: join(namespaceRoot, desiredBase),
    };
  }
  if (!occupied.has(desiredKey)) {
    return {
      kind: 'move',
      targetSegment: desiredBase,
      targetPath: join(namespaceRoot, desiredBase),
    };
  }

  // Desired bare name is taken (by another entity OR an unrelated existing folder on disk).
  // Check if currentSegment is ALREADY a valid suffixed segment for this exact name.
  const preferredSuffixed = candidateDirectoryName(newDisplayName, entityId, {
    fallbackPrefix: options.fallbackPrefix,
    suffixLength: 8,
    forceSuffix: true,
    rootPath: namespaceRoot,
    subpathBudget: options.subpathBudget,
    maxPathLength: options.maxPathLength,
  });
  if (preferredSuffixed === currentSegment) {
    return {
      kind: 'noop',
      targetSegment: currentSegment,
      targetPath: join(namespaceRoot, currentSegment),
    };
  }
  if (
    directoryCollisionKey(preferredSuffixed) === currentKey &&
    !options.takenKeys?.has(directoryCollisionKey(preferredSuffixed))
  ) {
    return {
      kind: 'case-only',
      targetSegment: preferredSuffixed,
      targetPath: join(namespaceRoot, preferredSuffixed),
    };
  }

  const attempts: { suffixLength: number; collisionCounter?: number }[] = [
    ...SHORT_ID_LENGTHS.map((suffixLength) => ({ suffixLength })),
  ];
  for (let counter = 2; counter <= 100; counter += 1) {
    attempts.push({ suffixLength: 8, collisionCounter: counter });
  }
  for (const attempt of attempts) {
    const candidate = candidateDirectoryName(newDisplayName, entityId, {
      fallbackPrefix: options.fallbackPrefix,
      suffixLength: attempt.suffixLength,
      forceSuffix: true,
      collisionCounter: attempt.collisionCounter,
      rootPath: namespaceRoot,
      subpathBudget: options.subpathBudget,
      maxPathLength: options.maxPathLength,
    });
    const key = directoryCollisionKey(candidate);
    if (candidate === currentSegment) {
      return {
        kind: 'noop',
        targetSegment: currentSegment,
        targetPath: join(namespaceRoot, currentSegment),
      };
    }
    if (occupied.has(key)) continue;
    return { kind: 'move', targetSegment: candidate, targetPath: join(namespaceRoot, candidate) };
  }
  throw new Error(`Could not choose a unique rename target for ${newDisplayName} (${entityId}).`);
}

async function pathExistsOnDisk(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

async function isSameDiskEntry(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([stat(left, { bigint: true }), stat(right, { bigint: true })]);
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

/**
 * Safely renames a dedicated entity directory without ever clobbering an existing
 * directory (even an empty one on macOS!). Handles case-only renames via a
 * recoverable two-step hop recorded in `.rename-intent.json`.
 */
export async function renameDedicatedDirectory(
  namespaceRoot: string,
  currentSegment: string,
  newDisplayName: string,
  entityId: string,
  options: {
    fallbackPrefix: 'bot' | 'project';
    takenKeys?: ReadonlySet<string>;
    subpathBudget?: number;
    maxPathLength?: number;
  },
): Promise<{ segment: string; fullPath: string; changed: boolean }> {
  const fromPath = join(namespaceRoot, currentSegment);
  const plan = await planDedicatedRename(
    namespaceRoot,
    currentSegment,
    newDisplayName,
    entityId,
    options,
  );
  if (plan.kind === 'noop') {
    return { segment: currentSegment, fullPath: fromPath, changed: false };
  }

  const intentPath = join(namespaceRoot, RENAME_INTENT_FILE);
  if (plan.kind === 'case-only') {
    const targetExists = await pathExistsOnDisk(plan.targetPath);
    // On case-sensitive filesystems, if another entry somehow exists at targetPath, fall back to suffixed move.
    if (targetExists && !(await isSameDiskEntry(fromPath, plan.targetPath))) {
      const taken = new Set(options.takenKeys ?? []);
      taken.add(directoryCollisionKey(plan.targetSegment));
      return renameDedicatedDirectory(namespaceRoot, currentSegment, newDisplayName, entityId, {
        ...options,
        takenKeys: taken,
      });
    }
    const tempSegment = `.rename-${shortEntityId(entityId, 8)}-${randomUUID().slice(0, 8)}`;
    const tempPath = join(namespaceRoot, tempSegment);
    const intent: PendingRenameIntent = {
      version: 1,
      entityId,
      fromSegment: currentSegment,
      tempSegment,
      toSegment: plan.targetSegment,
      createdAt: Date.now(),
    };
    await writeFileAtomically(intentPath, JSON.stringify(intent));
    try {
      await rename(fromPath, tempPath);
      await rename(tempPath, plan.targetPath);
    } catch (error) {
      // If hop 1 succeeded and hop 2 failed, put the folder back where it came from.
      if (await pathExistsOnDisk(tempPath)) {
        await rename(tempPath, fromPath).catch(() => undefined);
      }
      await rm(intentPath, { force: true }).catch(() => undefined);
      throw error;
    }
    await rm(intentPath, { force: true });
    return { segment: plan.targetSegment, fullPath: plan.targetPath, changed: true };
  }

  // Standard move: verify right before rename that nothing appeared at targetPath.
  // macOS rename() silently replaces an existing empty dir, so we must check explicitly.
  if (await pathExistsOnDisk(plan.targetPath)) {
    const taken = new Set(options.takenKeys ?? []);
    taken.add(directoryCollisionKey(plan.targetSegment));
    return renameDedicatedDirectory(namespaceRoot, currentSegment, newDisplayName, entityId, {
      ...options,
      takenKeys: taken,
    });
  }

  await rename(fromPath, plan.targetPath);
  return { segment: plan.targetSegment, fullPath: plan.targetPath, changed: true };
}

/**
 * Recovers an interrupted case-only rename hop left behind by a crash.
 * Returns the recovered `{ entityId, segment }` if a pending rename was completed or reverted.
 */
export async function recoverPendingRename(
  namespaceRoot: string,
): Promise<{ entityId: string; segment: string } | undefined> {
  const intentPath = join(namespaceRoot, RENAME_INTENT_FILE);
  let raw: string;
  try {
    raw = await readFile(intentPath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const intent = JSON.parse(raw) as PendingRenameIntent;
  const fromPath = join(namespaceRoot, intent.fromSegment);
  const tempPath = join(namespaceRoot, intent.tempSegment);
  const toPath = join(namespaceRoot, intent.toSegment);

  let finalSegment = intent.fromSegment;
  if (await pathExistsOnDisk(tempPath)) {
    if (!(await pathExistsOnDisk(toPath))) {
      await rename(tempPath, toPath);
      finalSegment = intent.toSegment;
    } else if (!(await pathExistsOnDisk(fromPath))) {
      await rename(tempPath, fromPath);
      finalSegment = intent.fromSegment;
    }
  } else if (await pathExistsOnDisk(toPath)) {
    finalSegment = intent.toSegment;
  }
  await rm(intentPath, { force: true });
  return { entityId: intent.entityId, segment: finalSegment };
}
