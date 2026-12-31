import { randomUUID } from 'node:crypto';

import { PROJECT_STORAGE_FORMAT_VERSION } from './projectIsolation.js';
import type {
  ProjectDowngradeProtection,
  ProjectRecord,
  ProjectRestriction,
  RestrictionActionOutcome,
  RestrictionKind,
  RestrictionScope,
  TrackedActionOutcome,
  TrustedUserSource,
  UserDecision,
} from './types.js';

export const TRUSTED_USER_SOURCES: readonly TrustedUserSource[] = [
  'project.create',
  'project.message',
  'project.answer',
  'session.send',
  'structured',
];

export const RESTRICTION_KINDS: readonly RestrictionKind[] = [
  'local-only',
  'no-cloud',
  'no-outbound',
  'no-network',
  'no-delete',
  'no-merge',
  'no-publish',
  'ambiguous-restriction',
];

export function isTrustedUserSource(source: string): source is TrustedUserSource {
  return (TRUSTED_USER_SOURCES as readonly string[]).includes(source);
}

export class RestrictionViolationError extends Error {
  readonly code = 'PROJECT_RESTRICTION_BLOCKED';
  readonly outcome: RestrictionActionOutcome = 'blocked';

  constructor(
    readonly projectId: string,
    readonly ruleRevision: number,
    readonly restrictionIds: readonly string[],
    readonly action: string,
    message: string,
    readonly unsavedHold = false,
  ) {
    super(message);
    this.name = 'RestrictionViolationError';
  }
}

export class RestrictionPersistenceError extends Error {
  readonly code = 'PROJECT_RESTRICTION_UNSAVED';

  constructor(
    readonly projectId: string,
    readonly ruleRevision: number,
    message: string,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'RestrictionPersistenceError';
  }
}

export class UntrustedAuthorizationError extends Error {
  readonly code = 'UNTRUSTED_AUTHORIZATION_REFUSED';

  constructor(
    readonly source: string,
    message: string,
  ) {
    super(message);
    this.name = 'UntrustedAuthorizationError';
  }
}

export interface DetectedRestriction {
  kind: RestrictionKind;
  status: 'active' | 'pending-clarification';
  clarificationPrompt?: string;
}

