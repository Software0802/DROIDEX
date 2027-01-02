import { isRecord } from './crypto';

export const MAX_REMOTE_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_REMOTE_UPLOAD_BASE64_CHARS = 4 * Math.ceil(MAX_REMOTE_UPLOAD_BYTES / 3);
export const MAX_REMOTE_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_REMOTE_UPLOADS_PER_DEVICE = 50;
export const DEFAULT_REMOTE_INTERACTION_TTL_MS = 10 * 60_000;

export type ComputerA4ErrorCode =
  | 'path_not_authorized'
  | 'host_only_action'
  | 'interaction_not_found'
  | 'interaction_expired'
  | 'interaction_replaced'
  | 'interaction_rejected'
  | 'interaction_unconfirmed'
  | 'upload_rejected'
  | 'git_error'
  | 'worktree_unconfirmed'
  | 'decision_authorization_required';

export const COMPUTER_A4_ERROR_CODES: readonly ComputerA4ErrorCode[] = [
  'decision_authorization_required',
  'worktree_unconfirmed',
  'path_not_authorized',
  'host_only_action',
  'interaction_not_found',
  'interaction_expired',
  'interaction_replaced',
  'interaction_rejected',
  'interaction_unconfirmed',
  'upload_rejected',
  'git_error',
];

export function isComputerA4ErrorCode(value: unknown): value is ComputerA4ErrorCode {
  return (
    typeof value === 'string' && (COMPUTER_A4_ERROR_CODES as readonly string[]).includes(value)
  );
}

export interface AuthorizedDirectoryEntry {
  id: string;
  path: string;
  label: string;
  addedAt: number;
}

export interface ComputerAuthorizedDirsState {
  directories: AuthorizedDirectoryEntry[];
}

export interface RemoteProjectEntry {
  rootId: string;
  rootPath: string;
  path: string;
  name: string;
  isGitRepo: boolean;
  currentBranch?: string | null;
}

export interface RemoteBranchInfo {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  current: boolean;
  merged?: boolean;
}

export interface RemoteWorktreeInfo {
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  isMain: boolean;
  isCurrent: boolean;
}

export interface RemoteProjectBranchesResult {
  projectPath: string;
  isGitRepo: boolean;
  currentBranch: string | null;
  detached: boolean;
  localBranches: RemoteBranchInfo[];
  remoteBranches: { name: string }[];
  worktrees: RemoteWorktreeInfo[];
}

export interface RemoteBranchCheckoutResult {
  projectPath: string;
  currentBranch: string | null;
  detached: boolean;
  ok: true;
}

export interface RemoteWorktreeCreateResult {
  projectPath: string;
  worktreePath: string;
  branch?: string;
}

export interface RemoteUploadedAttachment {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  kind: 'image' | 'file';
  sizeBytes: number;
  sha256: string;
  appSessionId?: string;
}

export type RemoteApprovalRiskTier = 'ordinary' | 'high_risk' | 'host_only';

export type RemoteApprovalBlockReason =
  | 'always_allow_forbidden'
  | 'sign_in_host_only'
  | 'credentials_host_only'
  | 'privilege_escalation_host_only'
  | 'high_risk_host_approval_required';

export interface RemoteApprovalEvent {
  type: 'remote.approval.requested';
  appSessionId: string;
  requestId: string;
  hostGeneration: string;
  kind: string;
  title: string;
  detail: string;
  diff?: string;
  riskTier: 'ordinary';
  allowedDecisions: ('allow_once' | 'deny')[];
  canAlwaysAllow: false;
  expiresAt: number;
}

export interface RemoteInteractionSettlement {
  requestId: string;
  appSessionId: string;
  hostGeneration: string;
  status: 'settled' | 'expired' | 'replaced' | 'cancelled';
  settledBy: 'host' | 'remote' | 'system';
  actorId?: string;
  actorName?: string;
  decision: string;
  settledAt: number;
}

export interface RemoteApprovalSettledEvent {
  type: 'remote.approval.settled';
  settlement: RemoteInteractionSettlement;
}

