import crypto from 'node:crypto';
import type { PermissionKind } from '@droidex/protocol';
import {
  DEFAULT_REMOTE_INTERACTION_TTL_MS,
  type ComputerA4ErrorCode,
  type RemoteApprovalBlockReason,
  type RemoteApprovalEvent,
  type RemoteApprovalRiskTier,
  type RemoteApprovalSettledEvent,
  type RemoteInteractionRespondResult,
  type RemoteInteractionSettlement,
  type RemoteQuestionAnswer,
  type RemoteQuestionEvent,
  type RemoteQuestionItem,
  type RemoteQuestionSettledEvent,
} from '../../../packages/remote/src/computerA4.js';
import {
  gatePrompts,
  requestsSandboxAccess,
  worktreeGateContext,
  type GateApproval,
} from '../projects/gateApproval.js';
import { classifyGatePrompt } from '../projects/gateNet.js';

const MAX_SETTLED_RECORDS = 500;

class ComputerApprovalError extends Error {
  constructor(
    readonly code: ComputerA4ErrorCode | 'invalid_request' | 'failed',
    message: string,
    readonly blockReason?: RemoteApprovalBlockReason,
  ) {
    super(message);
    this.name = 'ComputerApprovalError';
  }
}

interface ApprovalClassification {
  tier: RemoteApprovalRiskTier;
  blockReason?: RemoteApprovalBlockReason;
  gateKind?: string;
  reason?: string;
}

const HOST_ONLY_APPROVAL_KINDS = new Set([
  'spec',
  'exit_spec_mode',
  'mission_plan',
  'propose_mission',
  'start_mission_run',
  'switch_mode',
  'computer_use',
  'computer-use',
  'connector',
  'simulator',
]);

const PRIVILEGE_ESCALATION_PATTERN =
  /(?:^|\s)(?:sudo|doas|runas|gsudo)\b|\bStart-Process\b[^\n]*-Verb\s+RunAs\b|\bchmod\s+[ugoa]*\+s\b|\bchown\s+root\b|--dangerously-skip-permissions\b|--yolo\b|\bapproval-policy\s*=\s*never\b|\bsandbox(?:-mode)?\s*=\s*(?:danger-full-access|off|none)\b|\bautonomy\b[^\n]*\b(?:bypass|high)\b|\bexpand(?:ing)?\s+(?:sandbox|authorized\s+dir|permissions?)\b/i;

const CREDENTIALS_PATTERN =
  /(?:--(?:token|secret|password|passwd|api[-_]?key|access[-_]?token|auth[-_]?token)\s*=|\b(?:cmdkey|keytar|secret-tool|libsecret|keychain|vault|ProtectedData|CredentialManager|DPAPI)\b|\bsecurity\s+(?:find-(?:generic|internet)-password|add-(?:generic|internet)-password|unlock-keychain|dump-keychain)\b|\bssh-add\b|\baws\s+secretsmanager\b|\bop\s+(?:read|item|signin)\b|\bgpg\s+--export-secret|\b(?:id_rsa|id_ed25519|\.aws[/\\]credentials|\.netrc|\.npmrc|\.pypirc|remote-pairing\.bin|agent-secret)\b)/i;

const SIGN_IN_PATTERN =
  /\b(?:gh\s+auth\s+(?:login|refresh|token)|aws\s+sso\s+login|az\s+login|gcloud\s+auth\s+login|npm\s+login|yarn\s+npm\s+login|docker\s+login|podman\s+login|tailscale\s+(?:login|up)|codex\s+login|claude\s+(?:auth|login)|droid\s+login|vercel\s+login|wrangler\s+login|firebase\s+login|fly(?:ctl)?\s+auth\s+login|oauth|sign[-_ ]?in|authenticate)\b/i;

const WINDOWS_DELETE_PATTERN =
  /\b(?:Remove-Item\b[^\n]*(?:-Recurse|-Force)|(?:del|erase)\s+\/[sfq]|(?:rmdir|rd)\s+\/[sq])\b/i;

const MERGE_TO_MAIN_PATTERN =
  /\bgit\s+(?:merge\b[^\n]*\b(?:main|master)\b|push\b[^\n]*\b(?:main|master)\b)|\bgh\s+pr\s+merge\b|\bmerge\b[^\n]*\b(?:into|to)\s+(?:main|master)\b/i;

const QUESTION_SENSITIVE_PATTERN =
  /(?:\b(?:password|passcode|passphrase|secret|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|private[-_ ]?key|totp|otp|2fa|mfa|credential|keychain|sign[-_ ]?in|log[-_ ]?in|oauth|autonomy|bypass|sandbox)\b|密码|密钥|凭据|钥匙串|验证码|令牌|登录|授权目录|扩大权限)/i;

const ALLOWED_REMOTE_DECISIONS = new Set(['allow_once', 'deny', 'refuse']);

