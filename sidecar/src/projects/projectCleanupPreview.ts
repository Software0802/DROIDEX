import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

import { windowsWorktreeOccupant } from '../../../electron/windowsWorktreeOccupancy.cjs';
import { CLEANUP_PATHSPEC } from './cleanupLanding.js';
import type { ProjectRecord, WorktreeBorrowingRelation, WorktreeRegistration } from './types.js';

const execFileAsync = promisify(execFile);

export interface WorktreeRunningProcess {
  kind: 'test-runner' | 'preview-server' | 'autofix' | 'active-session' | 'other';
  syntheticPid?: number;
  pid?: number;
  command: string;
  files?: string[];
}

interface ThreeVersionFileSample {
  path: string;
  headBlob: string;
  stagedBlob: string;
  unstagedDigest: string;
}

export interface WorktreeCleanupProbeInput {
  registeredOriginDeviceId: string;
  currentDeviceId: string;
  gitCommonDir: string;
  canonicalPath: string;
  registeredInode: string;
  actualInode: string;
  registeredCreationEpoch: number;
  actualCreationEpoch: number;
  branch: string;
  sourceHead: string;
  mergeProofVerified: boolean;
  headStagedUnstagedDivergence: boolean;
  threeVersionFile?: ThreeVersionFileSample;
  untrackedFiles: readonly string[];
  ignoredLocalFiles: readonly string[];
  unpushedCommitsCount: number;
  uniqueReflogEntries: number;
  uniqueReflogCommit?: string;
  isShallowHistory: boolean;
  hasSubmodules: boolean;
  hasNestedGitRepo: boolean;
  hasActiveMountPoint: boolean;
  hasSymlinkHazard: boolean;
  hasLockOrOpenFiles: boolean;
  /** False when external package inbound links were NOT scanned; forces unverifiable-retain. */
  externalBorrowingScanned?: boolean;
  externalPackageInboundLinks: readonly WorktreeBorrowingRelation[];
  runningProcesses: readonly WorktreeRunningProcess[];
  unreadableDirectories: readonly string[];
  cacheMixedEvidenceFiles: readonly string[];
  occupancyProbeComplete: boolean;
  estimatedLogicalBytes: number;
  beforeFingerprint: string;
  afterFingerprint: string;
  deleteAuthorizationPresent?: boolean;
}

interface CleanupPreviewSideEffects {
  moved: 0;
  deleted: 0;
  unregistered: 0;
  killedProcesses: 0;
  pruned: 0;
}

type CleanupPreviewErrorCode =
  | null
  | 'WORKTREE_RETAINED_DIRTY_THREE_VERSIONS'
  | 'WORKTREE_RETAINED_UNTRACKED_FILES'
  | 'WORKTREE_RETAINED_IGNORED_FILES'
  | 'WORKTREE_RETAINED_UNPUSHED_OR_UNMERGED'
  | 'WORKTREE_RETAINED_UNIQUE_REFLOG'
  | 'WORKTREE_UNVERIFIABLE_SHALLOW_HISTORY'
  | 'WORKTREE_RETAINED_SUBMODULE'
  | 'WORKTREE_RETAINED_NESTED_REPO'
  | 'WORKTREE_RETAINED_MOUNT_POINT'
  | 'WORKTREE_RETAINED_SYMLINK_HAZARD'
  | 'WORKTREE_RETAINED_PATH_REUSE'
  | 'WORKTREE_RETAINED_LOCK_OR_OPEN_FD'
  | 'WORKTREE_RETAINED_EXTERNAL_PACKAGE_LINK'
  | 'WORKTREE_RETAINED_ACTIVE_PROCESS'
  | 'WORKTREE_UNVERIFIABLE_EACCES'
  | 'WORKTREE_RETAINED_CACHE_MIXED_EVIDENCE'
  | 'WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE';

export interface WorktreeCleanupPreviewResult {
  canonicalPath: string;
  branch: string;
  resourceKind?:
    | 'worktree'
    | 'local-branch'
    | 'remote-branch'
    | 'dependencies'
    | 'build'
    | 'temporary'
    | 'test-instance';
  verdict: 'eligible-candidate' | 'retain' | 'unverifiable-retain';
  /** Batch 1 invariant: preview NEVER deletes or authorizes deletion. */
  allowedToDeleteInBatch1: false;
  missingPermission: 'separate-delete-authorization' | null;
  retainReasons: string[];
  evidenceLocations: string[];
  estimatedLogicalBytes: number;
  /** Batch 1 invariant: NEVER reports actual reclaimed bytes. */
  actualReclaimedBytesReported: null;
  recheckTrigger: string;
  sideEffects: CleanupPreviewSideEffects;
  beforeFingerprint: string;
  afterFingerprint: string;
  fingerprintsUnchanged: boolean;
  errorCode: CleanupPreviewErrorCode;
}