export interface RemoteQuestionOption {
  label: string;
  description?: string;
}

export interface RemoteQuestionItem {
  index: number;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: RemoteQuestionOption[];
}

export interface RemoteQuestionAnswer {
  index: number;
  selected: string[];
  custom?: string;
}

export interface RemoteQuestionEvent {
  type: 'remote.question.requested';
  appSessionId: string;
  requestId: string;
  hostGeneration: string;
  questions: RemoteQuestionItem[];
  whileWorking?: boolean;
  expiresAt: number;
}

export interface RemoteQuestionSettledEvent {
  type: 'remote.question.settled';
  settlement: RemoteInteractionSettlement;
}

export interface RemoteInteractionRespondResult {
  appSessionId: string;
  interactionRequestId: string;
  applied: boolean;
  alreadySettled: boolean;
  settlement: RemoteInteractionSettlement;
}

export type ComputerA4ClientMessage =
  | { type: 'projects.list'; requestId: string; rootPath?: string }
  | { type: 'project.branches'; requestId: string; projectPath: string }
  | {
      type: 'project.branch.checkout';
      requestId: string;
      projectPath: string;
      branch: string;
      create?: boolean;
      base?: string;
      allowDirty?: boolean;
    }
  | {
      type: 'project.worktree.create';
      requestId: string;
      clientRequestId: string;
      projectPath: string;
      branch?: string;
      base?: string;
      newBranch?: boolean;
      detached?: boolean;
      name?: string;
    }
  | {
      type: 'session.create';
      requestId: string;
      clientRequestId: string;
      cwd: string;
      title?: string;
      goal?: string;
      provider?: string;
      modelId?: string;
      reasoningEffort?: string;
      interactionMode?: 'auto' | 'spec';
      autonomy?: string;
      attachmentIds?: string[];
    }
  | {
      type: 'attachment.upload';
      requestId: string;
      appSessionId?: string;
      kind: 'image' | 'file';
      fileName: string;
      mimeType: string;
      dataBase64: string;
      sha256?: string;
    }
  | {
      type: 'approval.respond';
      requestId: string;
      appSessionId: string;
      interactionRequestId: string;
      hostGeneration: string;
      decision: string;
      persistRule?: boolean;
    }
  | {
      type: 'question.respond';
      requestId: string;
      appSessionId: string;
      interactionRequestId: string;
      hostGeneration: string;
      cancelled: boolean;
      answers: RemoteQuestionAnswer[];
    }
  | { type: 'session.stop'; requestId: string; appSessionId: string }
  | {
      type:
        | 'authorized_dirs.add'
        | 'authorized_dirs.remove'
        | 'session.escalate_permissions'
        | 'secret.respond'
        | 'auth.sign_in';
      requestId: string;
      payload?: unknown;
    };

export type ComputerA4HostMessage<TSessionSummary = unknown> =
  | {
      type: 'projects.list.result';
      requestId: string;
      authorizedDirs: AuthorizedDirectoryEntry[];
      projects: RemoteProjectEntry[];
    }
  | ({
      type: 'project.branches.result';
      requestId: string;
    } & RemoteProjectBranchesResult)
  | ({
      type: 'project.branch.checkout.result';
      requestId: string;
    } & RemoteBranchCheckoutResult)
  | ({
      type: 'project.worktree.create.result';
      requestId: string;
    } & RemoteWorktreeCreateResult)
  | {
      type: 'session.create.result';
      requestId: string;
      clientRequestId: string;
      session: TSessionSummary;
      deduplicated: boolean;
    }
  | {
      type: 'attachment.upload.result';
      requestId: string;
      attachment: RemoteUploadedAttachment;
    }
  | ({
      type: 'approval.respond.result';
      requestId: string;
    } & RemoteInteractionRespondResult)
  | ({
      type: 'question.respond.result';
      requestId: string;
    } & RemoteInteractionRespondResult)
  | { type: 'session.stop.result'; requestId: string; appSessionId: string; ok: true };

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const MAX_PATH_CHARS = 4_096;
const MAX_UPLOAD_WIRE_BASE64_CHARS = MAX_REMOTE_UPLOAD_BASE64_CHARS + 1024 * 1024;