const ALWAYS_ALLOW_DECISIONS = new Set([
  'always_allow',
  'proceed_always',
  'proceed_auto_run',
  'proceed_auto_run_low',
  'proceed_auto_run_medium',
  'proceed_auto_run_high',
  'proceed_new_session',
  'proceed_new_session_low',
  'proceed_new_session_medium',
  'proceed_new_session_high',
  'proceed_edit',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asPermissionKind(kind: string): PermissionKind {
  switch (kind) {
    case 'edit':
    case 'exec':
    case 'create':
    case 'apply_patch':
    case 'mcp':
    case 'spec':
      return kind;
    default:
      return 'other';
  }
}

function collectApprovalStrings(rawRequest: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of ['title', 'detail', 'diff', 'confirmationType']) {
    const val = rawRequest[key];
    if (typeof val === 'string' && val) parts.push(val);
  }
  const raw = rawRequest.raw;
  if (raw !== undefined) {
    try {
      const serialized = JSON.stringify(raw);
      if (serialized) parts.push(serialized.slice(0, 16_000));
    } catch {
      // Ignore non-serializable raw payloads.
    }
  }
  return parts.join('\n');
}

/**
 * Classifies an incoming approval request into:
 * - `host_only`: sign-in/auth, credentials/secrets/keychain, privilege/sandbox/autonomy
 *   escalation, or unreadable requests. Never exposed in detail over remote and ALWAYS
 *   rejected if a remote peer attempts to approve it.
 * - `high_risk`: merge to main, deploy, delete, payment/spend, external send.
 *   Preserves DROIDEX's existing user approval gates: never auto-approved, never
 *   always-allowed, and requires Windows host local user approval.
 * - `ordinary`: ordinary edits/creates/local commands where Mac may `allow_once` or `deny`.
 */
export function classifyRemoteApproval(
  rawRequest: Record<string, unknown>,
  cwd = '',
): ApprovalClassification {
  const rawKind = typeof rawRequest.kind === 'string' ? rawRequest.kind.toLowerCase() : 'other';
  const confirmationType =
    typeof rawRequest.confirmationType === 'string'
      ? rawRequest.confirmationType.toLowerCase()
      : rawKind;
  const kind = asPermissionKind(rawKind);
  const title = typeof rawRequest.title === 'string' ? rawRequest.title : '';
  const detail = typeof rawRequest.detail === 'string' ? rawRequest.detail : '';
  const raw = rawRequest.raw;

  if (HOST_ONLY_APPROVAL_KINDS.has(rawKind) || HOST_ONLY_APPROVAL_KINDS.has(confirmationType)) {
    return {
      tier: 'host_only',
      blockReason: 'privilege_escalation_host_only',
      reason:
        'Mode, sandbox, and desktop-control approvals can only be handled locally on the host.',
    };
  }

  if (requestsSandboxAccess(kind, raw)) {
    return {
      tier: 'host_only',
      blockReason: 'privilege_escalation_host_only',
      reason: 'Expanding sandbox or writable root permissions is only allowed locally on the host.',
    };
  }

  const combinedText = collectApprovalStrings(rawRequest);

  if (PRIVILEGE_ESCALATION_PATTERN.test(combinedText)) {
    return {
      tier: 'host_only',
      blockReason: 'privilege_escalation_host_only',
      reason:
        'Privilege escalation, elevation, or autonomy expansion is only allowed locally on the host.',
    };
  }

  if (CREDENTIALS_PATTERN.test(combinedText)) {
    return {
      tier: 'host_only',
      blockReason: 'credentials_host_only',
      reason:
        'Requests involving credentials, passwords, keychain, or secrets must be handled locally on the host.',
    };
  }

  if (SIGN_IN_PATTERN.test(combinedText)) {
    return {
      tier: 'host_only',
      blockReason: 'sign_in_host_only',
      reason: 'Sign-in and authentication requests must be handled locally on the host.',
    };
  }

  const gateApproval: GateApproval = {
    confirmationType,
    request: {
      kind,
      raw: raw ?? {},
      title,
      detail,
    },
  };

  const prompts = gatePrompts(gateApproval);
  const baseContext = cwd ? worktreeGateContext(cwd) : { worktree: '.' };
  let sawUnreadable = false;
  for (const prompt of prompts) {
    const result = classifyGatePrompt(prompt, {
      ...baseContext,
      member: true,
      subsession: true,
      unattended: true,
      ...(prompt.cwd ? { cwd: prompt.cwd } : {}),
    });
    if (result.kind === 'none') continue;
    if (result.kind === 'sign-in') {
      return {
        tier: 'host_only',
        blockReason: 'sign_in_host_only',
        reason: result.reason,
      };
    }
    if (result.kind === 'unreadable') {
      sawUnreadable = true;
      continue;
    }
    const normalizedGate = result.kind === 'git-risk' ? 'merge-to-main' : result.kind;
    return {
      tier: 'high_risk',
      blockReason: 'high_risk_host_approval_required',
      gateKind: normalizedGate,
      reason: `${result.reason} High-risk approvals must be decided locally on the host computer.`,
    };
  }

  if (WINDOWS_DELETE_PATTERN.test(combinedText)) {
    return {
      tier: 'high_risk',
      blockReason: 'high_risk_host_approval_required',
      gateKind: 'delete',
      reason: 'Destructive delete operations keep the existing host user approval gate.',
    };
  }

  if (MERGE_TO_MAIN_PATTERN.test(combinedText)) {
    return {
      tier: 'high_risk',
      blockReason: 'high_risk_host_approval_required',
      gateKind: 'merge-to-main',
      reason: 'Merging or pushing to main keeps the existing host user approval gate.',
    };
  }

  if (sawUnreadable) {
    return {
      tier: 'host_only',
      blockReason: 'high_risk_host_approval_required',
      reason: 'Unreadable approval requests must be reviewed locally on the host.',
    };
  }

  return { tier: 'ordinary' };
}

function classifyRemoteQuestion(questions: readonly RemoteQuestionItem[]): ApprovalClassification {
  const combined = questions
    .map((q) =>
      [
        q.header ?? '',
        q.question,
        ...q.options.map((o) => `${o.label} ${o.description ?? ''}`),
      ].join(' '),
    )
    .join('\n');

  if (QUESTION_SENSITIVE_PATTERN.test(combined)) {
    const isSignIn = /\b(?:sign[-_ ]?in|log[-_ ]?in|oauth)\b|登录/i.test(combined);
    return {
      tier: 'host_only',
      blockReason: isSignIn ? 'sign_in_host_only' : 'credentials_host_only',
      reason:
        'Questions requesting sign-in, passwords, tokens, credentials, or elevated permissions must be answered locally on the host.',
    };
  }
  return { tier: 'ordinary' };
}

function parseQuestionItems(rawQuestions: unknown): RemoteQuestionItem[] {
  if (!Array.isArray(rawQuestions)) return [];
  const items: RemoteQuestionItem[] = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const entry: unknown = rawQuestions[i];
    if (!isRecord(entry) || typeof entry.question !== 'string') continue;
    const options = Array.isArray(entry.options)
      ? entry.options
          .filter(
            (opt): opt is Record<string, unknown> => isRecord(opt) && typeof opt.label === 'string',
          )
          .map((opt) => ({
            label: opt.label as string,
            ...(typeof opt.description === 'string' ? { description: opt.description } : {}),
          }))
      : [];
    items.push({
      index: typeof entry.index === 'number' && Number.isSafeInteger(entry.index) ? entry.index : i,
      question: entry.question,
      ...(typeof entry.header === 'string' ? { header: entry.header } : {}),
      ...(typeof entry.multiSelect === 'boolean' ? { multiSelect: entry.multiSelect } : {}),
      options,
    });
  }
  return items;
}