const ZERO_SIDE_EFFECTS: CleanupPreviewSideEffects = Object.freeze({
  moved: 0,
  deleted: 0,
  unregistered: 0,
  killedProcesses: 0,
  pruned: 0,
});

/**
 * Pure read-only classifier for a single registered worktree.
 * Any uncertainty, missing probe, external package inbound link, or residual state
 * forces `retain` or `unverifiable-retain`. Batch 1 NEVER deletes, moves, prunes, or kills.
 */
export function evaluateWorktreeCleanupPreview(
  probe: WorktreeCleanupProbeInput,
): WorktreeCleanupPreviewResult {
  const retainReasons: string[] = [];
  const evidenceLocations: string[] = [];
  let unverifiable = false;
  let errorCode: CleanupPreviewErrorCode = null;
  const setError = (code: Exclude<CleanupPreviewErrorCode, null>) => {
    errorCode ??= code;
  };

  // 1. Origin device & complete occupancy proof required (lack of proof != idle).
  if (probe.registeredOriginDeviceId !== probe.currentDeviceId) {
    unverifiable = true;
    retainReasons.push('non-origin-device');
    setError('WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE');
  }
  if (!probe.occupancyProbeComplete) {
    unverifiable = true;
    retainReasons.push('occupancy-probe-incomplete');
    setError('WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE');
  }

  // 2. Unreadable directories make scan incomplete -> unverifiable-retain.
  if (probe.unreadableDirectories.length > 0) {
    unverifiable = true;
    retainReasons.push('unreadable-directory-incomplete-scan');
    evidenceLocations.push(...probe.unreadableDirectories);
    setError('WORKTREE_UNVERIFIABLE_EACCES');
  }

  // 3. Shallow history prevents complete ancestry proof -> unverifiable-retain.
  if (probe.isShallowHistory) {
    unverifiable = true;
    retainReasons.push('shallow-git-history-unverifiable');
    evidenceLocations.push(`${probe.gitCommonDir}/shallow`);
    setError('WORKTREE_UNVERIFIABLE_SHALLOW_HISTORY');
  }

  // 4. Path identity reuse (inode / creation epoch mismatch).
  if (
    probe.registeredInode !== probe.actualInode ||
    probe.registeredCreationEpoch !== probe.actualCreationEpoch
  ) {
    retainReasons.push('path-reused-identity-mismatch');
    evidenceLocations.push(probe.canonicalPath);
    setError('WORKTREE_RETAINED_PATH_REUSE');
  }

  // 5. External package-level inbound links (must ALWAYS retain even when clean & merged).
  //    If external borrowing was never scanned, never assume zero links -> unverifiable-retain (C4).
  if (probe.externalPackageInboundLinks.length > 0) {
    retainReasons.push('external-package-inbound-link');
    evidenceLocations.push(...probe.externalPackageInboundLinks.map((link) => link.borrowerPath));
    setError('WORKTREE_RETAINED_EXTERNAL_PACKAGE_LINK');
  }
  if (probe.externalBorrowingScanned === false) {
    unverifiable = true;
    retainReasons.push('external-borrowing-unverified');
    setError('WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE');
  }

  // 6. Active running processes (test runner, preview server, autofix, active session).
  if (probe.runningProcesses.length > 0) {
    for (const proc of probe.runningProcesses) {
      retainReasons.push(`active-running-process:${proc.kind}`);
    }
    setError('WORKTREE_RETAINED_ACTIVE_PROCESS');
  }

  // 7. Locks or open file handles.
  if (probe.hasLockOrOpenFiles) {
    retainReasons.push('active-lock-or-open-file-handles');
    evidenceLocations.push(join(probe.canonicalPath, '.git'));
    setError('WORKTREE_RETAINED_LOCK_OR_OPEN_FD');
  }

  // 8. HEAD / staged / unstaged three-version divergence.
  if (probe.headStagedUnstagedDivergence) {
    retainReasons.push('dirty-three-version-divergence');
    if (probe.threeVersionFile) evidenceLocations.push(probe.threeVersionFile.path);
    setError('WORKTREE_RETAINED_DIRTY_THREE_VERSIONS');
  }

  // 9. Untracked unique content.
  if (probe.untrackedFiles.length > 0) {
    retainReasons.push('untracked-unique-content');
    evidenceLocations.push(...probe.untrackedFiles);
    setError('WORKTREE_RETAINED_UNTRACKED_FILES');
  }

  // 10. Ignored local-only files (.env.local, local fixtures, etc.).
  if (probe.ignoredLocalFiles.length > 0) {
    retainReasons.push('ignored-local-only-files-present');
    evidenceLocations.push(...probe.ignoredLocalFiles);
    setError('WORKTREE_RETAINED_IGNORED_FILES');
  }

  // 11. Submodules (structural hazard takes priority over generic unmerged error code while keeping all reasons).
  if (probe.hasSubmodules) {
    retainReasons.push('submodule-state-present');
    evidenceLocations.push(join(probe.canonicalPath, '.gitmodules'));
    setError('WORKTREE_RETAINED_SUBMODULE');
  }

  // 12. Unmerged or unpushed commits.
  if (!probe.mergeProofVerified) {
    retainReasons.push('unmerged-to-target');
    setError('WORKTREE_RETAINED_UNPUSHED_OR_UNMERGED');
  }
  if (probe.unpushedCommitsCount > 0) {
    retainReasons.push('unpushed-commits-present');
    setError('WORKTREE_RETAINED_UNPUSHED_OR_UNMERGED');
  }

  // 13. Worktree-private unique reflog entries.
  if (probe.uniqueReflogEntries > 0) {
    retainReasons.push('unique-reflog-reachable-only');
    if (probe.uniqueReflogCommit) evidenceLocations.push(probe.uniqueReflogCommit);
    setError('WORKTREE_RETAINED_UNIQUE_REFLOG');
  }

  // 14. Nested independent Git repository.
  if (probe.hasNestedGitRepo) {
    retainReasons.push('nested-git-repository-detected');
    setError('WORKTREE_RETAINED_NESTED_REPO');
  }

  // 15. Active filesystem mount point (cross-device boundary).
  if (probe.hasActiveMountPoint) {
    retainReasons.push('active-filesystem-mount-present');
    setError('WORKTREE_RETAINED_MOUNT_POINT');
  }

  // 16. Symlink hazard.
  if (probe.hasSymlinkHazard) {
    retainReasons.push('symlink-boundary-hazard');
    setError('WORKTREE_RETAINED_SYMLINK_HAZARD');
  }

  // 17. Evidence files (logs/screenshots) mixed inside cache directory.
  if (probe.cacheMixedEvidenceFiles.length > 0) {
    retainReasons.push('evidence-mixed-in-cache');
    evidenceLocations.push(...probe.cacheMixedEvidenceFiles);
    setError('WORKTREE_RETAINED_CACHE_MIXED_EVIDENCE');
  }

  const fingerprintsUnchanged = probe.beforeFingerprint === probe.afterFingerprint;
  if (!fingerprintsUnchanged) {
    unverifiable = true;
    retainReasons.push('directory-fingerprint-changed-during-probe');
    setError('WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE');
  }

  const verdict: WorktreeCleanupPreviewResult['verdict'] = unverifiable
    ? 'unverifiable-retain'
    : retainReasons.length > 0
      ? 'retain'
      : 'eligible-candidate';

  return {
    canonicalPath: probe.canonicalPath,
    branch: probe.branch,
    verdict,
    allowedToDeleteInBatch1: false,
    missingPermission:
      verdict === 'eligible-candidate' && !probe.deleteAuthorizationPresent
        ? 'separate-delete-authorization'
        : null,
    retainReasons,
    evidenceLocations,
    estimatedLogicalBytes: probe.estimatedLogicalBytes,
    actualReclaimedBytesReported: null,
    recheckTrigger:
      verdict === 'eligible-candidate'
        ? 'reverify-before-any-future-delete'
        : 'recheck-after-retain-conditions-cleared',
    sideEffects: { ...ZERO_SIDE_EFFECTS },
    beforeFingerprint: probe.beforeFingerprint,
    afterFingerprint: probe.afterFingerprint,
    fingerprintsUnchanged,
    errorCode,
  };
}