function validRequestId(value: unknown): string {
  if (typeof value !== 'string' || !REQUEST_ID_PATTERN.test(value)) {
    throw new Error('Invalid request ID.');
  }
  return value;
}

function validSessionId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new Error('Invalid session ID.');
  }
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 0x20) throw new Error('Invalid session ID.');
  }
  return value;
}

function validPathString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_CHARS) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

export function parseAttachmentIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_REMOTE_ATTACHMENTS_PER_MESSAGE) {
    throw new Error('Invalid attachment IDs.');
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !ATTACHMENT_ID_PATTERN.test(item)) {
      throw new Error('Invalid attachment ID.');
    }
    result.push(item);
  }
  return result;
}

function parseQuestionAnswers(value: unknown): RemoteQuestionAnswer[] {
  if (!Array.isArray(value) || value.length > 64) {
    throw new Error('Invalid question answers.');
  }
  return value.map((item) => {
    if (!isRecord(item)) throw new Error('Invalid question answer.');
    if (typeof item.index !== 'number' || !Number.isSafeInteger(item.index) || item.index < 0) {
      throw new Error('Invalid question answer index.');
    }
    if (
      !Array.isArray(item.selected) ||
      item.selected.length > 64 ||
      !item.selected.every((s) => typeof s === 'string' && s.length <= 2_000)
    ) {
      throw new Error('Invalid question answer selection.');
    }
    if (
      item.custom !== undefined &&
      (typeof item.custom !== 'string' || item.custom.length > 16_000)
    ) {
      throw new Error('Invalid custom question answer.');
    }
    return {
      index: item.index,
      selected: item.selected,
      ...(item.custom !== undefined ? { custom: item.custom } : {}),
    };
  });
}

function parseSettlement(value: unknown): RemoteInteractionSettlement {
  if (!isRecord(value)) throw new Error('Invalid settlement.');
  if (
    typeof value.requestId !== 'string' ||
    !REQUEST_ID_PATTERN.test(value.requestId) ||
    typeof value.appSessionId !== 'string' ||
    typeof value.hostGeneration !== 'string' ||
    (value.status !== 'settled' &&
      value.status !== 'expired' &&
      value.status !== 'replaced' &&
      value.status !== 'cancelled') ||
    (value.settledBy !== 'host' && value.settledBy !== 'remote' && value.settledBy !== 'system') ||
    typeof value.decision !== 'string' ||
    typeof value.settledAt !== 'number' ||
    !Number.isFinite(value.settledAt)
  ) {
    throw new Error('Invalid interaction settlement.');
  }
  return {
    requestId: value.requestId,
    appSessionId: validSessionId(value.appSessionId),
    hostGeneration: value.hostGeneration,
    status: value.status,
    settledBy: value.settledBy,
    ...(typeof value.actorId === 'string' ? { actorId: value.actorId } : {}),
    ...(typeof value.actorName === 'string' ? { actorName: value.actorName } : {}),
    decision: value.decision,
    settledAt: value.settledAt,
  };
}

