import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';

import type { ProjectRecord, WorktreeBorrowingRelation, WorktreeRegistration } from './types.js';

const execFileAsync = promisify(execFile);

export interface WorktreeRunningProcess {
  kind: 'test-runner' | 'preview-server' | 'autofix' | 'active-session' | 'other';
  syntheticPid?: number;
  pid?: number;
  command: string;
}

export interface ThreeVersionFileSample {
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

export interface CleanupPreviewSideEffects {
  moved: 0;
  deleted: 0;
  unregistered: 0;
  killedProcesses: 0;
  pruned: 0;
}

export type CleanupPreviewErrorCode =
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
    if (errorCode === null) errorCode = code;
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
  if (probe.externalPackageInboundLinks.length > 0) {
    retainReasons.push('external-package-inbound-link');
    evidenceLocations.push(...probe.externalPackageInboundLinks.map((link) => link.borrowerPath));
    setError('WORKTREE_RETAINED_EXTERNAL_PACKAGE_LINK');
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

  // 11. Unmerged or unpushed commits.
  if (!probe.mergeProofVerified) {
    retainReasons.push('unmerged-to-target');
    setError('WORKTREE_RETAINED_UNPUSHED_OR_UNMERGED');
  }
  if (probe.unpushedCommitsCount > 0) {
    retainReasons.push('unpushed-commits-present');
    setError('WORKTREE_RETAINED_UNPUSHED_OR_UNMERGED');
  }

  // 12. Worktree-private unique reflog entries.
  if (probe.uniqueReflogEntries > 0) {
    retainReasons.push('unique-reflog-reachable-only');
    if (probe.uniqueReflogCommit) evidenceLocations.push(probe.uniqueReflogCommit);
    setError('WORKTREE_RETAINED_UNIQUE_REFLOG');
  }

  // 13. Submodules.
  if (probe.hasSubmodules) {
    retainReasons.push('submodule-state-present');
    evidenceLocations.push(join(probe.canonicalPath, '.gitmodules'));
    setError('WORKTREE_RETAINED_SUBMODULE');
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

// ---------------------------------------------------------------------------
// Read-only filesystem & Git probes (STRICTLY ZERO MUTATION / ZERO PRUNE)
// ---------------------------------------------------------------------------

async function gitReadOnly(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['--no-optional-locks', ...args], {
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
  dev: number;
}> {
  const canonicalPath = await realpath(dirPath);
  const info = await lstat(canonicalPath);
  return {
    canonicalPath,
    directoryIdentity: `dev${String(info.dev)}:ino${String(info.ino)}`,
    dev: info.dev,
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
    await gitReadOnly(identity.canonicalPath, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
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
  unreadableDirectories: string[];
  cacheMixedEvidenceFiles: string[];
}

const CACHE_DIR_PATTERN = /(?:^|\/)(?:\.cache|cache|tmp|\.tmp|dist-cache)(?:\/|$)/i;
const EVIDENCE_FILE_PATTERN = /\.(?:log|png|jpg|jpeg|webp|har|trace)$/i;

/**
 * Pure read-only directory walk that never follows symlinks, never modifies mtimes/files,
 * computes a deterministic directory fingerprint, logical byte sum, and safety hazards.
 */
async function scanWorktreeReadOnly(rootPath: string): Promise<TreeScanSummary> {
  const rootStat = await lstat(rootPath);
  const rootDev = rootStat.dev;
  const hash = createHash('sha256');
  let logicalBytes = 0;
  let hasNestedGitRepo = false;
  let hasActiveMountPoint = false;
  let hasSymlinkHazard = false;
  let hasLockFile = false;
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
        hasSymlinkHazard = true;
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
    unreadableDirectories,
    cacheMixedEvidenceFiles,
  };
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
    externalPackageInboundLinks?: readonly WorktreeBorrowingRelation[];
    runningProcesses?: readonly WorktreeRunningProcess[];
    occupancyProbeComplete?: boolean;
    openFileHandlesDetected?: boolean;
    actualCreationEpoch?: number;
  } = {},
): Promise<WorktreeCleanupPreviewResult> {
  const currentDeviceId = options.currentDeviceId ?? currentOriginDeviceId();
  const occupancyProbeComplete = options.occupancyProbeComplete ?? true;

  let actualCanonical = registration.canonicalPath;
  let actualInode = 'missing';
  try {
    const id = await readDirectoryIdentity(registration.canonicalPath);
    actualCanonical = id.canonicalPath;
    actualInode = id.directoryIdentity;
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

  const beforeScan = await scanWorktreeReadOnly(actualCanonical);

  // Read-only git inspections (--no-optional-locks ensures zero index.lock writes).
  const porcelain = await gitReadOnly(actualCanonical, [
    'status',
    '--porcelain=v1',
    '--ignored=matching',
    '-uall',
    '-z',
  ]).catch(() => null);

  let headStagedUnstagedDivergence = false;
  const untrackedFiles: string[] = [];
  const ignoredLocalFiles: string[] = [];
  let unreadableGit = porcelain === null;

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

  const gitDirRaw = await gitReadOnly(actualCanonical, ['rev-parse', '--path-format=absolute', '--git-dir']).catch(
    () => '',
  );
  let hasIndexLock = beforeScan.hasLockFile;
  if (gitDirRaw.trim() && isAbsolute(gitDirRaw.trim())) {
    const lockStat = await lstat(join(gitDirRaw.trim(), 'index.lock')).catch(() => undefined);
    if (lockStat) hasIndexLock = true;
  }

  const hasSubmodules = (await lstat(join(actualCanonical, '.gitmodules')).catch(() => undefined)) !== undefined;

  // Check whether any reflog commit is unreachable from refs/heads / refs/remotes (private worktree reflog).
  let uniqueReflogEntries = 0;
  let uniqueReflogCommit: string | undefined;
  const reflogRaw = await gitReadOnly(actualCanonical, ['reflog', 'show', 'HEAD', '--format=%H']).catch(
    () => '',
  );
  const reflogShas = [...new Set(reflogRaw.split('\n').map((s) => s.trim()).filter(Boolean))];
  if (reflogShas.length > 0) {
    const reachableRaw = await gitReadOnly(actualCanonical, ['rev-list', '--branches', '--remotes']).catch(
      () => '',
    );
    const reachable = new Set(reachableRaw.split('\n').map((s) => s.trim()).filter(Boolean));
    for (const sha of reflogShas) {
      if (!reachable.has(sha)) {
        uniqueReflogEntries += 1;
        uniqueReflogCommit ??= sha;
      }
    }
  }

  // Unpushed commits check against upstream if configured.
  let unpushedCommitsCount = 0;
  const upstreamAhead = await gitReadOnly(actualCanonical, [
    'rev-list',
    '--count',
    '@{upstream}..HEAD',
  ]).catch(() => null);
  if (upstreamAhead !== null) {
    const parsed = Number.parseInt(upstreamAhead.trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) unpushedCommitsCount = parsed;
  }

  const afterScan = await scanWorktreeReadOnly(actualCanonical);

  const inboundLinks = [
    ...(registration.borrowingRelations ?? []),
    ...(options.externalPackageInboundLinks ?? []),
  ];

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
    mergeProofVerified: options.mergeProofVerified ?? Boolean(registration.mergeProofRef),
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
    hasLockOrOpenFiles: hasIndexLock || options.openFileHandlesDetected === true,
    externalPackageInboundLinks: inboundLinks,
    runningProcesses: options.runningProcesses ?? [],
    unreadableDirectories: unreadableGit
      ? [...beforeScan.unreadableDirectories, actualCanonical]
      : beforeScan.unreadableDirectories,
    cacheMixedEvidenceFiles: beforeScan.cacheMixedEvidenceFiles,
    occupancyProbeComplete,
    estimatedLogicalBytes: beforeScan.logicalBytes,
    beforeFingerprint: beforeScan.fingerprint,
    afterFingerprint: afterScan.fingerprint,
  });
}

export async function previewProjectWorktreesReadOnly(
  record: Readonly<ProjectRecord>,
  options: {
    currentDeviceId?: string;
    runningProcessesByPath?: ReadonlyMap<string, readonly WorktreeRunningProcess[]>;
    externalLinksByPath?: ReadonlyMap<string, readonly WorktreeBorrowingRelation[]>;
    occupancyProbeComplete?: boolean;
  } = {},
): Promise<WorktreeCleanupPreviewResult[]> {
  const registrations = record.worktreeRegistrations ?? [];
  const mergeVerified = record.deliveryStages?.merge?.status === 'verified';
  const results: WorktreeCleanupPreviewResult[] = [];
  for (const reg of registrations) {
    results.push(
      await probeWorktreeCleanupReadOnly(reg, {
        currentDeviceId: options.currentDeviceId,
        mergeProofVerified: mergeVerified || Boolean(reg.mergeProofRef),
        runningProcesses: options.runningProcessesByPath?.get(reg.canonicalPath) ?? [],
        externalPackageInboundLinks: options.externalLinksByPath?.get(reg.canonicalPath) ?? [],
        occupancyProbeComplete: options.occupancyProbeComplete,
      }),
    );
  }
  return results;
}