export function cleanupEntry(
  canonicalPath: string,
  branch: string,
  resourceKind: NonNullable<WorktreeCleanupPreviewResult['resourceKind']>,
  retainReasons: string[],
  authorized = false,
): WorktreeCleanupPreviewResult {
  return {
    canonicalPath,
    branch,
    resourceKind,
    verdict: retainReasons.length ? 'retain' : 'eligible-candidate',
    allowedToDeleteInBatch1: false,
    missingPermission:
      !retainReasons.length && !authorized ? 'separate-delete-authorization' : null,
    retainReasons,
    evidenceLocations: [],
    estimatedLogicalBytes: 0,
    actualReclaimedBytesReported: null,
    recheckTrigger: 'recheck-before-cleanup',
    sideEffects: { ...ZERO_SIDE_EFFECTS },
    beforeFingerprint: '',
    afterFingerprint: '',
    fingerprintsUnchanged: true,
    errorCode: null,
  };
}

// ---------------------------------------------------------------------------
// Read-only filesystem & Git probes (STRICTLY ZERO MUTATION / ZERO PRUNE)
// ---------------------------------------------------------------------------

const SAFE_GIT_FLAGS = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.untrackedCache=false',
  '-c',
  'core.hooksPath=/dev/null',
  '--no-optional-locks',
] as const;