export function parseComputerA4ClientMessage(
  value: Record<string, unknown>,
): ComputerA4ClientMessage | null {
  switch (value.type) {
    case 'projects.list':
      return {
        type: 'projects.list',
        requestId: validRequestId(value.requestId),
        ...(value.rootPath !== undefined
          ? { rootPath: validPathString(value.rootPath, 'rootPath') }
          : {}),
      };
    case 'project.branches':
      return {
        type: 'project.branches',
        requestId: validRequestId(value.requestId),
        projectPath: validPathString(value.projectPath, 'projectPath'),
      };
    case 'project.branch.checkout':
      if (
        typeof value.branch !== 'string' ||
        value.branch.length === 0 ||
        value.branch.length > 256
      ) {
        throw new Error('Invalid branch name.');
      }
      if (value.base !== undefined && (typeof value.base !== 'string' || value.base.length > 256)) {
        throw new Error('Invalid base ref.');
      }
      return {
        type: 'project.branch.checkout',
        requestId: validRequestId(value.requestId),
        projectPath: validPathString(value.projectPath, 'projectPath'),
        branch: value.branch,
        ...(typeof value.create === 'boolean' ? { create: value.create } : {}),
        ...(value.base !== undefined ? { base: value.base } : {}),
        ...(typeof value.allowDirty === 'boolean' ? { allowDirty: value.allowDirty } : {}),
      };
    case 'project.worktree.create':
      if (
        value.branch !== undefined &&
        (typeof value.branch !== 'string' || value.branch.length > 256)
      ) {
        throw new Error('Invalid worktree branch.');
      }
      if (value.base !== undefined && (typeof value.base !== 'string' || value.base.length > 256)) {
        throw new Error('Invalid worktree base.');
      }
      if (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 256)) {
        throw new Error('Invalid worktree name.');
      }
      return {
        type: 'project.worktree.create',
        requestId: validRequestId(value.requestId),
        clientRequestId: validRequestId(value.clientRequestId),
        projectPath: validPathString(value.projectPath, 'projectPath'),
        ...(value.branch !== undefined ? { branch: value.branch } : {}),
        ...(value.base !== undefined ? { base: value.base } : {}),
        ...(typeof value.newBranch === 'boolean' ? { newBranch: value.newBranch } : {}),
        ...(typeof value.detached === 'boolean' ? { detached: value.detached } : {}),
        ...(value.name !== undefined ? { name: value.name } : {}),
      };
    case 'session.create': {
      const clientRequestId = validRequestId(value.clientRequestId);
      const cwd = validPathString(value.cwd, 'cwd');
      if (
        value.title !== undefined &&
        (typeof value.title !== 'string' || value.title.length > 200)
      ) {
        throw new Error('Invalid session title.');
      }
      if (
        value.goal !== undefined &&
        (typeof value.goal !== 'string' || value.goal.length > 512_000)
      ) {
        throw new Error('Invalid session goal.');
      }
      if (
        value.provider !== undefined &&
        (typeof value.provider !== 'string' || value.provider.length > 64)
      ) {
        throw new Error('Invalid provider.');
      }
      if (
        value.modelId !== undefined &&
        (typeof value.modelId !== 'string' || value.modelId.length > 128)
      ) {
        throw new Error('Invalid model ID.');
      }
      if (
        value.reasoningEffort !== undefined &&
        (typeof value.reasoningEffort !== 'string' || value.reasoningEffort.length > 64)
      ) {
        throw new Error('Invalid reasoning effort.');
      }
      if (
        value.interactionMode !== undefined &&
        value.interactionMode !== 'auto' &&
        value.interactionMode !== 'spec'
      ) {
        throw new Error('Invalid interaction mode.');
      }
      if (
        value.autonomy !== undefined &&
        (typeof value.autonomy !== 'string' || value.autonomy.length > 64)
      ) {
        throw new Error('Invalid autonomy.');
      }
      const attachmentIds = parseAttachmentIds(value.attachmentIds);
      return {
        type: 'session.create',
        requestId: validRequestId(value.requestId),
        clientRequestId,
        cwd,
        ...(value.title !== undefined ? { title: value.title } : {}),
        ...(value.goal !== undefined ? { goal: value.goal } : {}),
        ...(value.provider !== undefined ? { provider: value.provider } : {}),
        ...(value.modelId !== undefined ? { modelId: value.modelId } : {}),
        ...(value.reasoningEffort !== undefined ? { reasoningEffort: value.reasoningEffort } : {}),
        ...(value.interactionMode !== undefined ? { interactionMode: value.interactionMode } : {}),
        ...(value.autonomy !== undefined ? { autonomy: value.autonomy } : {}),
        ...(attachmentIds !== undefined ? { attachmentIds } : {}),
      };
    }
    case 'attachment.upload':
      if (value.kind !== 'image' && value.kind !== 'file') {
        throw new Error('Invalid attachment kind.');
      }
      if (
        typeof value.fileName !== 'string' ||
        value.fileName.length === 0 ||
        value.fileName.length > 512
      ) {
        throw new Error('Invalid attachment filename.');
      }
      if (
        typeof value.mimeType !== 'string' ||
        value.mimeType.length === 0 ||
        value.mimeType.length > 128
      ) {
        throw new Error('Invalid attachment MIME type.');
      }
      if (
        typeof value.dataBase64 !== 'string' ||
        value.dataBase64.length === 0 ||
        value.dataBase64.length > MAX_UPLOAD_WIRE_BASE64_CHARS
      ) {
        throw new Error('Invalid attachment payload.');
      }
      if (
        value.sha256 !== undefined &&
        (typeof value.sha256 !== 'string' || !SHA256_HEX_PATTERN.test(value.sha256))
      ) {
        throw new Error('Invalid attachment SHA-256 digest.');
      }
      return {
        type: 'attachment.upload',
        requestId: validRequestId(value.requestId),
        ...(value.appSessionId !== undefined
          ? { appSessionId: validSessionId(value.appSessionId) }
          : {}),
        kind: value.kind,
        fileName: value.fileName,
        mimeType: value.mimeType,
        dataBase64: value.dataBase64,
        ...(value.sha256 !== undefined ? { sha256: value.sha256.toLowerCase() } : {}),
      };
    case 'approval.respond':
      if (
        typeof value.hostGeneration !== 'string' ||
        value.hostGeneration.length === 0 ||
        value.hostGeneration.length > 128
      ) {
        throw new Error('Invalid host generation.');
      }
      if (
        typeof value.decision !== 'string' ||
        value.decision.length === 0 ||
        value.decision.length > 64
      ) {
        throw new Error('Invalid approval decision.');
      }
      return {
        type: 'approval.respond',
        requestId: validRequestId(value.requestId),
        appSessionId: validSessionId(value.appSessionId),
        interactionRequestId: validRequestId(value.interactionRequestId),
        hostGeneration: value.hostGeneration,
        decision: value.decision,
        ...(typeof value.persistRule === 'boolean' ? { persistRule: value.persistRule } : {}),
      };
    case 'question.respond':
      if (
        typeof value.hostGeneration !== 'string' ||
        value.hostGeneration.length === 0 ||
        value.hostGeneration.length > 128
      ) {
        throw new Error('Invalid host generation.');
      }
      if (typeof value.cancelled !== 'boolean') {
        throw new Error('Invalid question response cancellation flag.');
      }
      return {
        type: 'question.respond',
        requestId: validRequestId(value.requestId),
        appSessionId: validSessionId(value.appSessionId),
        interactionRequestId: validRequestId(value.interactionRequestId),
        hostGeneration: value.hostGeneration,
        cancelled: value.cancelled,
        answers: parseQuestionAnswers(value.answers),
      };
    case 'session.stop':
      return {
        type: 'session.stop',
        requestId: validRequestId(value.requestId),
        appSessionId: validSessionId(value.appSessionId),
      };
    case 'authorized_dirs.add':
    case 'authorized_dirs.remove':
    case 'session.escalate_permissions':
    case 'secret.respond':
    case 'auth.sign_in':
      return {
        type: value.type,
        requestId: validRequestId(value.requestId),
        ...(value.payload !== undefined ? { payload: value.payload } : {}),
      };
    default:
      return null;
  }
}

