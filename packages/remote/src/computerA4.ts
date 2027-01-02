import { isRecord } from './crypto';
export type ComputerA4ErrorCode =
  | 'path_not_authorized'
  | 'host_only_action'
  | 'interaction_not_found'
  | 'interaction_expired'
  | 'interaction_replaced'
  | 'interaction_rejected'
  | 'interaction_unconfirmed'
  | 'decision_authorization_required';
export function isComputerA4ErrorCode(value: unknown): value is ComputerA4ErrorCode {
  return (
    typeof value === 'string' &&
    [
      'path_not_authorized',
      'host_only_action',
      'interaction_not_found',
      'interaction_expired',
      'interaction_replaced',
      'interaction_rejected',
      'interaction_unconfirmed',
      'decision_authorization_required',
    ].includes(value)
  );
}

export const DEFAULT_REMOTE_INTERACTION_TTL_MS = 10 * 60_000;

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

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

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

export type ComputerA4ClientMessage =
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
    };

export type ComputerA4HostMessage =
  | ({
      type: 'approval.respond.result';
      requestId: string;
    } & RemoteInteractionRespondResult)
  | ({
      type: 'question.respond.result';
      requestId: string;
    } & RemoteInteractionRespondResult);

export function parseComputerA4ClientMessage(
  value: Record<string, unknown>,
): ComputerA4ClientMessage | null {
  switch (value.type) {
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
    default:
      return null;
  }
}

export function parseComputerA4HostMessage(
  value: Record<string, unknown>,
): ComputerA4HostMessage | null {
  switch (value.type) {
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
    default:
      return null;
  }
}