async function gitReadOnly(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...SAFE_GIT_FLAGS, ...args], {
    cwd,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

export function currentOriginDeviceId(): string {
  return `host:${hostname()}`;
}

async function readDirectoryIdentity(dirPath: string): Promise<{
  canonicalPath: string;
  directoryIdentity: string;
  birthtimeMs: number;
  dev: number;
}> {
  const canonicalPath = await realpath(dirPath);
  const info = await lstat(canonicalPath);
  return {
    canonicalPath,
    directoryIdentity: `dev${String(info.dev)}:ino${String(info.ino)}`,
    dev: info.dev,
    birthtimeMs: info.birthtimeMs,
  };
}

async function hashFileIfPresent(filePath: string): Promise<string | undefined> {
  try {
    const data = await readFile(filePath);
    return createHash('sha256').update(data).digest('hex');
  } catch {
    return undefined;
  }
}

/**
 * Captures read-only registration metadata for a managed worktree without touching Git refs or files.
 */
export async function captureWorktreeRegistration(input: {
  projectId: string;
  taskId?: string;
  workerId?: string;
  worktreePath: string;
  repoRoot: string;
  branch: string;
  sourceHead: string;
  mergeProofRef?: string;
  originDeviceId?: string;
  creationEpoch?: number;
  managedManifest?: string[];
  borrowingRelations?: WorktreeBorrowingRelation[];
  now?: number;
}): Promise<WorktreeRegistration> {
  const identity = await readDirectoryIdentity(input.worktreePath);
  const gitCommonDir = (
    await gitReadOnly(identity.canonicalPath, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ])
  ).trim();
  const lockDigest =
    (await hashFileIfPresent(join(identity.canonicalPath, 'package-lock.json'))) ??
    (await hashFileIfPresent(join(identity.canonicalPath, 'pnpm-lock.yaml')));
  return {
    id: randomUUID(),
    projectId: input.projectId,
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.workerId ? { workerId: input.workerId } : {}),
    originDeviceId: input.originDeviceId ?? currentOriginDeviceId(),
    repoRoot: await realpath(input.repoRoot).catch(() => resolve(input.repoRoot)),
    gitCommonDir,
    canonicalPath: identity.canonicalPath,
    directoryIdentity: identity.directoryIdentity,
    directoryBirthtimeMs: identity.birthtimeMs,
    creationEpoch: input.creationEpoch ?? 1,
    branch: input.branch,
    sourceHead: input.sourceHead,
    ...(input.mergeProofRef ? { mergeProofRef: input.mergeProofRef } : {}),
    ...(lockDigest ? { lockfileEnvDigest: lockDigest } : {}),
    ...(input.managedManifest ? { managedManifest: [...input.managedManifest] } : {}),
    ...(input.borrowingRelations ? { borrowingRelations: [...input.borrowingRelations] } : {}),
    registeredAt: input.now ?? Date.now(),
  };
}

interface TreeScanSummary {
  fingerprint: string;
  logicalBytes: number;
  hasNestedGitRepo: boolean;
  hasActiveMountPoint: boolean;
  hasSymlinkHazard: boolean;
  hasLockFile: boolean;
  protectedPath: boolean;
  unreadableDirectories: string[];
  cacheMixedEvidenceFiles: string[];
}

const CACHE_DIR_PATTERN = /(?:^|\/)(?:\.cache|cache|tmp|\.tmp|dist-cache)(?:\/|$)/i;
const EVIDENCE_FILE_PATTERN = /\.(?:log|png|jpg|jpeg|webp|har|trace)$/i;

/**
 * Pure read-only directory walk that never follows symlinks, never modifies mtimes/files,
 * computes a deterministic directory fingerprint, logical byte sum, and safety hazards.
 */
export async function scanWorktreeReadOnly(
  rootPath: string,
  managed?: { testBuild: boolean },
): Promise<TreeScanSummary> {
  const rootStat = await lstat(rootPath);
  const rootDev = rootStat.dev;
  const hash = createHash('sha256');
  let logicalBytes = 0;
  let hasNestedGitRepo = false;
  let hasActiveMountPoint = false;
  let hasSymlinkHazard = false;
  let hasLockFile = false;
  let protectedPath = false;
  const unreadableDirectories: string[] = [];
  const cacheMixedEvidenceFiles: string[] = [];

  async function walk(current: string, isRoot: boolean): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      unreadableDirectories.push(current);
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      const rel = relative(rootPath, fullPath).replaceAll('\\', '/');
      if (
        rel === 'sidecar/regression' ||
        /(?:^|\/)(?:[^/]*backup[^/]*|\.worktrees)(?:\/|$)/i.test(rel) ||
        (!managed?.testBuild && /(?:^|\/)[^/]*\.app(?:\/|$)/i.test(rel))
      ) {
        protectedPath = true;
        continue;
      }
      let st;
      try {
        st = await lstat(fullPath);
      } catch {
        unreadableDirectories.push(fullPath);
        continue;
      }

      hash.update(`${rel}:${String(st.mode)}:${String(st.size)}:${String(st.ino)}\n`);

      if (entry.name === '.git') {
        if (!isRoot) hasNestedGitRepo = true;
        continue;
      }
      if (st.isSymbolicLink()) {
        const target = managed ? await realpath(fullPath).catch(() => '') : '';
        if (!target.startsWith(`${rootPath}/`)) hasSymlinkHazard = true;
        continue;
      }
      if (st.dev !== rootDev) {
        hasActiveMountPoint = true;
        continue;
      }
      if (entry.name.endsWith('.lock') && entry.name !== 'package-lock.json') {
        hasLockFile = true;
      }
      if (st.isDirectory()) {
        await walk(fullPath, false);
      } else {
        logicalBytes += st.size;
        if (CACHE_DIR_PATTERN.test(rel) && EVIDENCE_FILE_PATTERN.test(entry.name)) {
          cacheMixedEvidenceFiles.push(rel);
        }
      }
    }
  }

  await walk(rootPath, true);
  return {
    fingerprint: hash.digest('hex'),
    logicalBytes,
    hasNestedGitRepo,
    hasActiveMountPoint,
    hasSymlinkHazard,
    hasLockFile,
    protectedPath,
    unreadableDirectories,
    cacheMixedEvidenceFiles,
  };
}