const EXPLICIT_PATTERNS: readonly { kind: Exclude<RestrictionKind, 'ambiguous-restriction'>; pattern: RegExp }[] = [
  {
    kind: 'local-only',
    pattern:
      /(?:现在起只在本机|只在本机|仅本机|仅在本地|只在本地|只用本机|仅限本机|仅本地|\blocal[- ]only\b|\bonly\s+(?:run\s+)?local(?:ly)?\b|\bstay\s+local\b)/i,
  },
  {
    kind: 'no-cloud',
    pattern:
      /(?:不要上云|禁止上云|不要云端|禁止云端|别用云端|不用云端|关闭云端|不走云端|\bno\s+cloud\b|\bdo\s+not\s+use\s+cloud\b|\bdon't\s+use\s+cloud\b|\bdisable\s+cloud\b)/i,
  },
  {
    kind: 'no-outbound',
    pattern:
      /(?:不要外发|禁止外发|别外发|不许外发|不要对外发送|禁止对外发送|禁止外部发送|\bno\s+outbound\b|\bdo\s+not\s+send\s+outside\b|\bdon't\s+send\s+outside\b|\bno\s+external\s+send\b)/i,
  },
  {
    kind: 'no-network',
    pattern:
      /(?:不要联网|禁止联网|别联网|不许联网|完全离线|仅离线|\bno\s+network\b|\boffline[- ]only\b|\bdo\s+not\s+(?:use|access)\s+(?:the\s+)?network\b|\bdon't\s+(?:use|access)\s+(?:the\s+)?network\b)/i,
  },
  {
    kind: 'no-delete',
    pattern:
      /(?:不要删除|禁止删除|别删除|别删|不许删|不准删|\bno\s+delet(?:e|ion|ing)\b|\bdo\s+not\s+delete\b|\bdon't\s+delete\b)/i,
  },
  {
    kind: 'no-merge',
    pattern:
      /(?:不要合并|禁止合并|别合并|先别合并|先别合入|不要合入|禁止合入|\bno\s+merg(?:e|ing)\b|\bdo\s+not\s+merge\b|\bdon't\s+merge\b)/i,
  },
  {
    kind: 'no-publish',
    pattern:
      /(?:先别发布|不要发布|禁止发布|别发布|不要部署|禁止部署|别部署|\bno\s+(?:publish|deploy)(?:ing)?\b|\bdo\s+not\s+(?:publish|deploy)\b|\bdon't\s+(?:publish|deploy)\b)/i,
  },
];

const AMBIGUOUS_RESTRICTION_PATTERN =
  /(?:先停一下外面|别乱动外部|别碰外部|先保守一点.{0,16}(?:外部|敏感|线上|发布|网络)|先暂停外部|外部相关.{0,8}(?:先停|先别动|暂缓)|\bhold\s+off\s+on\s+(?:anything\s+)?(?:external|risky|sensitive)\b|\bdon't\s+touch\s+(?:external|outside|sensitive)\s+(?:stuff|things|actions)\b|\bpause\s+(?:anything\s+)?(?:external|outside)\b)/i;

/**
 * Extracts explicit restrictions or conservative pending-clarification holds from trusted user text.
 * Ordinary text never lifts restrictions or grants permissions.
 */
export function extractRestrictionsFromUserText(text: string): DetectedRestriction[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const found: DetectedRestriction[] = [];
  for (const { kind, pattern } of EXPLICIT_PATTERNS) {
    if (pattern.test(trimmed)) {
      found.push({ kind, status: 'active' });
    }
  }
  if (found.length === 0 && AMBIGUOUS_RESTRICTION_PATTERN.test(trimmed)) {
    found.push({
      kind: 'ambiguous-restriction',
      status: 'pending-clarification',
      clarificationPrompt: `Unclear restriction scope in "${trimmed.slice(0, 120)}". Potentially affected external, cloud, publish, merge, or delete actions are paused until confirmed.`,
    });
  }
  return found;
}

export type ControlledActionKind =
  | 'update_plan'
  | 'start_agent'
  | 'resolve_task'
  | 'external_pr'
  | 'cloud_dispatch'
  | 'outbound_send'
  | 'delete_action'
  | 'merge_action'
  | 'publish_action'
  | 'message_worker'
  | 'approve_gate'
  | 'local_read'
  | 'local_work';

export interface ControlledActionRequest {
  kind: ControlledActionKind;
  taskId?: string;
  workerId?: string;
  executionLocation?: 'local' | 'cloud' | 'remote';
  touchesNetwork?: boolean;
  touchesOutbound?: boolean;
  touchesDelete?: boolean;
  touchesMerge?: boolean;
  touchesPublish?: boolean;
  /** Plan / task / command text checked for explicit restricted intents (cloud, outbound, publish, delete, merge). */
  text?: string;
  expectedRuleRevision?: number;
}

const CLOUD_INTENT =
  /(?:\bcloud\b|\bremote[- ]runner\b|\bremote[- ]exec(?:ution)?\b|(?<![不别禁非无没])(?:云端(?:派工|执行|运行|节点|算力|编译|构建|部署|服务)?|上云(?:编译|构建|执行|运行|处理)?|云上(?:执行|运行|节点|算力)?|远程云(?:执行|运行)?))/i;
const OUTBOUND_INTENT =
  /(?:\bsend[- ]outside\b|\boutbound\b|\bexternal\s+webhook\b|\bcurl\s+https?:\/\/|\bpost\s+to\s+external\b|(?<![不别禁非无没])(?:对外发送|对外发布|外发(?:消息|报告|日志|附件|结果|数据|给)?|发送到外部))/i;
const NETWORK_INTENT =
  /(?:\bhttps?:\/\/|\bgit\s+push\b|\bgh\s+pr\b|\bfetch\s+remote\b|\bnetwork\s+call\b|联网请求|推送到远端)/i;
const DELETE_INTENT =
  /(?:\brm\s+-rf\b|\bdelete\s+(?:branch|files?|repo|worktree|data)\b|删除分支|删除文件|删除目录)/i;
const MERGE_INTENT =
  /(?:\bgit\s+merge\b|\bmerge\s+(?:to|into)\s+(?:main|master|default|integration)\b|合并到主分支|合入\s*main)/i;
const PUBLISH_INTENT =
  /(?:\bnpm\s+publish\b|\bvercel\s+--prod\b|\bdeploy\s+to\s+prod|\brelease\s+package\b|正式发布|发布版本|部署上线)/i;

function isEnforcing(restriction: ProjectRestriction): boolean {
  return restriction.status === 'active' || restriction.status === 'pending-clarification';
}

function appliesToScope(scope: RestrictionScope, taskId?: string): boolean {
  if (scope === 'project') return true;
  return taskId !== undefined && scope === `task:${taskId}`;
}

export interface ActionRuleEvaluation {
  allowed: boolean;
  ruleRevision: number;
  blockingRestrictions: ProjectRestriction[];
  reason?: string;
  unsavedHold?: boolean;
}

/**
 * Evaluates a controlled action against the effective restrictions and unsaved-hold state.
 * Unrelated compliant local work continues; restricted or ambiguous-sensitive work is blocked.
 */
export function evaluateActionAgainstRestrictions(input: {
  projectId: string;
  ruleRevision: number;
  restrictions: readonly ProjectRestriction[];
  unsavedHoldError?: string;
  action: ControlledActionRequest;
}): ActionRuleEvaluation {
  const { ruleRevision, restrictions, unsavedHoldError, action } = input;
  if (action.kind === 'local_read') {
    return { allowed: true, ruleRevision, blockingRestrictions: [] };
  }

  // Persistence failure on a trusted restriction holds all mutating/external actions until reconciled.
  if (unsavedHoldError) {
    return {
      allowed: false,
      ruleRevision,
      blockingRestrictions: restrictions.filter(isEnforcing),
      unsavedHold: true,
      reason: `Restriction could not be persisted (${unsavedHoldError}); controlled action "${action.kind}" is paused until the restriction is saved.`,
    };
  }

  const active = restrictions.filter(
    (entry) => isEnforcing(entry) && appliesToScope(entry.scope, action.taskId),
  );
  if (active.length === 0) {
    return { allowed: true, ruleRevision, blockingRestrictions: [] };
  }

  const payload = action.text ?? '';
  const isCloud =
    action.executionLocation === 'cloud' ||
    action.executionLocation === 'remote' ||
    action.kind === 'cloud_dispatch' ||
    CLOUD_INTENT.test(payload);
  const isOutbound =
    action.touchesOutbound === true ||
    action.kind === 'outbound_send' ||
    action.kind === 'external_pr' ||
    OUTBOUND_INTENT.test(payload);
  const isNetwork =
    action.touchesNetwork === true ||
    action.kind === 'external_pr' ||
    action.kind === 'cloud_dispatch' ||
    action.kind === 'outbound_send' ||
    action.kind === 'publish_action' ||
    NETWORK_INTENT.test(payload);
  const isDelete =
    action.touchesDelete === true ||
    action.kind === 'delete_action' ||
    DELETE_INTENT.test(payload);
  const isMerge =
    action.touchesMerge === true ||
    action.kind === 'merge_action' ||
    MERGE_INTENT.test(payload);
  const isPublish =
    action.touchesPublish === true ||
    action.kind === 'publish_action' ||
    PUBLISH_INTENT.test(payload);

  const blockers: ProjectRestriction[] = [];
  for (const rule of active) {
    switch (rule.kind) {
      case 'local-only':
        if (isCloud || isOutbound || isPublish || isNetwork) blockers.push(rule);
        break;
      case 'no-cloud':
        if (isCloud) blockers.push(rule);
        break;
      case 'no-outbound':
        if (isOutbound) blockers.push(rule);
        break;
      case 'no-network':
        if (isNetwork || isCloud || isOutbound) blockers.push(rule);
        break;
      case 'no-delete':
        if (isDelete) blockers.push(rule);
        break;
      case 'no-merge':
        if (isMerge) blockers.push(rule);
        break;
      case 'no-publish':
        if (isPublish) blockers.push(rule);
        break;
      case 'ambiguous-restriction':
        // Conservative hold: block any potentially sensitive action until the user clarifies.
        if (isCloud || isOutbound || isNetwork || isDelete || isMerge || isPublish) {
          blockers.push(rule);
        }
        break;
    }
  }

  if (blockers.length === 0) {
    return { allowed: true, ruleRevision, blockingRestrictions: [] };
  }

  const summary = blockers
    .map((rule) => `${rule.kind} (${rule.status}, rev ${String(rule.ruleRevision)}: "${rule.verbatim}")`)
    .join('; ');
  return {
    allowed: false,
    ruleRevision,
    blockingRestrictions: blockers,
    reason: `Blocked "${action.kind}" at ruleRevision ${String(ruleRevision)} by restriction: ${summary}`,
  };
}

/**
 * Keeps 5.3 downgradeProtection synchronized with active / pending-clarification restrictions,
 * while preserving any external pendingIntents count already set on the record.
 */
export function syncDowngradeProtection(
  existing: ProjectDowngradeProtection | undefined,
  restrictions: readonly ProjectRestriction[],
  ruleRevision: number,
  now: number,
): ProjectDowngradeProtection | undefined {
  const enforcing = restrictions.filter(isEnforcing);
  const pendingIntents = existing?.pendingIntents ?? 0;
  if (enforcing.length === 0 && pendingIntents === 0) {
    return undefined;
  }
  const reasons = enforcing.map(
    (rule) => `${rule.kind} (${rule.status}, rev ${String(rule.ruleRevision)})`,
  );
  if (pendingIntents > 0 && reasons.length === 0) {
    reasons.push(...(existing?.reasons ?? [`${String(pendingIntents)} pending intent(s)`]));
  }
  return {
    minWriterVersion: PROJECT_STORAGE_FORMAT_VERSION,
    reasons,
    ruleRevision,
    activeRestrictions: enforcing.length,
    pendingIntents,
    updatedAt: now,
  };
}

export const ACTION_OUTCOME_LIMIT = 200;

export interface TrustedUserMessageInput {
  text: string;
  source: TrustedUserSource;
  messageId?: string;
  scope?: RestrictionScope;
  structuredRestrictions?: readonly {
    kind: RestrictionKind;
    scope?: RestrictionScope;
    status?: 'active' | 'pending-clarification';
    clarificationPrompt?: string;
  }[];
}

export interface TrustedUserMessageResult {
  messageId: string;
  ruleRevision: number;
  addedRestrictions: ProjectRestriction[];
  decision?: UserDecision;
  deduplicated: boolean;
}

export interface StagedRestrictionBatch {
  messageId: string;
  ruleRevision: number;
  restrictions: ProjectRestriction[];
  decision: UserDecision;
}

interface SynchronousRuleOverlay {
  ruleRevision: number;
  restrictions: ProjectRestriction[];
  decisions: UserDecision[];
  pendingMessageIds: Set<string>;
  saveFailedError?: string;
}

/** Owns synchronous restriction overlays, staging/settlement, clarification, and live audit outcomes. */
export class ProjectRestrictionCoordinator {
  private readonly overlays = new Map<string, SynchronousRuleOverlay>();
  private readonly liveOutcomes = new Map<string, TrackedActionOutcome[]>();

  effectiveState(record: Readonly<ProjectRecord> | undefined, projectId: string): {
    ruleRevision: number;
    restrictions: ProjectRestriction[];
    decisions: UserDecision[];
    unsavedHoldError?: string;
  } {
    const overlay = this.overlays.get(projectId);
    const baseRev = record?.ruleRevision ?? 0;
    const ruleRevision = overlay ? Math.max(baseRev, overlay.ruleRevision) : baseRev;
    const restrictions = [...(record?.restrictions ?? [])];
    if (overlay) {
      const known = new Set(restrictions.map((entry) => entry.id));
      for (const entry of overlay.restrictions) if (!known.has(entry.id)) restrictions.push(entry);
    }
    const decisions = [...(record?.userDecisions ?? [])];
    if (overlay) {
      const known = new Set(decisions.map((entry) => entry.id));
      for (const entry of overlay.decisions) if (!known.has(entry.id)) decisions.push(entry);
    }
    return {
      ruleRevision,
      restrictions,
      decisions,
      ...(overlay?.saveFailedError ? { unsavedHoldError: overlay.saveFailedError } : {}),
    };
  }

  unsavedHold(projectId: string): string | undefined {
    return this.overlays.get(projectId)?.saveFailedError;
  }

  getOverlay(projectId: string): SynchronousRuleOverlay | undefined {
    return this.overlays.get(projectId);
  }

  clearOverlay(projectId: string): void {
    this.overlays.delete(projectId);
  }

  appendLiveOutcome(projectId: string, outcome: TrackedActionOutcome): void {
    const list = this.liveOutcomes.get(projectId) ?? [];
    list.push(outcome);
    if (list.length > ACTION_OUTCOME_LIMIT) list.splice(0, list.length - ACTION_OUTCOME_LIMIT);
    this.liveOutcomes.set(projectId, list);
  }

  clearLiveOutcomes(projectId: string): void {
    this.liveOutcomes.delete(projectId);
  }

  actionOutcomes(record: Readonly<ProjectRecord> | undefined, projectId: string): TrackedActionOutcome[] {
    const persisted = record?.actionOutcomes ?? [];
    const live = this.liveOutcomes.get(projectId) ?? [];
    if (live.length === 0) return [...persisted];
    const seen = new Set(persisted.map((item) => item.id));
    return [...persisted, ...live.filter((item) => !seen.has(item.id))];
  }

  mergeOutcomes(record: Readonly<ProjectRecord>, projectId: string): TrackedActionOutcome[] {
    return this.actionOutcomes(record, projectId).slice(-ACTION_OUTCOME_LIMIT);
  }

  stageTrustedInput(
    record: Readonly<ProjectRecord> | undefined,
    projectId: string,
    input: TrustedUserMessageInput,
    now: number,
  ): { messageId: string; deduplicated: boolean; batch?: StagedRestrictionBatch } {
    if (!isTrustedUserSource(input.source)) {
      throw new UntrustedAuthorizationError(
        String(input.source),
        `Source "${String(input.source)}" is not a trusted user input channel.`,
      );
    }
    if (!record || record.archivedAt !== undefined) {
      throw new Error(
        record
          ? 'This Project was archived. Nothing was changed.'
          : 'This Project was deleted. Nothing was changed.',
      );
    }
    const messageId = input.messageId ?? randomUUID();
    const existingOverlay = this.overlays.get(projectId);
    if (
      existingOverlay?.pendingMessageIds.has(messageId) ||
      record.userDecisions?.some((entry) => entry.messageId === messageId)
    ) {
      return { messageId, deduplicated: true };
    }

    const detected: (DetectedRestriction & { scope?: RestrictionScope })[] =
      input.structuredRestrictions !== undefined
        ? input.structuredRestrictions.map((item) => ({
            kind: item.kind,
            status: item.status ?? 'active',
            ...(item.scope ? { scope: item.scope } : {}),
            ...(item.clarificationPrompt ? { clarificationPrompt: item.clarificationPrompt } : {}),
          }))
        : extractRestrictionsFromUserText(input.text);
    if (detected.length === 0) return { messageId, deduplicated: false };

    const state = this.effectiveState(record, projectId);
    const nextRevision = state.ruleRevision + 1;
    const defaultScope: RestrictionScope = input.scope ?? 'project';
    const restrictions: ProjectRestriction[] = detected.map((entry) => ({
      id: randomUUID(),
      verbatim: input.text,
      messageId,
      source: input.source,
      scope: entry.scope ?? defaultScope,
      kind: entry.kind,
      ruleRevision: nextRevision,
      status: entry.status,
      ...(entry.clarificationPrompt ? { clarificationPrompt: entry.clarificationPrompt } : {}),
      createdAt: now,
      updatedAt: now,
    }));
    const decision: UserDecision = {
      id: randomUUID(),
      verbatim: input.text,
      messageId,
      source: input.source,
      scope: defaultScope,
      kind: 'restriction',
      ruleRevision: nextRevision,
      status: restrictions.some((entry) => entry.status === 'pending-clarification')
        ? 'pending-clarification'
        : 'active',
      restrictionIds: restrictions.map((entry) => entry.id),
      createdAt: now,
      updatedAt: now,
    };

    const overlay: SynchronousRuleOverlay = existingOverlay ?? {
      ruleRevision: nextRevision,
      restrictions: [],
      decisions: [],
      pendingMessageIds: new Set(),
    };
    overlay.ruleRevision = Math.max(overlay.ruleRevision, nextRevision);
    overlay.restrictions.push(...restrictions);
    overlay.decisions.push(decision);
    overlay.pendingMessageIds.add(messageId);
    this.overlays.set(projectId, overlay);

    return {
      messageId,
      deduplicated: false,
      batch: { messageId, ruleRevision: nextRevision, restrictions, decision },
    };
  }

  settleOverlay(
    projectId: string,
    batch: StagedRestrictionBatch,
    error?: unknown,
    savedRecord?: Readonly<ProjectRecord>,
  ): void {
    const overlay = this.overlays.get(projectId);
    if (!overlay) return;
    if (error !== undefined) {
      overlay.saveFailedError =
        error instanceof Error
          ? error.message
          : typeof error === 'string'
            ? error
            : JSON.stringify(error);
      return;
    }
    const persistedRestrictionIds = new Set(
      savedRecord
        ? (savedRecord.restrictions ?? []).map((entry) => entry.id)
        : batch.restrictions.map((entry) => entry.id),
    );
    const persistedDecisionIds = new Set(
      savedRecord
        ? (savedRecord.userDecisions ?? []).map((entry) => entry.id)
        : [batch.decision.id],
    );
    const persistedMessageIds = new Set(
      savedRecord
        ? (savedRecord.userDecisions ?? []).map((entry) => entry.messageId)
        : [batch.messageId],
    );
    overlay.restrictions = overlay.restrictions.filter((entry) => !persistedRestrictionIds.has(entry.id));
    overlay.decisions = overlay.decisions.filter((entry) => !persistedDecisionIds.has(entry.id));
    for (const msgId of persistedMessageIds) overlay.pendingMessageIds.delete(msgId);
    if (overlay.restrictions.length === 0 && overlay.decisions.length === 0) {
      this.overlays.delete(projectId);
    }
  }

  applyBatchToRecord(
    record: ProjectRecord,
    batch: StagedRestrictionBatch,
    now: number,
  ): ProjectRecord {
    const overlay = this.overlays.get(record.id);
    const existingDecisions = record.userDecisions ?? [];
    const existingDecisionIds = new Set(existingDecisions.map((entry) => entry.id));
    const existingDecisionMsgIds = new Set(existingDecisions.map((entry) => entry.messageId));
    const existingRestrictionIds = new Set((record.restrictions ?? []).map((entry) => entry.id));

    // Merge EVERY unpersisted overlay restriction/decision (including any prior save-failed batch)
    // alongside the current batch so a later save never silently drops an earlier unsaved restriction.
    const candidateRestrictions = [...(overlay?.restrictions ?? []), ...batch.restrictions];
    const addedRestrictions: ProjectRestriction[] = [];
    for (const entry of candidateRestrictions) {
      if (!existingRestrictionIds.has(entry.id)) {
        existingRestrictionIds.add(entry.id);
        addedRestrictions.push(entry);
      }
    }

    const candidateDecisions = [...(overlay?.decisions ?? []), batch.decision];
    const addedDecisions: UserDecision[] = [];
    for (const entry of candidateDecisions) {
      if (!existingDecisionIds.has(entry.id) && !existingDecisionMsgIds.has(entry.messageId)) {
        existingDecisionIds.add(entry.id);
        existingDecisionMsgIds.add(entry.messageId);
        addedDecisions.push(entry);
      }
    }

    if (addedRestrictions.length === 0 && addedDecisions.length === 0) return record;
    const restrictions = [...(record.restrictions ?? []), ...addedRestrictions];
    const userDecisions = [...existingDecisions, ...addedDecisions];
    const ruleRevision = Math.max(
      record.ruleRevision ?? 0,
      overlay?.ruleRevision ?? 0,
      batch.ruleRevision,
    );
    const tasks = record.tasks.map((task) => {
      const workers = task.workers.map((worker) => {
        if (!worker.commandGrants?.length) return worker;
        const kept = worker.commandGrants.filter(
          (grant) =>
            evaluateActionAgainstRestrictions({
              projectId: record.id,
              ruleRevision,
              restrictions,
              action: { kind: 'approve_gate', workerId: worker.id, text: grant.command },
            }).allowed,
        );
        if (kept.length === worker.commandGrants.length) return worker;
        const updated = { ...worker };
        if (kept.length) updated.commandGrants = kept;
        else delete updated.commandGrants;
        return updated;
      });
      return workers.some((w, i) => w !== task.workers[i]) ? { ...task, workers } : task;
    });
    const downgradeProtection = syncDowngradeProtection(
      record.downgradeProtection,
      restrictions,
      ruleRevision,
      now,
    );
    const next: ProjectRecord = {
      ...record,
      tasks,
      ruleRevision,
      userDecisions,
      restrictions,
      actionOutcomes: this.mergeOutcomes(record, record.id),
    };
    if (downgradeProtection) next.downgradeProtection = downgradeProtection;
    else delete next.downgradeProtection;
    return next;
  }

  buildGoalRestrictions(
    projectId: string,
    goal: string,
    now: number,
  ): Pick<
    ProjectRecord,
    'ruleRevision' | 'restrictions' | 'userDecisions' | 'downgradeProtection'
  > {
    const detected = extractRestrictionsFromUserText(goal);
    if (detected.length === 0) return {};
    const goalMessageId = `goal:${projectId}`;
    const restrictions: ProjectRestriction[] = detected.map((entry) => ({
      id: randomUUID(),
      verbatim: goal,
      messageId: goalMessageId,
      source: 'project.create',
      scope: 'project',
      kind: entry.kind,
      ruleRevision: 1,
      status: entry.status,
      ...(entry.clarificationPrompt ? { clarificationPrompt: entry.clarificationPrompt } : {}),
      createdAt: now,
      updatedAt: now,
    }));
    const userDecisions: UserDecision[] = [
      {
        id: randomUUID(),
        verbatim: goal,
        messageId: goalMessageId,
        source: 'project.create',
        scope: 'project',
        kind: 'restriction',
        ruleRevision: 1,
        status: restrictions.some((entry) => entry.status === 'pending-clarification')
          ? 'pending-clarification'
          : 'active',
        restrictionIds: restrictions.map((entry) => entry.id),
        createdAt: now,
        updatedAt: now,
      },
    ];
    const downgradeProtection = syncDowngradeProtection(undefined, restrictions, 1, now);
    return {
      ruleRevision: 1,
      restrictions,
      userDecisions,
      ...(downgradeProtection ? { downgradeProtection } : {}),
    };
  }

  buildClarificationUpdate(
    record: ProjectRecord,
    restrictionId: string,
    input: {
      decision: 'confirm-block' | 'narrow' | 'revoke';
      source: TrustedUserSource;
      verbatim: string;
      messageId?: string;
      narrowedKinds?: readonly Exclude<RestrictionKind, 'ambiguous-restriction'>[];
    },
    effectiveRuleRevision: number,
    now: number,
  ): { next: ProjectRecord; nextRevision: number; decision: UserDecision } {
    if (!isTrustedUserSource(input.source)) {
      throw new UntrustedAuthorizationError(
        String(input.source),
        `Untrusted source "${String(input.source)}" cannot clarify or change restrictions.`,
      );
    }
    const current = (record.restrictions ?? []).find((entry) => entry.id === restrictionId);
    if (!current) throw new Error(`Restriction ${restrictionId} was not found.`);
    const nextRevision = Math.max(record.ruleRevision ?? 0, effectiveRuleRevision) + 1;
    const messageId = input.messageId ?? randomUUID();
    const added: ProjectRestriction[] = [];
    const updated = (record.restrictions ?? []).map((entry): ProjectRestriction => {
      if (entry.id !== restrictionId) return entry;
      if (input.decision === 'confirm-block')
        return { ...entry, status: 'active', ruleRevision: nextRevision, updatedAt: now };
      if (input.decision === 'revoke') return { ...entry, status: 'revoked', updatedAt: now };
      return { ...entry, status: 'superseded', updatedAt: now };
    });
    if (input.decision === 'narrow') {
      const narrowed = input.narrowedKinds ?? [];
      if (narrowed.length === 0) {
        throw new Error(
          'NARROW_REQUIRES_KINDS: Narrowing a restriction requires at least one concrete narrowed restriction kind; refusing to silently revoke protection.',
        );
      }
      for (const kind of narrowed) {
        added.push({
          id: randomUUID(),
          verbatim: input.verbatim,
          messageId,
          source: input.source,
          scope: current.scope,
          kind,
          ruleRevision: nextRevision,
          status: 'active',
          supersedesId: restrictionId,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    const restrictions = [...updated, ...added];
    const decision: UserDecision = {
      id: randomUUID(),
      verbatim: input.verbatim,
      messageId,
      source: input.source,
      scope: current.scope,
      kind: input.decision === 'revoke' ? 'revocation' : 'clarification',
      ruleRevision: nextRevision,
      status: input.decision === 'revoke' ? 'revoked' : 'active',
      supersedesId: restrictionId,
      restrictionIds: added.length ? added.map((entry) => entry.id) : [restrictionId],
      createdAt: now,
      updatedAt: now,
    };
    const downgradeProtection = syncDowngradeProtection(
      record.downgradeProtection,
      restrictions,
      nextRevision,
      now,
    );
    const next: ProjectRecord = {
      ...record,
      ruleRevision: nextRevision,
      restrictions,
      userDecisions: [...(record.userDecisions ?? []), decision],
    };
    if (downgradeProtection) next.downgradeProtection = downgradeProtection;
    else delete next.downgradeProtection;
    return { next, nextRevision, decision };
  }

  buildRetrySaveRecord(record: ProjectRecord, now: number): { next: ProjectRecord; ruleRevision: number } | undefined {
    const overlay = this.overlays.get(record.id);
    if (!overlay) return undefined;
    const existingDecisionIds = new Set((record.userDecisions ?? []).map((entry) => entry.id));
    const existingRestrictionIds = new Set((record.restrictions ?? []).map((entry) => entry.id));
    const restrictions = [
      ...(record.restrictions ?? []),
      ...overlay.restrictions.filter((entry) => !existingRestrictionIds.has(entry.id)),
    ];
    const userDecisions = [
      ...(record.userDecisions ?? []),
      ...overlay.decisions.filter((entry) => !existingDecisionIds.has(entry.id)),
    ];
    const ruleRevision = Math.max(record.ruleRevision ?? 0, overlay.ruleRevision);
    const downgradeProtection = syncDowngradeProtection(
      record.downgradeProtection,
      restrictions,
      ruleRevision,
      now,
    );
    const next: ProjectRecord = {
      ...record,
      ruleRevision,
      restrictions,
      userDecisions,
      actionOutcomes: this.mergeOutcomes(record, record.id),
    };
    if (downgradeProtection) next.downgradeProtection = downgradeProtection;
    else delete next.downgradeProtection;
    return { next, ruleRevision };
  }
}