export function parseComputerA4HostMessage<TSessionSummary>(
  value: Record<string, unknown>,
): ComputerA4HostMessage<TSessionSummary> | null {
  switch (value.type) {
    case 'projects.list.result':
      if (Array.isArray(value.authorizedDirs) && Array.isArray(value.projects)) {
        return {
          type: 'projects.list.result',
          requestId: validRequestId(value.requestId),
          authorizedDirs: value.authorizedDirs as AuthorizedDirectoryEntry[],
          projects: value.projects as RemoteProjectEntry[],
        };
      }
      throw new Error('Invalid projects list result.');
    case 'project.branches.result':
      if (
        typeof value.projectPath === 'string' &&
        typeof value.isGitRepo === 'boolean' &&
        (value.currentBranch === null || typeof value.currentBranch === 'string') &&
        typeof value.detached === 'boolean' &&
        Array.isArray(value.localBranches) &&
        Array.isArray(value.remoteBranches) &&
        Array.isArray(value.worktrees)
      ) {
        return {
          type: 'project.branches.result',
          requestId: validRequestId(value.requestId),
          projectPath: value.projectPath,
          isGitRepo: value.isGitRepo,
          currentBranch: value.currentBranch,
          detached: value.detached,
          localBranches: value.localBranches as RemoteBranchInfo[],
          remoteBranches: value.remoteBranches as { name: string }[],
          worktrees: value.worktrees as RemoteWorktreeInfo[],
        };
      }
      throw new Error('Invalid project branches result.');
    case 'project.branch.checkout.result':
      if (
        typeof value.projectPath === 'string' &&
        (value.currentBranch === null || typeof value.currentBranch === 'string') &&
        typeof value.detached === 'boolean' &&
        value.ok === true
      ) {
        return {
          type: 'project.branch.checkout.result',
          requestId: validRequestId(value.requestId),
          projectPath: value.projectPath,
          currentBranch: value.currentBranch,
          detached: value.detached,
          ok: true,
        };
      }
      throw new Error('Invalid branch checkout result.');
    case 'project.worktree.create.result':
      if (typeof value.projectPath === 'string' && typeof value.worktreePath === 'string') {
        return {
          type: 'project.worktree.create.result',
          requestId: validRequestId(value.requestId),
          projectPath: value.projectPath,
          worktreePath: value.worktreePath,
          ...(typeof value.branch === 'string' ? { branch: value.branch } : {}),
        };
      }
      throw new Error('Invalid worktree create result.');
    case 'session.create.result':
      if (isRecord(value.session) && typeof value.deduplicated === 'boolean') {
        return {
          type: 'session.create.result',
          requestId: validRequestId(value.requestId),
          clientRequestId: validRequestId(value.clientRequestId),
          session: value.session as TSessionSummary,
          deduplicated: value.deduplicated,
        };
      }
      throw new Error('Invalid session create result.');
    case 'attachment.upload.result':
      if (isRecord(value.attachment) && typeof value.attachment.attachmentId === 'string') {
        return {
          type: 'attachment.upload.result',
          requestId: validRequestId(value.requestId),
          attachment: value.attachment as unknown as RemoteUploadedAttachment,
        };
      }
      throw new Error('Invalid attachment upload result.');
    case 'approval.respond.result':
      if (typeof value.applied === 'boolean' && typeof value.alreadySettled === 'boolean') {
        return {
          type: 'approval.respond.result',
          requestId: validRequestId(value.requestId),
          appSessionId: validSessionId(value.appSessionId),
          interactionRequestId: validRequestId(value.interactionRequestId),
          applied: value.applied,
          alreadySettled: value.alreadySettled,
          settlement: parseSettlement(value.settlement),
        };
      }
      throw new Error('Invalid approval respond result.');
    case 'question.respond.result':
      if (typeof value.applied === 'boolean' && typeof value.alreadySettled === 'boolean') {
        return {
          type: 'question.respond.result',
          requestId: validRequestId(value.requestId),
          appSessionId: validSessionId(value.appSessionId),
          interactionRequestId: validRequestId(value.interactionRequestId),
          applied: value.applied,
          alreadySettled: value.alreadySettled,
          settlement: parseSettlement(value.settlement),
        };
      }
      throw new Error('Invalid question respond result.');
    case 'session.stop.result':
      if (value.ok === true) {
        return {
          type: 'session.stop.result',
          requestId: validRequestId(value.requestId),
          appSessionId: validSessionId(value.appSessionId),
          ok: true,
        };
      }
      throw new Error('Invalid session stop result.');
    default:
      return null;
  }
}
