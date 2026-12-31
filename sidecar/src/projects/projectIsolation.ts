import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import type { ProjectFolder } from './projectFolder.js';
import type {
  ProjectCopiedProvenance,
  ProjectDowngradeProtection,
  ProjectRecord,
} from './types.js';

export const PROJECT_STORAGE_FORMAT_VERSION = 2;

export type ProjectResourceKind =
  | 'file'
  | 'attachment'
  | 'cache'
  | 'thumbnail'
  | 'download'
  | 'notification'
  | 'log'
  | 'waiting'
  | 'backup'
  | 'search';

export class CrossProjectAccessError extends Error {
  readonly code = 'CROSS_PROJECT_ACCESS_DENIED';

  constructor(
    readonly actorProjectId: string,
    readonly resourceKind: ProjectResourceKind,
    message: string,
    readonly targetProjectId?: string,
  ) {
    super(message);
    this.name = 'CrossProjectAccessError';
  }
}

export class DowngradeProtectionError extends Error {
  readonly code = 'DOWNGRADE_PROTECTION_BLOCKED';

  constructor(
    readonly protectedProjectIds: readonly string[],
    readonly reasons: readonly string[],
    message?: string,
  ) {
    super(
      message ??
        `Refused legacy write: ${String(protectedProjectIds.length)} Project(s) carry active restrictions or pending intents that require writer version ${String(PROJECT_STORAGE_FORMAT_VERSION)}+ (${reasons.join('; ') || 'downgrade guard active'}).`,
    );
    this.name = 'DowngradeProtectionError';
  }
}

export class UnrecoverableProjectStoreError extends Error {
  readonly code = 'PROJECT_STORE_UNRECOVERABLE';

  constructor(message: string) {
    super(message);
    this.name = 'UnrecoverableProjectStoreError';
  }
}

const SAFE_PROJECT_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function assertSafeProjectId(projectId: string): string {
  if (!SAFE_PROJECT_SEGMENT.test(projectId) || projectId === '.' || projectId === '..') {
    throw new CrossProjectAccessError(
      projectId,
      'file',
      `Invalid Project identifier "${projectId}": path separators and traversal segments are refused.`,
    );
  }
  return projectId;
}

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) sorted[key] = canonicalValue(entry);
    }
    return sorted;
  }
  return value;
}

/** Deterministic fingerprint of a ProjectRecord for migration and recovery reconciliation. */
export function recordFingerprint(record: Readonly<ProjectRecord>): string {
  return sha256Hex(JSON.stringify(canonicalValue(record))).slice(0, 24);
}

/** Whether a record currently carries v2-only rules/conditions/proofs/intents that a legacy v1 client must not overwrite or run. */
export function effectiveDowngradeProtection(
  record: Readonly<ProjectRecord>,
): ProjectDowngradeProtection | undefined {
  const reasons: string[] = [];
  const activeRestrictions = (record.restrictions ?? []).filter(
    (entry) => entry.status === 'active' || entry.status === 'pending-clarification',
  );
  if (activeRestrictions.length > 0) {
    reasons.push(
      ...activeRestrictions.map(
        (entry) => `${entry.kind} (${entry.status}, rev ${String(entry.ruleRevision)})`,
      ),
    );
  }
  const conditionsCount = record.conditions?.length ?? 0;
  if (conditionsCount > 0) {
    reasons.push(`${String(conditionsCount)} acceptance condition(s)`);
  }
  const provenanceCount = record.copiedProvenance?.length ?? 0;
  if (provenanceCount > 0) {
    reasons.push(`${String(provenanceCount)} read-only provenance copy(ies)`);
  }
  if (
    record.deliveryStages &&
    (record.deliveryStages.check !== undefined ||
      record.deliveryStages.merge !== undefined ||
      record.deliveryStages.package !== undefined ||
      record.deliveryStages.release !== undefined)
  ) {
    reasons.push('delivery stage proofs');
  }
  if (
    record.tasks.some(
      (task) =>
        (task.authorChain?.length ?? 0) > 0 ||
        (task.taskRevision !== undefined && task.taskRevision > 1) ||
        (task.verificationStatus !== undefined && task.verificationStatus !== 'unverified') ||
        task.verifiedAtTaskRevision !== undefined ||
        task.verifiedAtSourceCommit !== undefined ||
        task.newCommitsAfterVerification === true,
    )
  ) {
    reasons.push('task verification/author-chain state');
  }

  const explicit = record.downgradeProtection;
  const explicitActive =
    explicit !== undefined &&
    (explicit.minWriterVersion > 1 ||
      explicit.activeRestrictions > 0 ||
      explicit.pendingIntents > 0);
  if (!explicitActive && reasons.length === 0) return undefined;

  const mergedReasons = [...new Set([...(explicitActive ? explicit.reasons : []), ...reasons])];
  return {
    minWriterVersion: Math.max(
      explicitActive ? explicit.minWriterVersion : 1,
      PROJECT_STORAGE_FORMAT_VERSION,
    ),
    reasons: mergedReasons.length > 0 ? mergedReasons : ['v2 downgrade guard active'],
    ruleRevision: Math.max(explicit?.ruleRevision ?? 0, record.ruleRevision ?? 0),
    activeRestrictions: Math.max(
      explicitActive ? explicit.activeRestrictions : 0,
      activeRestrictions.length,
    ),
    pendingIntents: explicitActive ? explicit.pendingIntents : 0,
    updatedAt: Math.max(explicit?.updatedAt ?? 0, record.updatedAt),
  };
}