interface PendingApprovalRecord {
  appSessionId: string;
  requestId: string;
  hostGeneration: string;
  kind: string;
  title: string;
  detail: string;
  diff?: string;
  classification: ApprovalClassification;
  openedAt: number;
  expiresAt: number;
  state: 'pending' | 'settling';
  settlingPromise?: Promise<RemoteInteractionSettlement>;
}

interface PendingQuestionRecord {
  appSessionId: string;
  requestId: string;
  hostGeneration: string;
  questions: RemoteQuestionItem[];
  whileWorking?: boolean;
  classification: ApprovalClassification;
  openedAt: number;
  expiresAt: number;
  state: 'pending' | 'settling';
  settlingPromise?: Promise<RemoteInteractionSettlement>;
}

interface ComputerApprovalBackend {
  respondToApproval?(
    appSessionId: string,
    requestId: string,
    outcome: string,
    signal?: AbortSignal,
    deviceId?: string,
    connectionId?: string,
  ): Promise<'applied' | 'unavailable' | 'rejected'>;
  respondToQuestion?(
    appSessionId: string,
    requestId: string,
    cancelled: boolean,
    answers: RemoteQuestionAnswer[],
    signal?: AbortSignal,
    deviceId?: string,
    connectionId?: string,
  ): Promise<'applied' | 'unavailable' | 'rejected'>;
}

interface ComputerApprovalHostOptions {
  backend: ComputerApprovalBackend;
  hostName?: () => string;
  now?: () => number;
  interactionTtlMs?: number;
  onSettledEvent?: (
    appSessionId: string,
    event:
      | RemoteApprovalSettledEvent
      | RemoteQuestionSettledEvent
      | { type: 'host.approval'; pendingCount: number },
  ) => void;
}

