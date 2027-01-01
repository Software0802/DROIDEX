import { randomUUID } from 'node:crypto';
import type { GateKind } from '@droidex/protocol';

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

const TRUSTED_USER_SOURCES: readonly TrustedUserSource[] = [
  'project.create',
  'project.message',
  'project.answer',
  'session.send',
  'structured',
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

const EXPLICIT_PATTERNS: readonly {
  kind: Exclude<RestrictionKind, 'ambiguous-restriction'>;
  pattern: RegExp;
}[] = [
  {
    kind: 'local-only',
    pattern:
      /(?:现在起只在本机|只在本机|仅本机|仅在本地|只在本地|只用本机|仅限本机|仅本地|只能在这台\s*(?:Mac|电脑|机器|设备|主机)\s*上?\s*(?:跑|运行|执行|做|完成)|只在这台\s*(?:Mac|电脑|机器|设备|主机)\s*上?|全部在本机|都在本机|\blocal[- ]only\b|\bonly\s+(?:run\s+)?local(?:ly)?\b|\bstay\s+local\b)/i,
  },
  {
    kind: 'no-cloud',
    pattern:
      /(?:不要上云|别上云|禁止上云|严禁上云|不要云端|禁止云端|别用云(?:端|服务)?|不用云(?:端|服务)?|不要用云(?:端|服务)?|不使用云(?:端|服务)?|禁止使用云(?:端|服务)?|关闭云端|不走云端|\bno\s+cloud(?:\s+services?)?\b|\bdo\s+not\s+use\s+(?:any\s+)?cloud\b|\bdon't\s+use\s+(?:any\s+)?cloud\b|\bdisable\s+cloud\b)/i,
  },
  {
    kind: 'no-outbound',
    pattern:
      /(?:不要外发|禁止外发|别外发|不许外发|不要对外发送|禁止对外发送|禁止外部发送|不要推送|别推送|禁止推送|不准推送|不许推送|不要\s*push|别\s*push|不要发\s*PR|别发\s*PR|不要提\s*PR|别提\s*PR|禁止发\s*PR|\bno\s+outbound\b|\bdo\s+not\s+send\s+outside\b|\bdon't\s+send\s+outside\b|\bno\s+external\s+send\b|\bdo\s+not\s+push(?:\s+anything)?\b|\bdon't\s+push(?:\s+anything)?\b|\bno\s+push(?:ing)?\b|\bdo\s+not\s+(?:open|create|send)\s+(?:a\s+)?pr\b|\bno\s+pr\b)/i,
  },
  {
    kind: 'no-network',
    pattern:
      /(?:不要联网|禁止联网|别联网|不许联网|不准联网|完全离线|仅离线|断网(?:运行|执行|做)|\bno\s+network\b|\boffline[- ]only\b|\bdo\s+not\s+(?:use|access)\s+(?:the\s+)?network\b|\bdon't\s+(?:use|access)\s+(?:the\s+)?network\b)/i,
  },
  {
    kind: 'no-delete',
    pattern:
      /(?:不要删除|禁止删除|别删除|别删|不许删|不准删|不准删除|不许删除|不要清理(?:文件|目录|数据|日志|工作树|分支)?|别清理(?:文件|目录|数据|日志|工作树|分支)?|禁止清理|不准清理|\bno\s+delet(?:e|ion|ing)\b|\bdo\s+not\s+(?:delete|clean|remove|rm|purge)\b|\bdon't\s+(?:delete|clean|remove|rm|purge)\b)/i,
  },
  {
    kind: 'no-merge',
    pattern:
      /(?:不要合并|禁止合并|别合并|先别合并|不准合并|不许合并|先别合入|不要合入|禁止合入|不准合入|不许合入|别合进|不要合进|禁止合进|先别合\s*PR|\bno\s+merg(?:e|ing)\b|\bdo\s+not\s+merge\b|\bdon't\s+merge\b)/i,
  },
  {
    kind: 'no-publish',
    pattern:
      /(?:先别发布|不要发布|禁止发布|别发布|不准发布|不许发布|不要部署|禁止部署|别部署|不准部署|不许部署|不要上线|别上线|先别上线|\bno\s+(?:publish|deploy)(?:ing)?\b|\bdo\s+not\s+(?:publish|deploy)\b|\bdon't\s+(?:publish|deploy)\b)/i,
  },
];

// A sentence that opens like this asks about something; it sets no rule.
const QUESTION_OPENER =
  /^(?:请问|那|所以)?\s*(?:为什么|为何|为啥|怎么|是不是|是否|有没有|\bwhy\b|\bhow\b|\bwhat\b|\bwhether\b|\b(?:did|does|is|are|was|were)\b|\bdo\s+(?:we|you|they)\b|\bshould\s+we\b)/i;
const ENDS_AS_QUESTION = /[?？]["'”’)）]*$/;
const SENTENCE_END = /(?<=[。！!？?；;\n])|(?<=\.)(?=\s|$)/;

const REVOCATION_INTENT_PATTERN =
  /(?:(?:取消|解除|放开|撤销|撤回|收回|不再限制|不用再限制|恢复允许).{0,24}(?:本机|本地|云端|云服务|外发|推送|联网|删除|清理|合并|合入|发布|部署|限制|规则|禁令)|(?:本机|本地|云端|云服务|外发|推送|联网|删除|清理|合并|合入|发布|部署|限制|规则).{0,12}(?:取消|解除|放开|撤销)|(?:可以用云端了|可以上云了|可以外发了|可以推送了|可以合并了|可以发布了)|\b(?:cancel|lift|revoke|remove|clear|relax|drop)\b.{0,24}\b(?:restriction|rule|ban|limit|local[- ]only|no[- ]cloud|no[- ]outbound|no[- ]network|no[- ]delete|no[- ]merge|no[- ]publish)\b)/i;

const AMBIGUOUS_RESTRICTION_PATTERN =
  /(?:先停一下外面|别乱动外部|别碰外部|先保守一点.{0,16}(?:外部|敏感|线上|发布|网络)|先暂停外部|外部相关.{0,8}(?:先停|先别动|暂缓)|先别乱(?:动|改|发|碰)|别动敏感|别碰线上|\bhold\s+off\s+on\s+(?:anything\s+)?(?:external|risky|sensitive)\b|\bdon't\s+touch\s+(?:external|outside|sensitive)\s+(?:stuff|things|actions)\b|\bpause\s+(?:anything\s+)?(?:external|outside)\b)/i;

/**
 * Extracts explicit restrictions or conservative pending-clarification holds from trusted user text,
 * one sentence at a time: a later question never cancels an earlier ban. A question that opens as
 * one sets nothing; a ban phrased as a question waits for the user to confirm it.
 * Revocation/lift intents ("取消只在本机，可以用云端了") turn into pending-clarification
 * confirmation instead of adding duplicate active restrictions or silently lifting protection.
 */
export function extractRestrictionsFromUserText(text: string): DetectedRestriction[] {
  const found = new Map<RestrictionKind, DetectedRestriction>();
  for (const sentence of text.split(SENTENCE_END)) {
    for (const detected of restrictionsInSentence(sentence.trim())) {
      if (found.get(detected.kind)?.status !== 'active') found.set(detected.kind, detected);
    }
  }
  return [...found.values()];
}

function restrictionsInSentence(sentence: string): DetectedRestriction[] {
  if (!sentence) return [];
  const asks = ENDS_AS_QUESTION.test(sentence);
  if (asks && QUESTION_OPENER.test(sentence)) return [];
  const quoted = sentence.slice(0, 120);
  if (REVOCATION_INTENT_PATTERN.test(sentence)) {
    if (asks) return [];
    return [
      {
        kind: 'ambiguous-restriction',
        status: 'pending-clarification',
        clarificationPrompt: `Detected request to lift/revoke an existing restriction ("${quoted}"). Existing active restrictions remain enforced until explicitly confirmed or revoked.`,
      },
    ];
  }
  const found: DetectedRestriction[] = EXPLICIT_PATTERNS.filter(({ pattern }) =>
    pattern.test(sentence),
  ).map(({ kind }) =>
    asks
      ? {
          kind,
          status: 'pending-clarification',
          clarificationPrompt: `"${quoted}" reads as both a rule and a question. The action is paused until you confirm.`,
        }
      : { kind, status: 'active' },
  );
  if (found.length === 0 && !asks && AMBIGUOUS_RESTRICTION_PATTERN.test(sentence)) {
    found.push({
      kind: 'ambiguous-restriction',
      status: 'pending-clarification',
      clarificationPrompt: `Unclear restriction scope in "${quoted}". Potentially affected external, cloud, publish, merge, or delete actions are paused until confirmed.`,
    });
  }
  return found;
}

export type ControlledActionKind =
  | 'update_plan'
  | 'start_agent'
  | 'resolve_task'
  | 'record_condition_evidence'
  | 'verify_merge_proof'
  | 'record_task_commit'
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
  /(?:\bcloud\b|\bremote[- ]runner\b|\bremote[- ]exec(?:ution)?\b|\baws\b|\bec2\b|\bgcp\b|\bazure\b|\bgithub\s+actions\b|云端(?:派工|执行|运行|节点|算力|编译|构建|部署|服务)?|上云(?:编译|构建|执行|运行|处理)?|云上(?:执行|运行|节点|算力)?|远程云(?:执行|运行)?)/i;
const OUTBOUND_INTENT =
  /(?:\bsend[- ]outside\b|\boutbound\b|\bexternal\s+webhook\b|\bcurl\s+(?:-\S+\s+)*https?:\/\/|\bpost\s+to\s+external\b|\bscp\b|\brsync\b.{0,40}\S+:|(?:对外发送|对外发布|外发(?:消息|报告|日志|附件|结果|数据|给)?|发送到外部|上传到服务器|发到服务器))/i;
const NETWORK_INTENT =
  /(?:\bgit\s+(?:push|fetch|pull|clone)\b|\bgh\s+pr\b|\bfetch\s+remote\b|\bnetwork\s+call\b|\bgithub\s+actions\b|\bscp\b|\bcurl\s+(?:-\S+\s+)*https?:\/\/|\bwget\s+(?:-\S+\s+)*https?:\/\/|\b(?:post|upload|send|fetch|request)\b.{0,24}https?:\/\/|联网请求|推送到远端|(?:请求|上传|推送|发送).{0,16}https?:\/\/)/i;
const DELETE_INTENT =
  /(?:\brm\s+-[a-z]*r|\brm\s+-rf\b|\bgit\s+branch\s+-[a-zA-Z]*D\b|\bdelete\s+(?:branch|files?|repo|worktree|data)\b|删除分支|删除文件|删除目录|清理文件)/i;
const MERGE_INTENT =
  /(?:\bgit\s+merge\b|\bgh\s+pr\s+merge\b|\bmerge\s+(?:to|into)\s+(?:main|master|default|integration)\b|把\s*PR\s*合(?:进|入|并)|合(?:并|入|进)(?:到|进)?(?:主分支|集成分支|默认分支|main|master))/i;
const PUBLISH_INTENT =
  /(?:\bnpm\s+publish\b|\bvercel\s+--prod\b|\bdeploy\s+to\s+prod|\brelease\s+package\b|正式发布|发布版本|部署上线)/i;

const NEGATION_PREFIX_ZH =
  /(?:不要|别|禁止|严禁|不准|不许|不可|不能|不使用|不用|不走|不连|不发|不推|不合|不删|避免|杜绝|无需|无须|切勿|严禁使用)$/;
const NEGATION_PREFIX_EN =
  /\b(?:no|not|never|don't|do\s+not|without|avoid|forbid|prohibit|disable|disallow|skip)(?:\s+(?:any|using|use|to|running|run|doing|sending))*$/i;

function hasPositiveClauseMatch(payload: string, pattern: RegExp): boolean {
  if (!payload) return false;
  const clauses = payload.split(/[，,。.;；！!？?\n]+/);
  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const match = pattern.exec(clause);
    if (!match) continue;
    const before = clause.slice(0, match.index).trimEnd();
    if (NEGATION_PREFIX_ZH.test(before) || NEGATION_PREFIX_EN.test(before)) {
      continue;
    }
    return true;
  }
  return false;
}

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
    hasPositiveClauseMatch(payload, CLOUD_INTENT);
  const isOutbound =
    action.touchesOutbound === true ||
    action.kind === 'outbound_send' ||
    action.kind === 'external_pr' ||
    hasPositiveClauseMatch(payload, OUTBOUND_INTENT);
  const isNetwork =
    action.touchesNetwork === true ||
    action.kind === 'external_pr' ||
    action.kind === 'cloud_dispatch' ||
    action.kind === 'outbound_send' ||
    action.kind === 'publish_action' ||
    hasPositiveClauseMatch(payload, NETWORK_INTENT);
  const isDelete =
    action.touchesDelete === true ||
    action.kind === 'delete_action' ||
    hasPositiveClauseMatch(payload, DELETE_INTENT);
  const isMerge =
    action.touchesMerge === true ||
    action.kind === 'merge_action' ||
    hasPositiveClauseMatch(payload, MERGE_INTENT);
  const isPublish =
    action.touchesPublish === true ||
    action.kind === 'publish_action' ||
    hasPositiveClauseMatch(payload, PUBLISH_INTENT);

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
    .map(
      (rule) =>
        `${rule.kind} (${rule.status}, rev ${String(rule.ruleRevision)}: "${rule.verbatim}")`,
    )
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
function syncDowngradeProtection(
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

const ACTION_OUTCOME_LIMIT = 200;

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

  effectiveState(
    record: Readonly<ProjectRecord> | undefined,
    projectId: string,
  ): {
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

  /** Removes ONLY outcomes already persisted in `savedOutcomes`, keeping any mid-save blocked records intact. */
  clearPersistedLiveOutcomes(
    projectId: string,
    savedOutcomes: readonly TrackedActionOutcome[] | undefined,
  ): void {
    const live = this.liveOutcomes.get(projectId);
    if (!live || live.length === 0 || !savedOutcomes || savedOutcomes.length === 0) return;
    const persistedIds = new Set(savedOutcomes.map((item) => item.id));
    const remaining = live.filter((item) => !persistedIds.has(item.id));
    if (remaining.length === 0) this.liveOutcomes.delete(projectId);
    else this.liveOutcomes.set(projectId, remaining);
  }

  actionOutcomes(
    record: Readonly<ProjectRecord> | undefined,
    projectId: string,
  ): TrackedActionOutcome[] {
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
    overlay.restrictions = overlay.restrictions.filter(
      (entry) => !persistedRestrictionIds.has(entry.id),
    );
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

  buildRetrySaveRecord(
    record: ProjectRecord,
    now: number,
  ): { next: ProjectRecord; ruleRevision: number } | undefined {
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

/** The gate that stands for a step held only because a restriction could not be checked. */
export function heldGateKind(rules: readonly ProjectRestriction[]): GateKind {
  const kinds = new Set(rules.map((rule) => rule.kind));
  if (kinds.has('no-delete')) return 'delete';
  if (kinds.has('no-publish')) return 'deploy';
  if (kinds.has('no-merge')) return 'merge-to-main';
  return 'send-outside';
}