const PROVENANCE_PREFIX = '<!-- droidex-provenance:';
const PROVENANCE_SUFFIX = '-->';

export function formatProvenanceCopy(
  content: string,
  provenance: Omit<ProjectCopiedProvenance, 'targetPath' | 'targetVersion'>,
): string {
  const meta = JSON.stringify({
    sourceProjectId: provenance.sourceProjectId,
    sourcePath: provenance.sourcePath,
    sourceVersion: provenance.sourceVersion,
    copiedAt: provenance.copiedAt,
    readOnly: true,
    inheritedPermissions: [],
  });
  return `${PROVENANCE_PREFIX} ${meta} ${PROVENANCE_SUFFIX}\n\n${content}`;
}

export function parseProvenanceHeader(
  content: string,
): Omit<ProjectCopiedProvenance, 'targetPath' | 'targetVersion'> | undefined {
  if (!content.startsWith(PROVENANCE_PREFIX)) return undefined;
  const end = content.indexOf(PROVENANCE_SUFFIX);
  if (end < 0) return undefined;
  const json = content.slice(PROVENANCE_PREFIX.length, end).trim();
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object') return undefined;
    const raw = parsed as Record<string, unknown>;
    if (
      typeof raw.sourceProjectId !== 'string' ||
      typeof raw.sourcePath !== 'string' ||
      typeof raw.sourceVersion !== 'string' ||
      typeof raw.copiedAt !== 'number' ||
      raw.readOnly !== true ||
      !Array.isArray(raw.inheritedPermissions) ||
      raw.inheritedPermissions.length !== 0
    )
      return undefined;
    return {
      sourceProjectId: raw.sourceProjectId,
      sourcePath: raw.sourcePath,
      sourceVersion: raw.sourceVersion,
      copiedAt: raw.copiedAt,
      readOnly: true,
      inheritedPermissions: [],
    };
  } catch {
    return undefined;
  }
}

export function isPathInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