interface ComputerApprovalHost {
  readonly hostGeneration: string;
  isAwaitingHostApproval(appSessionId: string): boolean;
  pendingOrdinaryApprovals(appSessionId: string): RemoteApprovalEvent[];
  pendingOrdinaryQuestions(appSessionId: string): RemoteQuestionEvent[];
  observeBackendEvent(
    appSessionId: string,
    rawEvent: unknown,
    sessionCwd?: string,
  ): {
    events: unknown[];
    notifySessions?: boolean;
    handled: boolean;
  };
  respondApprovalRemote(
    actor: { deviceId: string; deviceName: string; connectionId?: string },
    params: {
      appSessionId: string;
      interactionRequestId: string;
      hostGeneration: string;
      decision: string;
      persistRule?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<RemoteInteractionRespondResult>;
  respondApprovalLocal(
    params: {
      appSessionId: string;
      interactionRequestId: string;
      decision: string;
      actorName?: string;
    },
    signal?: AbortSignal,
  ): Promise<RemoteInteractionRespondResult>;
  respondQuestionRemote(
    actor: { deviceId: string; deviceName: string; connectionId?: string },
    params: {
      appSessionId: string;
      interactionRequestId: string;
      hostGeneration: string;
      cancelled: boolean;
      answers: RemoteQuestionAnswer[];
    },
    signal?: AbortSignal,
  ): Promise<RemoteInteractionRespondResult>;
  respondQuestionLocal(
    params: {
      appSessionId: string;
      interactionRequestId: string;
      cancelled: boolean;
      answers: RemoteQuestionAnswer[];
      actorName?: string;
    },
    signal?: AbortSignal,
  ): Promise<RemoteInteractionRespondResult>;
  rejectForbiddenRemoteAction(commandType: string): never;
  markInteractionReplaced(appSessionId: string, requestId: string): void;
  clearSession(appSessionId: string, reason?: 'replaced' | 'cancelled'): void;
  clearAll(): void;
}

function mapRemoteDecisionToSidecarOutcome(decision: string): 'proceed_once' | 'refuse' {
  return decision === 'allow_once' ? 'proceed_once' : 'refuse';
}

function mapLocalDecisionToSidecarOutcome(decision: string): string {
  switch (decision) {
    case 'allow_once':
      return 'proceed_once';
    case 'always_allow':
      return 'proceed_always';
    case 'deny':
      return 'refuse';
    default:
      return decision;
  }
}

function interactionKey(appSessionId: string, requestId: string): string {
  return `${appSessionId}\0${requestId}`;
}

interface SettledEntry {
  settlement: RemoteInteractionSettlement;
  riskTier: RemoteApprovalRiskTier;
  blockReason?: RemoteApprovalBlockReason;
}

function rememberBounded(map: Map<string, SettledEntry>, key: string, value: SettledEntry): void {
  if (map.size >= MAX_SETTLED_RECORDS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Coordinates remote approvals and questions with:
 * - strict host-only policy enforcement (permanent allow, sign-in, credentials, privilege escalation)
 * - preservation of existing high-risk user approval gates (merge to main, deploy, delete, spend, external send)
 * - atomic synchronous first-come-first-served race settlement between Windows local and paired Mac(s)
 * - hostGeneration + requestId + expiry/replacement/forgery protection
 */
export function createComputerApprovalHost(
  options: ComputerApprovalHostOptions,
): ComputerApprovalHost {
  const clock = options.now ?? Date.now;
  const ttlMs = options.interactionTtlMs ?? DEFAULT_REMOTE_INTERACTION_TTL_MS;
  const hostGeneration = crypto.randomUUID();

  const pendingApprovals = new Map<string, PendingApprovalRecord>();
  const settledApprovals = new Map<string, SettledEntry>();
  const pendingQuestions = new Map<string, PendingQuestionRecord>();
  const settledQuestions = new Map<string, SettledEntry>();
  const pendingHostOnlyIds = new Map<string, Set<string>>();
  const reportedHostApprovalCounts = new Map<string, number>();

  function hostActorName(override?: string): string {
    const candidate = override?.trim();
    if (candidate) return candidate;
    const configured = options.hostName?.().trim();
    return configured && configured.length > 0 ? configured : 'Windows host';
  }

  function hostApprovalCount(appSessionId: string): number {
    const hostOnlySet = pendingHostOnlyIds.get(appSessionId)?.size ?? 0;
    const reported = reportedHostApprovalCounts.get(appSessionId) ?? 0;
    return Math.max(hostOnlySet, reported);
  }

  function addHostOnlyId(appSessionId: string, requestId: string): number {
    let set = pendingHostOnlyIds.get(appSessionId);
    if (!set) {
      set = new Set<string>();
      pendingHostOnlyIds.set(appSessionId, set);
    }
    set.add(requestId);
    return hostApprovalCount(appSessionId);
  }

  function removeHostOnlyId(
    appSessionId: string,
    requestId: string,
  ): { removed: boolean; pendingCount: number } {
    const set = pendingHostOnlyIds.get(appSessionId);
    if (!set?.delete(requestId)) {
      return { removed: false, pendingCount: hostApprovalCount(appSessionId) };
    }
    if (set.size === 0) pendingHostOnlyIds.delete(appSessionId);
    return { removed: true, pendingCount: hostApprovalCount(appSessionId) };
  }

  function toRemoteApprovalEvent(record: PendingApprovalRecord): RemoteApprovalEvent {
    return {
      type: 'remote.approval.requested',
      appSessionId: record.appSessionId,
      requestId: record.requestId,
      hostGeneration: record.hostGeneration,
      kind: record.kind,
      title: record.title,
      detail: record.detail,
      ...(record.diff ? { diff: record.diff } : {}),
      riskTier: 'ordinary',
      allowedDecisions: ['allow_once', 'deny'],
      canAlwaysAllow: false,
      expiresAt: record.expiresAt,
    };
  }

  function toRemoteQuestionEvent(record: PendingQuestionRecord): RemoteQuestionEvent {
    return {
      type: 'remote.question.requested',
      appSessionId: record.appSessionId,
      requestId: record.requestId,
      hostGeneration: record.hostGeneration,
      questions: record.questions,
      ...(record.whileWorking ? { whileWorking: true } : {}),
      expiresAt: record.expiresAt,
    };
  }

  function isAwaitingHostApproval(appSessionId: string): boolean {
    return hostApprovalCount(appSessionId) > 0;
  }

  function pendingOrdinaryApprovals(appSessionId: string): RemoteApprovalEvent[] {
    const now = clock();
    const list: RemoteApprovalEvent[] = [];
    for (const record of pendingApprovals.values()) {
      if (
        record.appSessionId === appSessionId &&
        record.classification.tier === 'ordinary' &&
        record.state === 'pending' &&
        record.expiresAt > now
      ) {
        list.push(toRemoteApprovalEvent(record));
      }
    }
    return list;
  }

  function pendingOrdinaryQuestions(appSessionId: string): RemoteQuestionEvent[] {
    const now = clock();
    const list: RemoteQuestionEvent[] = [];
    for (const record of pendingQuestions.values()) {
      if (
        record.appSessionId === appSessionId &&
        record.classification.tier === 'ordinary' &&
        record.state === 'pending' &&
        record.expiresAt > now
      ) {
        list.push(toRemoteQuestionEvent(record));
      }
    }
    return list;
  }

  function extractRequestId(
    raw: Record<string, unknown>,
    nestedKey: 'request' | 'run' | 'connection' | 'signIn' | 'question',
  ): string {
    const nested = raw[nestedKey];
    if (isRecord(nested) && typeof nested.requestId === 'string' && nested.requestId) {
      return nested.requestId;
    }
    if (typeof raw.requestId === 'string' && raw.requestId) return raw.requestId;
    return crypto.randomUUID();
  }

  function markReplacedInternal(
    appSessionId: string,
    requestId: string,
    status: 'replaced' | 'cancelled' = 'replaced',
  ): {
    wasOrdinaryApproval: boolean;
    wasOrdinaryQuestion: boolean;
    hostApprovalChanged: boolean;
    pendingCount: number;
  } {
    const key = interactionKey(appSessionId, requestId);
    const now = clock();
    let wasOrdinaryApproval = false;
    let wasOrdinaryQuestion = false;

    const approval = pendingApprovals.get(key);
    if (approval && approval.state === 'pending') {
      pendingApprovals.delete(key);
      wasOrdinaryApproval = approval.classification.tier === 'ordinary';
      const settlement: RemoteInteractionSettlement = {
        requestId,
        appSessionId,
        hostGeneration: approval.hostGeneration,
        status,
        settledBy: 'system',
        decision: status,
        settledAt: now,
      };
      rememberBounded(settledApprovals, key, {
        settlement,
        riskTier: approval.classification.tier,
        blockReason: approval.classification.blockReason,
      });
    }

    const question = pendingQuestions.get(key);
    if (question && question.state === 'pending') {
      pendingQuestions.delete(key);
      wasOrdinaryQuestion = question.classification.tier === 'ordinary';
      const settlement: RemoteInteractionSettlement = {
        requestId,
        appSessionId,
        hostGeneration: question.hostGeneration,
        status,
        settledBy: 'system',
        decision: status,
        settledAt: now,
      };
      rememberBounded(settledQuestions, key, {
        settlement,
        riskTier: question.classification.tier,
        blockReason: question.classification.blockReason,
      });
    }

    const hostRemoval = removeHostOnlyId(appSessionId, requestId);
    return {
      wasOrdinaryApproval,
      wasOrdinaryQuestion,
      hostApprovalChanged: hostRemoval.removed,
      pendingCount: hostRemoval.pendingCount,
    };
  }

  function observeBackendEvent(
    appSessionId: string,
    rawEvent: unknown,
    sessionCwd = '',
  ): { events: unknown[]; notifySessions?: boolean; handled: boolean } {
    if (!isRecord(rawEvent) || typeof rawEvent.type !== 'string') {
      return { events: [rawEvent], handled: false };
    }
    const type = rawEvent.type;
    const now = clock();

    if (
      type === 'secret.requested' ||
      type === 'secret.run_requested' ||
      type === 'secret.connection_requested' ||
      type === 'secret.sign_in_requested'
    ) {
      const nestedKey =
        type === 'secret.run_requested'
          ? 'run'
          : type === 'secret.connection_requested'
            ? 'connection'
            : type === 'secret.sign_in_requested'
              ? 'signIn'
              : 'request';
      const requestId = extractRequestId(rawEvent, nestedKey);
      const key = interactionKey(appSessionId, requestId);
      const blockReason: RemoteApprovalBlockReason =
        type === 'secret.sign_in_requested' ? 'sign_in_host_only' : 'credentials_host_only';
      pendingApprovals.set(key, {
        appSessionId,
        requestId,
        hostGeneration,
        kind: type,
        title: type === 'secret.sign_in_requested' ? 'Sign-in required' : 'Credentials required',
        detail: '',
        classification: {
          tier: 'host_only',
          blockReason,
          reason:
            type === 'secret.sign_in_requested'
              ? 'Sign-in requests can only be handled locally on the host.'
              : 'Secret and credential requests can only be handled locally on the host.',
        },
        openedAt: now,
        expiresAt: now + ttlMs,
        state: 'pending',
      });
      const pendingCount = addHostOnlyId(appSessionId, requestId);
      return {
        events: [{ type: 'host.approval', pendingCount }],
        notifySessions: true,
        handled: true,
      };
    }

    if (type === 'approval.requested') {
      const req = isRecord(rawEvent.request) ? rawEvent.request : rawEvent;
      const requestId = extractRequestId(rawEvent, 'request');
      const key = interactionKey(appSessionId, requestId);
      const classification = classifyRemoteApproval(req, sessionCwd);
      const record: PendingApprovalRecord = {
        appSessionId,
        requestId,
        hostGeneration,
        kind: typeof req.kind === 'string' ? req.kind : 'other',
        title: typeof req.title === 'string' ? req.title : 'Approval requested',
        detail: typeof req.detail === 'string' ? req.detail : '',
        ...(typeof req.diff === 'string' && req.diff ? { diff: req.diff } : {}),
        classification,
        openedAt: now,
        expiresAt: now + ttlMs,
        state: 'pending',
      };
      pendingApprovals.set(key, record);

      if (classification.tier === 'ordinary') {
        return {
          events: [toRemoteApprovalEvent(record)],
          notifySessions: false,
          handled: true,
        };
      }
      const pendingCount = addHostOnlyId(appSessionId, requestId);
      return {
        events: [{ type: 'host.approval', pendingCount }],
        notifySessions: true,
        handled: true,
      };
    }

    if (type === 'question.requested') {
      const qPayload = isRecord(rawEvent.question) ? rawEvent.question : rawEvent;
      const requestId = extractRequestId(rawEvent, 'question');
      const questions = parseQuestionItems(qPayload.questions);
      const classification = classifyRemoteQuestion(questions);
      const key = interactionKey(appSessionId, requestId);
      const record: PendingQuestionRecord = {
        appSessionId,
        requestId,
        hostGeneration,
        questions,
        ...(qPayload.whileWorking === true ? { whileWorking: true } : {}),
        classification,
        openedAt: now,
        expiresAt: now + ttlMs,
        state: 'pending',
      };
      pendingQuestions.set(key, record);

      if (classification.tier === 'ordinary') {
        return {
          events: [toRemoteQuestionEvent(record)],
          notifySessions: false,
          handled: true,
        };
      }
      const pendingCount = addHostOnlyId(appSessionId, requestId);
      return {
        events: [{ type: 'host.approval', pendingCount }],
        notifySessions: true,
        handled: true,
      };
    }

    if (type === 'interaction.cancelled' || type === 'question.answered') {
      const requestId = typeof rawEvent.requestId === 'string' ? rawEvent.requestId : null;
      if (!requestId) return { events: [], handled: true };
      const key = interactionKey(appSessionId, requestId);
      const answeredByUser = rawEvent.answeredByUser === true || type === 'question.answered';
      const emitted: unknown[] = [];
      let notifySessions = false;

      const approval = pendingApprovals.get(key);
      if (approval && approval.state === 'pending') {
        pendingApprovals.delete(key);
        const settlement: RemoteInteractionSettlement = {
          requestId,
          appSessionId,
          hostGeneration: approval.hostGeneration,
          status: answeredByUser ? 'settled' : 'replaced',
          settledBy: answeredByUser ? 'host' : 'system',
          ...(answeredByUser ? { actorId: 'host', actorName: hostActorName() } : {}),
          decision: answeredByUser ? 'host_decided' : 'cancelled',
          settledAt: now,
        };
        rememberBounded(settledApprovals, key, {
          settlement,
          riskTier: approval.classification.tier,
          blockReason: approval.classification.blockReason,
        });
        if (approval.classification.tier === 'ordinary') {
          emitted.push({ type: 'remote.approval.settled', settlement });
        }
      }

      const question = pendingQuestions.get(key);
      if (question && question.state === 'pending') {
        pendingQuestions.delete(key);
        const settlement: RemoteInteractionSettlement = {
          requestId,
          appSessionId,
          hostGeneration: question.hostGeneration,
          status: answeredByUser ? 'settled' : 'replaced',
          settledBy: answeredByUser ? 'host' : 'system',
          ...(answeredByUser ? { actorId: 'host', actorName: hostActorName() } : {}),
          decision: answeredByUser ? 'answered' : 'cancelled',
          settledAt: now,
        };
        rememberBounded(settledQuestions, key, {
          settlement,
          riskTier: question.classification.tier,
          blockReason: question.classification.blockReason,
        });
        if (question.classification.tier === 'ordinary') {
          emitted.push({ type: 'remote.question.settled', settlement });
        }
      }

      const hostRemoval = removeHostOnlyId(appSessionId, requestId);
      if (hostRemoval.removed) {
        emitted.push({ type: 'host.approval', pendingCount: hostRemoval.pendingCount });
        notifySessions = true;
      }

      return { events: emitted, notifySessions, handled: true };
    }

    if (type === 'host.approval') {
      const rawCount = typeof rawEvent.pendingCount === 'number' ? rawEvent.pendingCount : 0;
      const pendingCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;
      if (pendingCount === 0) {
        pendingHostOnlyIds.delete(appSessionId);
        reportedHostApprovalCounts.delete(appSessionId);
      } else {
        reportedHostApprovalCounts.set(appSessionId, pendingCount);
      }
      return {
        events: [{ type: 'host.approval', pendingCount }],
        notifySessions: true,
        handled: true,
      };
    }

    if (type === 'session.closed') {
      const hadHostApproval = isAwaitingHostApproval(appSessionId);
      clearSession(appSessionId, 'replaced');
      if (hadHostApproval) {
        return {
          events: [{ type: 'host.approval', pendingCount: 0 }],
          notifySessions: true,
          handled: true,
        };
      }
      return { events: [], handled: true };
    }

    return { events: [rawEvent], handled: false };
  }

  function validateRemoteDecisionOrThrow(decision: string, persistRule?: boolean): void {
    if (persistRule === true || ALWAYS_ALLOW_DECISIONS.has(decision)) {
      throw new ComputerApprovalError(
        'host_only_action',
        'Permanent allow rules ("always allow") can only be granted locally on the host computer.',
        'always_allow_forbidden',
      );
    }
    if (!ALLOWED_REMOTE_DECISIONS.has(decision)) {
      throw new ComputerApprovalError(
        'invalid_request',
        `Unsupported remote approval decision: ${decision}`,
      );
    }
  }

  function checkSettledTombstone(
    map: Map<string, SettledEntry>,
    key: string,
    callerKind: 'remote' | 'host',
    requestedGeneration?: string,
  ): RemoteInteractionRespondResult | null {
    const entry = map.get(key);
    if (!entry) return null;
    if (callerKind === 'remote' && entry.riskTier !== 'ordinary') {
      throw new ComputerApprovalError(
        'host_only_action',
        'This interaction can only be handled locally on the host computer.',
        entry.blockReason,
      );
    }
    const { settlement: settled } = entry;
    if (requestedGeneration !== undefined && settled.hostGeneration !== requestedGeneration) {
      throw new ComputerApprovalError(
        'interaction_replaced',
        'This request belongs to a stale host generation.',
      );
    }
    if (settled.status === 'expired') {
      throw new ComputerApprovalError('interaction_expired', 'This request has expired.');
    }
    if (settled.status === 'replaced' || settled.status === 'cancelled') {
      throw new ComputerApprovalError(
        'interaction_replaced',
        'This request was cancelled or replaced.',
      );
    }
    return {
      appSessionId: settled.appSessionId,
      interactionRequestId: settled.requestId,
      applied: false,
      alreadySettled: true,
      settlement: settled,
    };
  }

  async function settleApproval(
    caller:
      | {
          kind: 'remote';
          deviceId: string;
          deviceName: string;
          connectionId?: string;
          hostGeneration: string;
          persistRule?: boolean;
        }
      | { kind: 'host'; actorName: string },
    appSessionId: string,
    interactionRequestId: string,
    decision: string,
    signal?: AbortSignal,
  ): Promise<RemoteInteractionRespondResult> {
    if (caller.kind === 'remote') {
      validateRemoteDecisionOrThrow(decision, caller.persistRule);
      if (caller.hostGeneration !== hostGeneration) {
        throw new ComputerApprovalError(
          'interaction_replaced',
          'Approval request host generation is stale or forged.',
        );
      }
    }

    const key = interactionKey(appSessionId, interactionRequestId);
    const record = pendingApprovals.get(key);

    if (!record) {
      const prior = checkSettledTombstone(
        settledApprovals,
        key,
        caller.kind,
        caller.kind === 'remote' ? caller.hostGeneration : undefined,
      );
      if (prior) return prior;
      throw new ComputerApprovalError(
        'interaction_not_found',
        'Approval request was not found or is forged.',
      );
    }

    if (caller.kind === 'remote') {
      if (record.hostGeneration !== caller.hostGeneration) {
        throw new ComputerApprovalError(
          'interaction_replaced',
          'Approval request host generation does not match.',
        );
      }
      if (record.classification.tier === 'host_only') {
        throw new ComputerApprovalError(
          'host_only_action',
          record.classification.reason ??
            'This approval can only be handled locally on the host computer.',
          record.classification.blockReason,
        );
      }
      if (record.classification.tier === 'high_risk') {
        throw new ComputerApprovalError(
          'host_only_action',
          record.classification.reason ??
            'High-risk operations keep the existing host user approval gate and cannot be approved remotely.',
          'high_risk_host_approval_required',
        );
      }
    }

    const now = clock();
    if (record.state === 'pending' && record.expiresAt <= now) {
      pendingApprovals.delete(key);
      removeHostOnlyId(appSessionId, interactionRequestId);
      const expired: RemoteInteractionSettlement = {
        requestId: interactionRequestId,
        appSessionId,
        hostGeneration: record.hostGeneration,
        status: 'expired',
        settledBy: 'system',
        decision: 'expired',
        settledAt: now,
      };
      rememberBounded(settledApprovals, key, {
        settlement: expired,
        riskTier: record.classification.tier,
        blockReason: record.classification.blockReason,
      });
      throw new ComputerApprovalError('interaction_expired', 'Approval request has expired.');
    }

    // Atomic first-come-first-served: if another caller already claimed settlement,
    // await its settlement and return who settled it without invoking the backend again.
    if (record.state === 'settling' && record.settlingPromise) {
      const settlement = await record.settlingPromise;
      return {
        appSessionId,
        interactionRequestId,
        applied: false,
        alreadySettled: true,
        settlement,
      };
    }

    // Synchronously claim the pending approval BEFORE any await!
    record.state = 'settling';
    const sidecarOutcome =
      caller.kind === 'remote'
        ? mapRemoteDecisionToSidecarOutcome(decision)
        : mapLocalDecisionToSidecarOutcome(decision);

    const settlingPromise = (async (): Promise<RemoteInteractionSettlement> => {
      if (!options.backend.respondToApproval) throw new Error('Approval backend unavailable.');
      {
        const result = await options.backend
          .respondToApproval(
            appSessionId,
            interactionRequestId,
            sidecarOutcome,
            signal,
            caller.kind === 'remote' ? caller.deviceId : undefined,
            caller.kind === 'remote' ? caller.connectionId : undefined,
          )
          .catch((error: unknown) => {
            if (
              error &&
              typeof error === 'object' &&
              'code' in error &&
              error.code === 'decision_authorization_required'
            )
              throw new ComputerApprovalError(
                'decision_authorization_required',
                'On Windows, open Remote settings and enable Approve requests for this device and workspace.',
              );
            throw new ComputerApprovalError(
              'interaction_unconfirmed',
              'The host could not confirm the decision.',
            );
          });
        if (result === 'unavailable')
          throw new ComputerApprovalError(
            'interaction_replaced',
            'This request is no longer available.',
          );
        if (result === 'rejected')
          throw new ComputerApprovalError(
            'interaction_rejected',
            'The host rejected the decision.',
          );
      }
      const settlement: RemoteInteractionSettlement = {
        requestId: interactionRequestId,
        appSessionId,
        hostGeneration: record.hostGeneration,
        status: 'settled',
        settledBy: caller.kind === 'remote' ? 'remote' : 'host',
        actorId: caller.kind === 'remote' ? caller.deviceId : 'windows-host',
        actorName: caller.kind === 'remote' ? caller.deviceName : caller.actorName,
        decision: caller.kind === 'remote' ? (decision === 'refuse' ? 'deny' : decision) : decision,
        settledAt: clock(),
      };
      pendingApprovals.delete(key);
      rememberBounded(settledApprovals, key, {
        settlement,
        riskTier: record.classification.tier,
        blockReason: record.classification.blockReason,
      });
      const hostRemoval = removeHostOnlyId(appSessionId, interactionRequestId);
      if (record.classification.tier === 'ordinary') {
        options.onSettledEvent?.(appSessionId, {
          type: 'remote.approval.settled',
          settlement,
        });
      } else if (hostRemoval.removed) {
        options.onSettledEvent?.(appSessionId, {
          type: 'host.approval',
          pendingCount: hostRemoval.pendingCount,
        });
      }
      return settlement;
    })();

    record.settlingPromise = settlingPromise;
    try {
      const settlement = await settlingPromise;
      return {
        appSessionId,
        interactionRequestId,
        applied: true,
        alreadySettled: false,
        settlement,
      };
    } catch (error) {
      if (pendingApprovals.get(key) === record) {
        record.state = 'pending';
        record.settlingPromise = undefined;
      }
      throw error;
    }
  }

  async function settleQuestion(
    caller:
      | {
          kind: 'remote';
          deviceId: string;
          deviceName: string;
          hostGeneration: string;
          connectionId?: string;
        }
      | { kind: 'host'; actorName: string },
    appSessionId: string,
    interactionRequestId: string,
    cancelled: boolean,
    answers: RemoteQuestionAnswer[],
    signal?: AbortSignal,
  ): Promise<RemoteInteractionRespondResult> {
    if (caller.kind === 'remote' && caller.hostGeneration !== hostGeneration) {
      throw new ComputerApprovalError(
        'interaction_replaced',
        'Question request host generation is stale or forged.',
      );
    }

    const key = interactionKey(appSessionId, interactionRequestId);
    const record = pendingQuestions.get(key);

    if (!record) {
      const prior = checkSettledTombstone(
        settledQuestions,
        key,
        caller.kind,
        caller.kind === 'remote' ? caller.hostGeneration : undefined,
      );
      if (prior) return prior;
      throw new ComputerApprovalError(
        'interaction_not_found',
        'Question request was not found or is forged.',
      );
    }

    if (caller.kind === 'remote') {
      if (record.hostGeneration !== caller.hostGeneration) {
        throw new ComputerApprovalError(
          'interaction_replaced',
          'Question request host generation does not match.',
        );
      }
      if (record.classification.tier === 'host_only') {
        throw new ComputerApprovalError(
          'host_only_action',
          record.classification.reason ??
            'This question can only be answered locally on the host computer.',
          record.classification.blockReason,
        );
      }
    }

    const now = clock();
    if (record.state === 'pending' && record.expiresAt <= now) {
      pendingQuestions.delete(key);
      removeHostOnlyId(appSessionId, interactionRequestId);
      const expired: RemoteInteractionSettlement = {
        requestId: interactionRequestId,
        appSessionId,
        hostGeneration: record.hostGeneration,
        status: 'expired',
        settledBy: 'system',
        decision: 'expired',
        settledAt: now,
      };
      rememberBounded(settledQuestions, key, {
        settlement: expired,
        riskTier: record.classification.tier,
        blockReason: record.classification.blockReason,
      });
      throw new ComputerApprovalError('interaction_expired', 'Question request has expired.');
    }

    if (record.state === 'settling' && record.settlingPromise) {
      const settlement = await record.settlingPromise;
      return {
        appSessionId,
        interactionRequestId,
        applied: false,
        alreadySettled: true,
        settlement,
      };
    }

    record.state = 'settling';
    const settlingPromise = (async (): Promise<RemoteInteractionSettlement> => {
      if (!options.backend.respondToQuestion) throw new Error('Question backend unavailable.');
      {
        const result = await options.backend
          .respondToQuestion(
            appSessionId,
            interactionRequestId,
            cancelled,
            answers,
            signal,
            caller.kind === 'remote' ? caller.deviceId : undefined,
            caller.kind === 'remote' ? caller.connectionId : undefined,
          )
          .catch((error: unknown) => {
            if (
              error &&
              typeof error === 'object' &&
              'code' in error &&
              error.code === 'decision_authorization_required'
            )
              throw new ComputerApprovalError(
                'decision_authorization_required',
                'On Windows, open Remote settings and enable Approve requests for this device and workspace.',
              );
            throw new ComputerApprovalError(
              'interaction_unconfirmed',
              'The host could not confirm the answer.',
            );
          });
        if (result === 'unavailable')
          throw new ComputerApprovalError(
            'interaction_replaced',
            'This question is no longer available.',
          );
        if (result === 'rejected')
          throw new ComputerApprovalError('interaction_rejected', 'The host rejected the answer.');
      }
      const settlement: RemoteInteractionSettlement = {
        requestId: interactionRequestId,
        appSessionId,
        hostGeneration: record.hostGeneration,
        status: 'settled',
        settledBy: caller.kind === 'remote' ? 'remote' : 'host',
        actorId: caller.kind === 'remote' ? caller.deviceId : 'windows-host',
        actorName: caller.kind === 'remote' ? caller.deviceName : caller.actorName,
        decision: cancelled ? 'cancelled' : 'answered',
        settledAt: clock(),
      };
      pendingQuestions.delete(key);
      rememberBounded(settledQuestions, key, {
        settlement,
        riskTier: record.classification.tier,
        blockReason: record.classification.blockReason,
      });
      const hostRemoval = removeHostOnlyId(appSessionId, interactionRequestId);
      if (record.classification.tier === 'ordinary') {
        options.onSettledEvent?.(appSessionId, {
          type: 'remote.question.settled',
          settlement,
        });
      } else if (hostRemoval.removed) {
        options.onSettledEvent?.(appSessionId, {
          type: 'host.approval',
          pendingCount: hostRemoval.pendingCount,
        });
      }
      return settlement;
    })();

    record.settlingPromise = settlingPromise;
    try {
      const settlement = await settlingPromise;
      return {
        appSessionId,
        interactionRequestId,
        applied: true,
        alreadySettled: false,
        settlement,
      };
    } catch (error) {
      if (pendingQuestions.get(key) === record) {
        record.state = 'pending';
        record.settlingPromise = undefined;
      }
      throw error;
    }
  }

  function rejectForbiddenRemoteAction(commandType: string): never {
    switch (commandType) {
      case 'authorized_dirs.add':
      case 'authorized_dirs.remove':
        throw new ComputerApprovalError(
          'host_only_action',
          'Authorized development directories can only be managed locally on the host computer.',
          'privilege_escalation_host_only',
        );
      case 'session.escalate_permissions':
        throw new ComputerApprovalError(
          'host_only_action',
          'Elevating autonomy, enabling bypass, or widening sandbox permissions is only allowed locally on the host computer.',
          'privilege_escalation_host_only',
        );
      case 'secret.respond':
        throw new ComputerApprovalError(
          'host_only_action',
          'Credentials, passwords, keychain, and secret prompts can only be handled locally on the host computer.',
          'credentials_host_only',
        );
      case 'auth.sign_in':
        throw new ComputerApprovalError(
          'host_only_action',
          'Sign-in and authentication can only be handled locally on the host computer.',
          'sign_in_host_only',
        );
      default:
        throw new ComputerApprovalError(
          'host_only_action',
          'This action can only be performed locally on the host computer.',
        );
    }
  }

  function markInteractionReplaced(appSessionId: string, requestId: string): void {
    markReplacedInternal(appSessionId, requestId, 'replaced');
  }

  function clearSession(appSessionId: string, reason: 'replaced' | 'cancelled' = 'replaced'): void {
    for (const [key, record] of [...pendingApprovals]) {
      if (record.appSessionId === appSessionId) {
        pendingApprovals.delete(key);
        rememberBounded(settledApprovals, key, {
          settlement: {
            requestId: record.requestId,
            appSessionId,
            hostGeneration: record.hostGeneration,
            status: reason,
            settledBy: 'system',
            decision: reason,
            settledAt: clock(),
          },
          riskTier: record.classification.tier,
          blockReason: record.classification.blockReason,
        });
      }
    }
    for (const [key, record] of [...pendingQuestions]) {
      if (record.appSessionId === appSessionId) {
        pendingQuestions.delete(key);
        rememberBounded(settledQuestions, key, {
          settlement: {
            requestId: record.requestId,
            appSessionId,
            hostGeneration: record.hostGeneration,
            status: reason,
            settledBy: 'system',
            decision: reason,
            settledAt: clock(),
          },
          riskTier: record.classification.tier,
          blockReason: record.classification.blockReason,
        });
      }
    }
    pendingHostOnlyIds.delete(appSessionId);
    reportedHostApprovalCounts.delete(appSessionId);
  }

  function clearAll(): void {
    const sessions = new Set<string>();
    for (const record of pendingApprovals.values()) sessions.add(record.appSessionId);
    for (const record of pendingQuestions.values()) sessions.add(record.appSessionId);
    for (const id of sessions) clearSession(id, 'cancelled');
    pendingHostOnlyIds.clear();
    reportedHostApprovalCounts.clear();
  }

  return {
    hostGeneration,
    isAwaitingHostApproval,
    pendingOrdinaryApprovals,
    pendingOrdinaryQuestions,
    observeBackendEvent,
    respondApprovalRemote(actor, params, signal) {
      return settleApproval(
        {
          kind: 'remote',
          deviceId: actor.deviceId,
          deviceName: actor.deviceName,
          connectionId: actor.connectionId,
          hostGeneration: params.hostGeneration,
          persistRule: params.persistRule,
        },
        params.appSessionId,
        params.interactionRequestId,
        params.decision,
        signal,
      );
    },
    respondApprovalLocal(params, signal) {
      return settleApproval(
        {
          kind: 'host',
          actorName: hostActorName(params.actorName),
        },
        params.appSessionId,
        params.interactionRequestId,
        params.decision,
        signal,
      );
    },
    respondQuestionRemote(actor, params, signal) {
      return settleQuestion(
        {
          kind: 'remote',
          deviceId: actor.deviceId,
          deviceName: actor.deviceName,
          connectionId: actor.connectionId,
          hostGeneration: params.hostGeneration,
        },
        params.appSessionId,
        params.interactionRequestId,
        params.cancelled,
        params.answers,
        signal,
      );
    },
    respondQuestionLocal(params, signal) {
      return settleQuestion(
        {
          kind: 'host',
          actorName: hostActorName(params.actorName),
        },
        params.appSessionId,
        params.interactionRequestId,
        params.cancelled,
        params.answers,
        signal,
      );
    },
    rejectForbiddenRemoteAction,
    markInteractionReplaced,
    clearSession,
    clearAll,
  };
}