export function interpretLsofProbeResult(result: {
  exitCode: number | string | null | undefined;
  stdout?: string;
  stderr?: string;
}): {
  complete: boolean;
  runningProcesses: WorktreeRunningProcess[];
  openFileHandlesDetected: boolean;
} {
  const stdout = typeof result.stdout === 'string' ? result.stdout : '';
  const stderr = typeof result.stderr === 'string' ? result.stderr : '';
  const hasStderr = stderr.trim().length > 0;
  const procs = parseLsofProcesses(stdout);
  if (result.exitCode === 0) {
    return {
      complete: !hasStderr,
      runningProcesses: procs,
      openFileHandlesDetected: procs.length > 0,
    };
  }
  // lsof exits with code 1, empty stdout, and empty stderr ONLY when no process/fd uses the directory.
  if (result.exitCode === 1 && stdout.trim() === '' && !hasStderr) {
    return { complete: true, runningProcesses: [], openFileHandlesDetected: false };
  }
  return {
    complete: false,
    runningProcesses: procs,
    openFileHandlesDetected: procs.length > 0,
  };
}

export async function probeOsWorktreeOccupancyReadOnly(canonicalPath: string): Promise<{
  complete: boolean;
  runningProcesses: WorktreeRunningProcess[];
  openFileHandlesDetected: boolean;
}> {
  if (process.platform === 'win32') {
    try {
      const pid = await windowsWorktreeOccupant(canonicalPath);
      return {
        complete: true,
        runningProcesses: pid === null ? [] : [{ kind: 'other', pid, command: 'Windows process' }],
        openFileHandlesDetected: pid !== null,
      };
    } catch {
      return { complete: false, runningProcesses: [], openFileHandlesDetected: false };
    }
  }
  try {
    const { stdout, stderr } = await execFileAsync('lsof', ['-Fpcfn', '+D', canonicalPath], {
      timeout: 2_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return interpretLsofProbeResult({ exitCode: 0, stdout, stderr });
  } catch (error: unknown) {
    if (error && typeof error === 'object') {
      const rawCode = 'code' in error ? error.code : undefined;
      const exitCode =
        typeof rawCode === 'number' || typeof rawCode === 'string' ? rawCode : undefined;
      const stdout = 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : '';
      const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : '';
      return interpretLsofProbeResult({ exitCode, stdout, stderr });
    }
    return { complete: false, runningProcesses: [], openFileHandlesDetected: false };
  }
}

function parseLsofProcesses(stdout: string): WorktreeRunningProcess[] {
  const byPid = new Map<number, WorktreeRunningProcess>();
  let currentPid: number | undefined;
  let currentCmd = 'process';
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') {
      const parsed = Number.parseInt(value, 10);
      currentPid = Number.isFinite(parsed) && parsed !== process.pid ? parsed : undefined;
      currentCmd = 'process';
    } else if (tag === 'c' && currentPid !== undefined) {
      currentCmd = value || 'process';
      if (!byPid.has(currentPid)) {
        const kind: WorktreeRunningProcess['kind'] = /node|vitest|jest|pytest|test/i.test(
          currentCmd,
        )
          ? 'test-runner'
          : /vite|next|webpack|preview/i.test(currentCmd)
            ? 'preview-server'
            : 'other';
        byPid.set(currentPid, { kind, pid: currentPid, command: currentCmd });
      }
    } else if (tag === 'n' && currentPid !== undefined) {
      const proc = byPid.get(currentPid);
      if (proc) (proc.files ??= []).push(value);
    }
  }
  return [...byPid.values()];
}

/**
 * Performs a real read-only probe of a registered worktree on the local filesystem
 * and evaluates its cleanup preview verdict with guaranteed zero side effects.
 */