async function resolveNoEscape(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

export interface ProjectScopeContext {
  projectId: string;
  allowedRoots: readonly string[];
  otherProjectRoots: ReadonlyMap<string, readonly string[]>;
  waitingIds: ReadonlySet<string>;
  sessionIds: ReadonlySet<string>;
}

export interface ProjectResourceAccessInput {
  kind: ProjectResourceKind;
  targetProjectId?: string;
  path?: string;
  waitingId?: string;
  appSessionId?: string;
}

/**
 * Enforces strict cross-project boundaries across files, attachments, caches,
 * thumbnails, downloads, notifications, logs, waiting items, backups, and search scopes.
 */
export async function assertProjectResourceAccess(
  scope: ProjectScopeContext,
  request: ProjectResourceAccessInput,
): Promise<void> {
  if (request.targetProjectId !== undefined && request.targetProjectId !== scope.projectId) {
    throw new CrossProjectAccessError(
      scope.projectId,
      request.kind,
      `Project ${scope.projectId} cannot access ${request.kind} belonging to Project ${request.targetProjectId}. Explicit user-selected read-only copy is required.`,
      request.targetProjectId,
    );
  }
  if (request.waitingId !== undefined && !scope.waitingIds.has(request.waitingId)) {
    throw new CrossProjectAccessError(
      scope.projectId,
      'waiting',
      `Waiting item ${request.waitingId} does not belong to Project ${scope.projectId}.`,
    );
  }
  if (request.appSessionId !== undefined && !scope.sessionIds.has(request.appSessionId)) {
    throw new CrossProjectAccessError(
      scope.projectId,
      request.kind,
      `Session ${request.appSessionId} does not belong to Project ${scope.projectId}.`,
    );
  }
  if (request.path !== undefined) {
    const resolvedInput = isAbsolute(request.path)
      ? resolve(request.path)
      : resolve(scope.allowedRoots[0] ?? '', request.path);
    const resolvedReal = await resolveNoEscape(resolvedInput);

    // Reject symlinks escaping outside allowed roots.
    try {
      const info = await lstat(resolvedInput);
      if (info.isSymbolicLink()) {
        const resolvedAllowed = await Promise.all(scope.allowedRoots.map(resolveNoEscape));
        if (!resolvedAllowed.some((root) => isPathInside(root, resolvedReal))) {
          throw new CrossProjectAccessError(
            scope.projectId,
            request.kind,
            `Symlink ${request.path} escapes Project ${scope.projectId} boundaries.`,
          );
        }
      }
    } catch (error) {
      if (error instanceof CrossProjectAccessError) throw error;
    }

    for (const [otherId, roots] of scope.otherProjectRoots) {
      const resolvedOtherRoots = await Promise.all(roots.map(resolveNoEscape));
      if (
        resolvedOtherRoots.some(
          (otherRoot) => isPathInside(otherRoot, resolvedInput) || isPathInside(otherRoot, resolvedReal),
        )
      ) {
        throw new CrossProjectAccessError(
          scope.projectId,
          request.kind,
          `Project ${scope.projectId} cannot access ${request.kind} inside Project ${otherId}.`,
          otherId,
        );
      }
    }

    const resolvedAllowed = await Promise.all(scope.allowedRoots.map(resolveNoEscape));
    const insideAllowed = resolvedAllowed.some(
      (allowedRoot) =>
        isPathInside(allowedRoot, resolvedInput) && isPathInside(allowedRoot, resolvedReal),
    );
    if (!insideAllowed) {
      throw new CrossProjectAccessError(
        scope.projectId,
        request.kind,
        `Path ${request.path} is outside Project ${scope.projectId}'s isolated roots.`,
      );
    }
  }
}

export function buildProjectScopeContext(
  actor: Readonly<ProjectRecord>,
  records: readonly Readonly<ProjectRecord>[],
  quarantinedProjectIds: readonly (string | undefined)[],
  folderFor: (projectId: string) => string,
): ProjectScopeContext {
  const workerWorktrees = (record: Readonly<ProjectRecord>) =>
    record.tasks.flatMap((task) => task.workers.flatMap(({ worktree }) => worktree ?? []));
  const allowedRoots = [folderFor(actor.id), actor.cwd, ...workerWorktrees(actor)];
  const otherProjectRoots = new Map<string, readonly string[]>();
  for (const other of records) {
    if (other.id === actor.id) continue;
    const roots = [folderFor(other.id), ...workerWorktrees(other)];
    if (other.cwd !== actor.cwd && !isPathInside(other.cwd, actor.cwd)) roots.push(other.cwd);
    otherProjectRoots.set(other.id, roots);
  }
  for (const qId of quarantinedProjectIds) {
    if (qId && qId !== actor.id && !otherProjectRoots.has(qId)) {
      try {
        otherProjectRoots.set(qId, [folderFor(qId)]);
      } catch {
        // Invalid quarantined folder name cannot be joined; ignore.
      }
    }
  }
  const waitingIds = new Set(actor.waiting.map((item) => item.id));
  const sessionIds = new Set<string>();
  if (actor.lead.appSessionId) sessionIds.add(actor.lead.appSessionId);
  for (const prior of actor.earlierLeads ?? []) sessionIds.add(prior.appSessionId);
  for (const task of actor.tasks) {
    if (task.rescue?.appSessionId) sessionIds.add(task.rescue.appSessionId);
    for (const worker of task.workers) if (worker.appSessionId) sessionIds.add(worker.appSessionId);
  }
  return { projectId: actor.id, allowedRoots, otherProjectRoots, waitingIds, sessionIds };
}

export async function copyProjectFileReadOnly(params: {
  folder: ProjectFolder;
  sourceProjectId: string;
  sourcePath: string;
  target: ProjectRecord;
  targetSlug: string;
  explicitlySelectedByUser: boolean;
  now: number;
  replace: (record: ProjectRecord) => Promise<ProjectRecord>;
}): Promise<ProjectCopiedProvenance> {
  const {
    folder,
    sourceProjectId,
    sourcePath,
    target,
    targetSlug,
    explicitlySelectedByUser,
    now,
    replace,
  } = params;
  if (!explicitlySelectedByUser) {
    throw new CrossProjectAccessError(
      target.id,
      'file',
      `Implicit cross-project copy from ${sourceProjectId} to ${target.id} is refused; explicit user selection is required.`,
      sourceProjectId,
    );
  }
  if (sourceProjectId === target.id) {
    throw new Error('Source and target Projects must differ for a cross-project copy.');
  }
  const sourceFile = await folder.read(sourceProjectId, sourcePath);
  const targetPath = `notes/${targetSlug}.md`;
  const baseProvenance = {
    sourceProjectId,
    sourcePath,
    sourceVersion: sourceFile.version,
    copiedAt: now,
    readOnly: true as const,
    inheritedPermissions: [] as [],
  };
  const wrapped = formatProvenanceCopy(sourceFile.content, baseProvenance);
  const targetVersion = await folder.write(target.id, targetPath, wrapped);
  const provenance: ProjectCopiedProvenance = {
    ...baseProvenance,
    targetPath,
    targetVersion,
  };
  try {
    await replace({
      ...target,
      copiedProvenance: [...(target.copiedProvenance ?? []), provenance],
    });
  } catch (error) {
    await folder.restore(target.id, targetPath, undefined);
    throw error;
  }
  return provenance;
}