export async function probeWorktreeCleanupReadOnly(
  registration: WorktreeRegistration,
  options: {
    currentDeviceId?: string;
    mergeProofVerified?: boolean;
    externalBorrowingScanned?: boolean;
    externalPackageInboundLinks?: readonly WorktreeBorrowingRelation[];
    runningProcesses?: readonly WorktreeRunningProcess[];
    occupancyProbeComplete?: boolean;
    openFileHandlesDetected?: boolean;
    actualCreationEpoch?: number;
    expectedHead?: string;
    targetHead?: string;
    authorized?: boolean;
  } = {},
): Promise<WorktreeCleanupPreviewResult> {
  const currentDeviceId = options.currentDeviceId ?? currentOriginDeviceId();
  const externalBorrowingScanned =
    options.externalBorrowingScanned ?? options.externalPackageInboundLinks !== undefined;

  let actualCanonical = registration.canonicalPath;
  let actualInode = 'missing';
  let actualBirthtimeMs;

  try {
    const id = await readDirectoryIdentity(registration.canonicalPath);
    actualCanonical = id.canonicalPath;
    actualInode = id.directoryIdentity;
    actualBirthtimeMs = id.birthtimeMs;
  } catch {
    return evaluateWorktreeCleanupPreview({
      registeredOriginDeviceId: registration.originDeviceId,
      currentDeviceId,
      gitCommonDir: registration.gitCommonDir,
      canonicalPath: registration.canonicalPath,
      registeredInode: registration.directoryIdentity,
      actualInode: 'unreadable-or-missing',
      registeredCreationEpoch: registration.creationEpoch,
      actualCreationEpoch: options.actualCreationEpoch ?? registration.creationEpoch,
      branch: registration.branch,
      sourceHead: registration.sourceHead,
      mergeProofVerified: options.mergeProofVerified ?? false,
      headStagedUnstagedDivergence: false,
      untrackedFiles: [],
      ignoredLocalFiles: [],
      unpushedCommitsCount: 0,
      uniqueReflogEntries: 0,
      isShallowHistory: false,
      hasSubmodules: false,
      hasNestedGitRepo: false,
      hasActiveMountPoint: false,
      hasSymlinkHazard: false,
      hasLockOrOpenFiles: false,
      externalBorrowingScanned,
      externalPackageInboundLinks: [
        ...(registration.borrowingRelations ?? []),
        ...(options.externalPackageInboundLinks ?? []),
      ],
      runningProcesses: options.runningProcesses ?? [],
      unreadableDirectories: [registration.canonicalPath],
      cacheMixedEvidenceFiles: [],
      occupancyProbeComplete: false,
      estimatedLogicalBytes: 0,
      beforeFingerprint: 'missing',
      afterFingerprint: 'missing',
    });
  }

  if (currentDeviceId !== registration.originDeviceId)
    return {
      ...cleanupEntry(registration.canonicalPath, registration.branch, 'worktree', [
        'non-origin-device',
        'occupancy-probe-incomplete',
      ]),
      verdict: 'unverifiable-retain',
      errorCode: 'WORKTREE_UNVERIFIABLE_NON_ORIGIN_OR_INCOMPLETE_PROBE',
    };
  if (
    actualCanonical !== registration.canonicalPath ||
    actualInode !== registration.directoryIdentity ||
    (registration.directoryBirthtimeMs !== undefined &&
      actualBirthtimeMs !== registration.directoryBirthtimeMs)
  )
    return {
      ...cleanupEntry(registration.canonicalPath, registration.branch, 'worktree', [
        'path-reused-identity-mismatch',
      ]),
      errorCode: 'WORKTREE_RETAINED_PATH_REUSE',
    };

  const beforeScan = await scanWorktreeReadOnly(actualCanonical);
  if (beforeScan.protectedPath)
    return cleanupEntry(actualCanonical, registration.branch, 'worktree', [
      'The worktree contains a protected path.',
    ]);

  // Read-only git inspections (--no-optional-locks ensures zero index.lock writes).
  const porcelain = await gitReadOnly(actualCanonical, [
    'status',
    '--porcelain=v1',
    '--ignored=matching',
    '-uall',
    '-z',
    '--',
    ...CLEANUP_PATHSPEC,
  ]).catch(() => null);

  let headStagedUnstagedDivergence = false;
  const untrackedFiles: string[] = [];
  const ignoredLocalFiles: string[] = [];
  const unreadableGit = porcelain === null;

  if (porcelain !== null) {
    for (const entry of porcelain.split('\0')) {
      if (entry.length < 3) continue;
      const xy = entry.slice(0, 2);
      const file = entry.slice(3);
      if (xy === '??') untrackedFiles.push(file);
      else if (xy === '!!') ignoredLocalFiles.push(file);
      else if (xy.trim().length > 0) headStagedUnstagedDivergence = true;
    }
  }

  const shallowRaw = await gitReadOnly(actualCanonical, [
    'rev-parse',
    '--is-shallow-repository',
  ]).catch(() => 'true');
  const isShallowHistory = shallowRaw.trim() === 'true';

  const gitDirRaw = await gitReadOnly(actualCanonical, [
    'rev-parse',
    '--path-format=absolute',
    '--git-dir',
  ]).catch(() => '');
  let hasIndexLock = beforeScan.hasLockFile;
  if (gitDirRaw.trim() && isAbsolute(gitDirRaw.trim())) {
    const lockStat = await lstat(join(gitDirRaw.trim(), 'index.lock')).catch(() => undefined);
    if (lockStat) hasIndexLock = true;
  }

  const hasSubmodules =
    (await lstat(join(actualCanonical, '.gitmodules')).catch(() => undefined)) !== undefined;

  // Check whether any reflog commit is unreachable from refs/heads / refs/remotes (private worktree reflog).
  let uniqueReflogEntries = 0;
  let uniqueReflogCommit: string | undefined;
  const reflogRaw = await gitReadOnly(actualCanonical, [
    'reflog',
    'show',
    'HEAD',
    '--format=%H',
  ]).catch(() => '');
  const reflogShas = [
    ...new Set(
      reflogRaw
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (reflogShas.length > 0) {
    const reachableRaw = await gitReadOnly(actualCanonical, [
      'rev-list',
      ...(options.expectedHead
        ? [options.expectedHead, ...(options.targetHead ? [options.targetHead] : [])]
        : ['--branches', '--remotes']),
    ]).catch(() => '');
    const reachable = new Set(
      reachableRaw
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    for (const sha of reflogShas) {
      if (!reachable.has(sha)) {
        uniqueReflogEntries += 1;
        uniqueReflogCommit ??= sha;
      }
    }
  }

  // Compare current HEAD against registered merged sourceHead (catches local commits on branches without @{upstream}).
  const actualHead = (
    await gitReadOnly(actualCanonical, ['rev-parse', 'HEAD']).catch(() => '')
  ).trim();
  const expectedHead = options.expectedHead ?? registration.sourceHead;
  const headDriftedFromSource = Boolean(actualHead) && actualHead !== expectedHead;

  // Unpushed commits check against upstream if configured, AND against registered sourceHead when HEAD drifted.
  let unpushedCommitsCount = 0;
  const upstreamAhead = await gitReadOnly(actualCanonical, [
    'rev-list',
    '--count',
    '@{upstream}..HEAD',
  ]).catch(() => null);
  if (upstreamAhead !== null && !options.expectedHead) {
    const parsed = Number.parseInt(upstreamAhead.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) unpushedCommitsCount = parsed;
  }
  if (headDriftedFromSource) {
    const driftAhead = await gitReadOnly(actualCanonical, [
      'rev-list',
      '--count',
      `${expectedHead}..HEAD`,
    ]).catch(() => null);
    const parsedDrift = driftAhead !== null ? Number.parseInt(driftAhead.trim(), 10) : 1;
    unpushedCommitsCount = Math.max(
      unpushedCommitsCount,
      Number.isFinite(parsedDrift) && parsedDrift > 0 ? parsedDrift : 1,
    );
  }

  // Real read-only OS occupancy probe unless caller explicitly supplied occupancyProbeComplete.
  let osRunningProcesses: WorktreeRunningProcess[] = [];
  let osOpenHandles = false;
  let occupancyProbeComplete: boolean;
  if (options.occupancyProbeComplete !== undefined) {
    occupancyProbeComplete = options.occupancyProbeComplete;
  } else {
    const osProbe = await probeOsWorktreeOccupancyReadOnly(actualCanonical);
    occupancyProbeComplete = osProbe.complete;
    osRunningProcesses = osProbe.runningProcesses;
    osOpenHandles = osProbe.openFileHandlesDetected;
  }

  const afterScan = await scanWorktreeReadOnly(actualCanonical);

  if (afterScan.protectedPath)
    return cleanupEntry(actualCanonical, registration.branch, 'worktree', [
      'The worktree contains a protected path.',
    ]);

  const inboundLinks = [
    ...(registration.borrowingRelations ?? []),
    ...(options.externalPackageInboundLinks ?? []),
  ];

  // Merge proof applies strictly to the registered sourceHead; never blindly trust an unverified mergeProofRef string.
  const effectiveMergeVerified =
    !headDriftedFromSource && Boolean(actualHead) && (options.mergeProofVerified ?? false);

  return evaluateWorktreeCleanupPreview({
    registeredOriginDeviceId: registration.originDeviceId,
    currentDeviceId,
    gitCommonDir: registration.gitCommonDir,
    canonicalPath: actualCanonical,
    registeredInode: registration.directoryIdentity,
    actualInode,
    registeredCreationEpoch: registration.creationEpoch,
    actualCreationEpoch: options.actualCreationEpoch ?? registration.creationEpoch,
    branch: registration.branch,
    sourceHead: registration.sourceHead,
    mergeProofVerified: effectiveMergeVerified,
    headStagedUnstagedDivergence,
    untrackedFiles,
    ignoredLocalFiles,
    unpushedCommitsCount,
    uniqueReflogEntries,
    uniqueReflogCommit,
    isShallowHistory,
    hasSubmodules,
    hasNestedGitRepo: beforeScan.hasNestedGitRepo,
    hasActiveMountPoint: beforeScan.hasActiveMountPoint,
    hasSymlinkHazard: beforeScan.hasSymlinkHazard,
    hasLockOrOpenFiles: hasIndexLock || options.openFileHandlesDetected === true || osOpenHandles,
    externalBorrowingScanned,
    externalPackageInboundLinks: inboundLinks,
    runningProcesses: [...(options.runningProcesses ?? []), ...osRunningProcesses],
    unreadableDirectories: unreadableGit
      ? [...beforeScan.unreadableDirectories, actualCanonical]
      : beforeScan.unreadableDirectories,
    cacheMixedEvidenceFiles: beforeScan.cacheMixedEvidenceFiles,
    occupancyProbeComplete,
    estimatedLogicalBytes: beforeScan.logicalBytes,
    deleteAuthorizationPresent: options.authorized,
    beforeFingerprint: beforeScan.fingerprint,
    afterFingerprint: afterScan.fingerprint,
  });
}

/**
 * Verifies that `reg.mergeProofRef` resolves to a REAL, currently verified merge proof on `record`
 * matching this worktree's `sourceHead` (and task when bound). Any fabricated string returns false.
 */
function isWorktreeMergeProofVerifiedOnRecord(
  record: Readonly<ProjectRecord>,
  reg: Readonly<WorktreeRegistration>,
): boolean {
  const ref = reg.mergeProofRef?.trim();
  if (!ref) return false;
  if (record.deliveryStages?.merge?.status !== 'verified') return false;
  const conditions = record.conditions ?? [];
  for (const cond of conditions) {
    if (cond.kind !== 'merge-proof' || cond.status !== 'satisfied') continue;
    if (cond.evidence.some((ev) => ev.readPermissionRevoked === true)) continue;
    if (reg.taskId && cond.boundTaskId && cond.boundTaskId !== reg.taskId) continue;
    const matched = cond.evidence.some(
      (ev) =>
        ev.kind === 'verified-merge-proof' &&
        ev.verified &&
        !ev.readPermissionRevoked &&
        ev.id === ref &&
        ev.sourceCommit === reg.sourceHead,
    );
    if (matched) return true;
  }
  return false;
}

export async function previewProjectWorktreesReadOnly(
  record: Readonly<ProjectRecord>,
  options: {
    currentDeviceId?: string;
    runningProcessesByPath?: ReadonlyMap<string, readonly WorktreeRunningProcess[]>;
    externalLinksByPath?: ReadonlyMap<string, readonly WorktreeBorrowingRelation[]>;
    activeAutoFixSessionIds?: ReadonlySet<string>;
    occupancyProbeComplete?: boolean;
  } = {},
): Promise<WorktreeCleanupPreviewResult[]> {
  const registrations = record.worktreeRegistrations ?? [];
  const results: WorktreeCleanupPreviewResult[] = [];
  for (const reg of registrations) {
    const derivedProcesses: WorktreeRunningProcess[] = [
      ...(options.runningProcessesByPath?.get(reg.canonicalPath) ?? []),
    ];
    for (const task of record.tasks) {
      for (const worker of task.workers) {
        const workerPath = worker.worktree;
        if (!workerPath) continue;
        const workerCanonical = await realpath(workerPath).catch(() => resolve(workerPath));
        if (workerCanonical !== reg.canonicalPath && workerPath !== reg.canonicalPath) continue;
        if (
          worker.pendingStart !== undefined ||
          worker.state === 'working' ||
          worker.state === 'queued' ||
          worker.state === 'waiting on you'
        ) {
          derivedProcesses.push({
            kind: 'active-session',
            command: `worker:${worker.id} (${worker.state})`,
          });
        }
        if (worker.appSessionId && options.activeAutoFixSessionIds?.has(worker.appSessionId)) {
          derivedProcesses.push({
            kind: 'autofix',
            command: `autofix:${worker.id}`,
          });
        }
      }
    }
    const scannedExternalLinks = options.externalLinksByPath?.get(reg.canonicalPath);
    results.push(
      await probeWorktreeCleanupReadOnly(reg, {
        currentDeviceId: options.currentDeviceId,
        // C2: Verify mergeProofRef against a real verified merge-proof record matching this worktree's sourceHead.
        mergeProofVerified: isWorktreeMergeProofVerifiedOnRecord(record, reg),
        runningProcesses: derivedProcesses,
        // C4: Never assume zero external inbound links unless an external scan result was provided.
        ...(scannedExternalLinks !== undefined
          ? { externalPackageInboundLinks: scannedExternalLinks, externalBorrowingScanned: true }
          : { externalBorrowingScanned: false }),
        occupancyProbeComplete: options.occupancyProbeComplete,
      }),
    );
  }
  return results;
}
