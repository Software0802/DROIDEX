import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type {
  ProjectFileEntry,
  ProjectLead,
  ProjectPlan,
  ProjectTaskState,
  ProjectView,
  ProviderKind,
} from '@droidex/protocol';

import {
  editTeamLine,
  parsePlan,
  renderBrief,
  renderLead,
  type Brief,
  renderPlan,
  renderTeam,
  type Handoff,
} from './formats.js';
import { fileVersion, ProjectFolder, workerFolder } from './projectFolder.js';
import type { ApprovalGate } from './gateApproval.js';
import {
  assertProjectResourceAccess,
  CrossProjectAccessError,
  formatProvenanceCopy,
  isPathInside,
  type ProjectResourceAccessInput,
  type ProjectScopeContext,
} from './projectIsolation.js';
import {
  buildLeadStatePacket,
  type LeadStatePacket,
} from './projectMessages.js';
import {
  ProjectStore,
  type DowngradeReconciliationReport,
  type ProjectReconciliationRow,
  type ProjectStoreInspection,
  type QuarantinedProject,
} from './projectStore.js';
import {
  evaluateActionAgainstRestrictions,
  extractRestrictionsFromUserText,
  isTrustedUserSource,
  RestrictionPersistenceError,
  RestrictionViolationError,
  syncDowngradeProtection,
  UntrustedAuthorizationError,
  type ActionRuleEvaluation,
  type ControlledActionRequest,
  type DetectedRestriction,
} from './projectRestrictions.js';
import {
  countChangedFiles,
  createIntegrationWorkspace,
  removeThreadWorkspace,
} from './threadWorkspace.js';
import type {
  LeadDeliveryConfirmationKey,
  LeadDeliveryInvalidationReason,
  LeadDeliverySignalReliability,
  LeadDeliveryState,
  LeadStateEvent,
  LeadWake,
  ProjectCommandGrant,
  ProjectCopiedProvenance,
  ProjectDowngradeProtection,
  ProjectRecord,
  ProjectRescue,
  ProjectRestriction,
  ProjectTask,
  ProjectWorker,
  ProjectWaiting,
  ProjectWake,
  PullRequestSeen,
  RestrictionActionOutcome,
  RestrictionKind,
  RestrictionScope,
  TrackedActionOutcome,
  TrustedUserSource,
  UntrustedSource,
  UserDecision,
  WakeRequest,
  WorkerRequest,
} from './types.js';
import { harnessNames } from '../providers/harnessNames.js';

/** How the first wake of a lead chat that takes over starts, which the chat reads as that (projectTranscript.tsx). */
export const NEW_LEAD = "You are the Project's lead now";
const STORED_WAKE_LIMIT = 5;
export const MAX_WAKE_MINUTES = 24 * 60;
export const WAKE_TOO_LATE =
  "Wakes can be at most 24 hours ahead. Set a later one when you're next woken.";
const INBOX_LIMIT = 100;
const COMMAND_GRANT_LIMIT = 8;

type WorkerAdmission = { state: 'working' } | { state: 'queued'; position: number };
type Gate = Extract<ProjectWaiting, { kind: 'gate' }>;
type Failure = Extract<ProjectWaiting, { kind: 'failure' }>;
type WorkerStep = Exclude<Gate['step'], WorkerRequest>;

const gateActions = {
  'merge-to-main': 'merge to main',
  deploy: 'deploy',
  delete: 'delete',
  spend: 'spend money',
  'send-outside': 'send a message outside the team',
  'change-goal': 'change the goal',
};

/** Who asks for which kind of step, out of a gate's text. The command after it can hold a secret. */
export function gateAsk(text: string): string {
  return /^.*? (?:wants to [a-z ]+|needs your approval)/.exec(text)?.[0] ?? 'A step needs approval';
}

type BoundWorkerAdmission = WorkerAdmission & {
  brief: string;
  settle: (outcome: 'accepted' | 'refused' | 'unknown') => Promise<void>;
};

interface WorkerLaunch {
  appSessionId?: string;
  ports?: string;
  workerId: string;
  title?: string;
  label: string;
  harness: ProviderKind;
  model: string;
  worktree?: string;
  branch?: string;
  baseCommit?: string;
  removeUnstartedWorktree?: () => Promise<void>;
  queuedLaunch?: ProjectWorker['queuedLaunch'];
  brief: Brief;
  baseVersion?: string;
  planVersion: string;
  expectedWorker?: ProjectWorker;
  /** The user's move tap restarts the worker on another harness. */
  moved?: boolean;
  checkCurrent: () => void;
}

interface WorkerEdit {
  worker: ProjectWorker;
  taskId: string;
  planVersion: string;
  checkCurrent: () => void;
}

interface HandoffEdit extends WorkerEdit {
  previous?: { content: string; version: string; updatedAt: number };
  content: string;
  status: Handoff['status'];
}

export interface NewProject {
  name: string;
  goal: string;
  cwd: string;
  lead: { provider: ProviderKind; modelId?: string };
}

export interface ProjectStorageDiagnostics {
  storageMode: ProjectStoreInspection['storageMode'];
  indexState: ProjectStoreInspection['indexState'];
  legacyState: ProjectStoreInspection['legacyState'];
  recoveredFromSnapshots: boolean;
  recoveryCutoffAt?: number;
  quarantinedProjects: readonly QuarantinedProject[];
  downgradeProtectedIds: readonly string[];
  downgradeBlockedLegacyOverrides: readonly string[];
  reconciliation: readonly ProjectReconciliationRow[];
}

export interface ProjectServiceInspection extends ProjectStoreInspection {
  hasPendingHandoffUndo: boolean;
  planStates: Record<string, 'absent' | 'valid' | 'invalid'>;
}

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

interface SynchronousRuleOverlay {
  ruleRevision: number;
  restrictions: ProjectRestriction[];
  decisions: UserDecision[];
  pendingMessageIds: Set<string>;
  saveFailedError?: string;
}

interface StagedRestrictionBatch {
  messageId: string;
  ruleRevision: number;
  restrictions: ProjectRestriction[];
  decision: UserDecision;
}

const ACTION_OUTCOME_LIMIT = 200;
const RECENT_STATE_EVENT_LIMIT = 100;

export class LeadStateUnconfirmedError extends Error {
  readonly code = 'LEAD_STATE_UNCONFIRMED';

  constructor(
    readonly projectId: string,
    readonly reason: string,
    readonly compactionSeq: number,
    readonly leadGeneration: number,
    readonly ruleRevision: number,
    message: string,
  ) {
    super(message);
    this.name = 'LeadStateUnconfirmedError';
  }
}

export interface LeadDeliveryConfirmationResult {
  accepted: boolean;
  reason?: string;
  confirmed?: LeadDeliveryConfirmationKey;
}

/**
 * Owns the Project records and folders and is the only writer of either.
 * Changes run one at a time, so a file version check and the write after it
 * cannot interleave with another change.
 */
export class ProjectService {
  private changing: Promise<unknown> = Promise.resolve();
  private checkingOut: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(projectId: string) => void>();
  private readonly startingIds = new Map<string, Set<string>>();
  private readonly autoFixSlots = new Map<string, string>();
  /** This process's worker starts by assignment; a pending start missing here was left by an earlier run. */
  private readonly starting = new Map<
    string,
    { status: 'starting' | 'accepted' | 'refused'; removeUnstartedWorktree?: () => Promise<void> }
  >();
  /** Wakes the lead was sent. One whose removal failed to save stays here, so it is never sent again. */
  private readonly sentWakes = new Set<string>();
  private readonly claimedWakeIds = new Map<string, Map<string, 'live' | 'retired'>>();
  /** Each Project's last wakes a lead turn took, which go back to the inbox if that turn fails. */
  private readonly leadBatches = new Map<string, { lead?: string; wakes: LeadWake[] }>();
  private readonly deliveredAnswers = new Set<string>();
  private readonly gateStops = new WeakMap<ProjectWorker, symbol>();
  private readonly gateDeliveries = new Map<Gate, AbortController>();
  /** Synchronous in-memory freeze overlay so trusted restrictions take effect before any async wait settles. */
  private readonly ruleOverlays = new Map<string, SynchronousRuleOverlay>();
  /** Synchronous in-memory delivery cursor overlay so compaction/invalidation gates writes immediately. */
  private readonly leadDeliveryOverlays = new Map<string, LeadDeliveryState>();
  /** Pending user message IDs included in the currently unconfirmed packet, marked delivered only on exact confirm. */
  private readonly pendingDeliveredUserMessageIds = new Map<string, string[]>();
  /** Immediate audit outcomes (including blocked calls during unsaved holds) before persistence finishes. */
  private readonly liveActionOutcomes = new Map<string, TrackedActionOutcome[]>();
  /** The Project of every session in `records`, read once per save since a list asks for each chat. */
  private owners?: { records: ProjectRecord[]; bySession: Map<string, ProjectRecord> };

  private constructor(
    private readonly store: ProjectStore,
    private readonly folder: ProjectFolder,
    private records: ProjectRecord[],
    private readonly published: (projects: ProjectView[]) => void,
    private readonly now: () => number,
    private readonly quarantined: readonly QuarantinedProject[],
    private readonly diagnostics: ProjectStorageDiagnostics,
  ) {}

  /** Pure read-only inspection of Projects storage without writing, repairing, or migrating. */
  static async inspectReadOnly(
    root: string,
    now: () => number = () => Date.now(),
  ): Promise<ProjectServiceInspection> {
    const store = new ProjectStore(join(root, 'records.json'), { now });
    const folder = new ProjectFolder(root);
    const inspection = await store.inspectReadOnly();
    let hasPendingHandoffUndo = false;
    try {
      hasPendingHandoffUndo = (await store.loadHandoffUndo()) !== undefined;
    } catch {
      hasPendingHandoffUndo = true;
    }
    const planStates: Record<string, 'absent' | 'valid' | 'invalid'> = {};
    for (const record of inspection.records) {
      const planFile = await folder.readIfPresent(record.id, 'PLAN.md').catch(() => undefined);
      if (!planFile) planStates[record.id] = 'absent';
      else planStates[record.id] = parsePlan(planFile.content).ok ? 'valid' : 'invalid';
    }
    return {
      ...inspection,
      hasPendingHandoffUndo,
      planStates,
    };
  }

  /** `root` is `<profile>/projects`; `published` receives the list after every record change. */
  static async open(
    root: string,
    published: (projects: ProjectView[]) => void,
    now: () => number = () => Date.now(),
  ): Promise<ProjectService> {
    const store = new ProjectStore(join(root, 'records.json'), { now });
    let inspection = await store.loadWithReport();
    if (
      inspection.legacyState === 'valid' &&
      (inspection.storageMode === 'legacy-only' ||
        inspection.storageMode === 'migrating' ||
        inspection.indexState !== 'present') &&
      (inspection.records.length > 0 || inspection.quarantinedProjects.length > 0)
    ) {
      await store.migrateLegacy();
      inspection = await store.loadWithReport();
    }
    const records = inspection.records;
    const diagnostics: ProjectStorageDiagnostics = {
      storageMode: inspection.storageMode,
      indexState: inspection.indexState,
      legacyState: inspection.legacyState,
      recoveredFromSnapshots: inspection.recoveredFromSnapshots,
      ...(inspection.recoveryCutoffAt !== undefined
        ? { recoveryCutoffAt: inspection.recoveryCutoffAt }
        : {}),
      quarantinedProjects: inspection.quarantinedProjects,
      downgradeProtectedIds: inspection.downgradeProtectedIds,
      downgradeBlockedLegacyOverrides: inspection.downgradeBlockedLegacyOverrides,
      reconciliation: inspection.reconciliation,
    };
    const service = new ProjectService(
      store,
      new ProjectFolder(root),
      records,
      published,
      now,
      inspection.quarantinedProjects,
      diagnostics,
    );
    await service.recoverHandoff();
    let changed = false;
    for (const record of records) {
      const inbox = record.inbox.filter((wake) => !wake.nativeRequest);
      changed ||= inbox.length !== record.inbox.length;
      record.inbox = inbox;
      // Provider callbacks, like their wakes, do not survive a process restart.
      const waiting = record.waiting.filter(
        (item) => item.kind !== 'gate' || !('requestId' in item.step),
      );
      const restored = reconcileWaiting({ ...record, waiting }, now());
      changed ||=
        restored.waiting.length !== record.waiting.length ||
        restored.tasks.some((task, i) => task !== record.tasks[i]);
      record.waiting = restored.waiting;
      record.tasks = restored.tasks;
      // Cold start: invalidate any previously tracked lead delivery cursor until fresh state is delivered & confirmed.
      if (record.leadDelivery && record.leadDelivery.invalidatedReason !== 'cold-start') {
        const nextDelivery: LeadDeliveryState = {
          ...record.leadDelivery,
          invalidatedReason: 'cold-start',
          deliveredUserMessageIds: [],
          updatedAt: now(),
        };
        delete nextDelivery.pendingKey;
        delete nextDelivery.pendingFitHardRestrictions;
        record.leadDelivery = nextDelivery;
        changed = true;
      }
      // PLAN.md may have committed just before a crash, ahead of records.json.
      try {
        const plan = await service.savedPlan(record.id);
        if (plan) {
          const tasks = reconcileTasks(record, plan);
          changed ||=
            tasks.length !== record.tasks.length ||
            tasks.some((task, i) => task !== record.tasks[i]);
          record.tasks = tasks;
        }
        const lead = renderLead(record, plan);
        if ((await service.folder.readIfPresent(record.id, 'LEAD.md'))?.content !== lead)
          await service.folder.put(record.id, 'LEAD.md', lead);
      } catch (error) {
        console.warn('Could not refresh Project from PLAN.md:', error);
      }
    }
    if (changed) await store.save(records);
    return service;
  }

  quarantinedProjects(): readonly QuarantinedProject[] {
    return this.quarantined;
  }

  storageDiagnostics(): ProjectStorageDiagnostics {
    return this.diagnostics;
  }

  prepareDowngrade(): Promise<DowngradeReconciliationReport> {
    return this.store.prepareDowngrade();
  }

  setDowngradeProtection(
    projectId: string,
    protection: ProjectDowngradeProtection | undefined,
  ): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      const next: ProjectRecord = { ...record };
      if (protection) next.downgradeProtection = protection;
      else delete next.downgradeProtection;
      return this.view(await this.replace(next));
    });
  }

  effectiveRuleRevision(projectId: string): number {
    return this.effectiveRuleState(projectId).ruleRevision;
  }

  unsavedRestrictionHold(projectId: string): string | undefined {
    return this.ruleOverlays.get(projectId)?.saveFailedError;
  }

  activeRestrictions(projectId: string): ProjectRestriction[] {
    return this.effectiveRuleState(projectId).restrictions.filter(
      (entry) => entry.status === 'active' || entry.status === 'pending-clarification',
    );
  }

  allRestrictions(projectId: string): ProjectRestriction[] {
    return this.effectiveRuleState(projectId).restrictions;
  }

  userDecisions(projectId: string): UserDecision[] {
    return this.effectiveRuleState(projectId).decisions;
  }

  actionOutcomes(projectId: string): TrackedActionOutcome[] {
    const persisted = this.find(projectId)?.actionOutcomes ?? [];
    const live = this.liveActionOutcomes.get(projectId) ?? [];
    if (live.length === 0) return [...persisted];
    const seen = new Set(persisted.map((item) => item.id));
    return [...persisted, ...live.filter((item) => !seen.has(item.id))];
  }

  private effectiveRuleState(projectId: string): {
    ruleRevision: number;
    restrictions: ProjectRestriction[];
    decisions: UserDecision[];
    unsavedHoldError?: string;
  } {
    const record = this.find(projectId);
    const overlay = this.ruleOverlays.get(projectId);
    const baseRev = record?.ruleRevision ?? 0;
    const ruleRevision = overlay ? Math.max(baseRev, overlay.ruleRevision) : baseRev;
    const restrictions = [...(record?.restrictions ?? [])];
    if (overlay) {
      const known = new Set(restrictions.map((entry) => entry.id));
      for (const entry of overlay.restrictions) {
        if (!known.has(entry.id)) restrictions.push(entry);
      }
    }
    const decisions = [...(record?.userDecisions ?? [])];
    if (overlay) {
      const known = new Set(decisions.map((entry) => entry.id));
      for (const entry of overlay.decisions) {
        if (!known.has(entry.id)) decisions.push(entry);
      }
    }
    return {
      ruleRevision,
      restrictions,
      decisions,
      ...(overlay?.saveFailedError ? { unsavedHoldError: overlay.saveFailedError } : {}),
    };
  }

  /** Evaluates a controlled action synchronously against persisted + live synchronous restriction state. */
  evaluateAction(projectId: string, action: ControlledActionRequest): ActionRuleEvaluation {
    const state = this.effectiveRuleState(projectId);
    return evaluateActionAgainstRestrictions({
      projectId,
      ruleRevision: state.ruleRevision,
      restrictions: state.restrictions,
      unsavedHoldError: state.unsavedHoldError,
      action,
    });
  }

  /**
   * Synchronously enforces current restrictions before/after async prep, claim, and dispatch.
   * Records a `blocked` audit entry and throws `RestrictionViolationError` when refused.
   */
  assertActionAllowed(projectId: string, action: ControlledActionRequest): ActionRuleEvaluation {
    if (action.kind !== 'local_read') {
      this.assertLeadStateConfirmed(projectId, action.kind);
    }
    const evaluation = this.evaluateAction(projectId, action);
    if (!evaluation.allowed) {
      const reason = evaluation.reason ?? `Action "${action.kind}" blocked by active restriction.`;
      this.appendLiveActionOutcome(projectId, {
        id: randomUUID(),
        action: action.kind,
        ...(action.taskId ? { taskId: action.taskId } : {}),
        ...(action.workerId ? { workerId: action.workerId } : {}),
        ruleRevision: evaluation.ruleRevision,
        outcome: 'blocked',
        reason,
        at: this.now(),
      });
      throw new RestrictionViolationError(
        projectId,
        evaluation.ruleRevision,
        evaluation.blockingRestrictions.map((rule) => rule.id),
        action.kind,
        reason,
        evaluation.unsavedHold === true,
      );
    }
    return evaluation;
  }

  private appendLiveActionOutcome(projectId: string, outcome: TrackedActionOutcome): void {
    const list = this.liveActionOutcomes.get(projectId) ?? [];
    list.push(outcome);
    if (list.length > ACTION_OUTCOME_LIMIT) list.splice(0, list.length - ACTION_OUTCOME_LIMIT);
    this.liveActionOutcomes.set(projectId, list);
  }

  /** Persists an action outcome (`blocked`, `already-sent`, `unknown`, `unconfirmed-stop`). */
  async recordActionOutcome(
    projectId: string,
    input: {
      action: string;
      taskId?: string;
      workerId?: string;
      outcome: RestrictionActionOutcome;
      reason: string;
    },
  ): Promise<TrackedActionOutcome> {
    const entry: TrackedActionOutcome = {
      id: randomUUID(),
      action: input.action,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.workerId ? { workerId: input.workerId } : {}),
      ruleRevision: this.effectiveRuleRevision(projectId),
      outcome: input.outcome,
      reason: input.reason,
      at: this.now(),
    };
    this.appendLiveActionOutcome(projectId, entry);
    await this.change(async () => {
      const record = this.find(projectId);
      if (!record || this.ruleOverlays.get(projectId)?.saveFailedError) return;
      const merged = this.mergeActionOutcomes(record, projectId);
      await this.replace({ ...record, actionOutcomes: merged });
      this.liveActionOutcomes.delete(projectId);
    }).catch(() => undefined);
    return entry;
  }

  private mergeActionOutcomes(record: ProjectRecord, projectId: string): TrackedActionOutcome[] {
    const persisted = record.actionOutcomes ?? [];
    const live = this.liveActionOutcomes.get(projectId) ?? [];
    if (live.length === 0) return persisted;
    const seen = new Set(persisted.map((item) => item.id));
    const combined = [...persisted, ...live.filter((item) => !seen.has(item.id))];
    return combined.slice(-ACTION_OUTCOME_LIMIT);
  }

  /**
   * Executes a controlled side-effecting/external action with zero async gap between
   * the final synchronous restriction check and dispatch, tracking blocked / already-sent /
   * unknown / unconfirmed-stop distinctly.
   */
  async executeControlledAction<T>(
    projectId: string,
    action: ControlledActionRequest,
    dispatch: () => Promise<{
      status: 'sent' | 'unknown' | 'unconfirmed-stop';
      detail?: string;
      value?: T;
    }>,
  ): Promise<{
    outcome: Exclude<RestrictionActionOutcome, 'blocked'>;
    ruleRevision: number;
    value?: T;
  }> {
    const check = this.assertActionAllowed(projectId, action);
    const result = await dispatch();
    const outcome: Exclude<RestrictionActionOutcome, 'blocked'> =
      result.status === 'sent' ? 'already-sent' : result.status;
    await this.recordActionOutcome(projectId, {
      action: action.kind,
      taskId: action.taskId,
      workerId: action.workerId,
      outcome,
      reason: result.detail ?? `Controlled action ${action.kind} finished with status ${outcome}.`,
    });
    return {
      outcome,
      ruleRevision: check.ruleRevision,
      ...(result.value !== undefined ? { value: result.value } : {}),
    };
  }

  /** Refuses any authorization expansion or restriction change coming from an untrusted source. */
  rejectUntrustedAuthorization(
    _projectId: string,
    source: UntrustedSource,
    detail: string,
  ): never {
    throw new UntrustedAuthorizationError(
      source,
      `Refused authorization/rule change from untrusted source "${source}": ${detail}`,
    );
  }

  leadDeliveryState(projectId: string): LeadDeliveryState | undefined {
    const overlay = this.leadDeliveryOverlays.get(projectId);
    if (overlay) return overlay;
    return this.find(projectId)?.leadDelivery;
  }

  private baseLeadDelivery(record: Readonly<ProjectRecord>): LeadDeliveryState {
    const existing = this.leadDeliveryOverlays.get(record.id) ?? record.leadDelivery;
    if (existing) return existing;
    return {
      leadGeneration: record.earlierLeads?.length ?? 0,
      compactionSeq: 0,
      eventSeqHighWater: 0,
      taskRevision: 0,
      signalReliability: record.lead.provider === 'droid' ? 'reliable' : 'unreliable',
      deliveredUserMessageIds: [],
      recentEvents: [],
      updatedAt: this.now(),
    };
  }

  private appendDeliveryEvent(
    record: ProjectRecord,
    kind: LeadStateEvent['kind'],
    summary: string,
    messageId?: string,
    bumpTaskRevision = false,
  ): ProjectRecord {
    const state = record.leadDelivery;
    if (!state) return record;
    const seq = state.eventSeqHighWater + 1;
    const event: LeadStateEvent = {
      seq,
      kind,
      summary,
      ...(messageId ? { messageId } : {}),
      ruleRevision: Math.max(record.ruleRevision ?? 0, this.effectiveRuleRevision(record.id)),
      at: this.now(),
    };
    const nextState: LeadDeliveryState = {
      ...state,
      eventSeqHighWater: seq,
      taskRevision: state.taskRevision + (bumpTaskRevision ? 1 : 0),
      recentEvents: [...(state.recentEvents ?? []), event].slice(-RECENT_STATE_EVENT_LIMIT),
      updatedAt: this.now(),
    };
    return { ...record, leadDelivery: nextState };
  }

  /**
   * Checks whether the current lead has confirmed complete delivery of required state
   * for its current (recipientAppSessionId, leadGeneration, compactionSeq).
   */
  isLeadStateConfirmed(
    projectId: string,
    recipientAppSessionId?: string,
  ): { confirmed: boolean; reason?: string; state?: LeadDeliveryState } {
    const record = this.find(projectId);
    if (!record) return { confirmed: true };
    const state = this.leadDeliveryState(projectId);
    if (!state) return { confirmed: true };
    if (state.pendingFitHardRestrictions === false) {
      return { confirmed: false, reason: 'budget-exceeded', state };
    }
    if (state.invalidatedReason !== undefined) {
      return { confirmed: false, reason: state.invalidatedReason, state };
    }
    const confirmed = state.confirmed;
    if (!confirmed) {
      return { confirmed: false, reason: 'unconfirmed', state };
    }
    const expectedRecipient = recipientAppSessionId ?? record.lead.appSessionId;
    if (expectedRecipient && confirmed.recipientAppSessionId !== expectedRecipient) {
      return { confirmed: false, reason: 'recipient-mismatch', state };
    }
    if (confirmed.leadGeneration !== state.leadGeneration) {
      return { confirmed: false, reason: 'stale-lead-generation', state };
    }
    if (confirmed.compactionSeq !== state.compactionSeq) {
      return { confirmed: false, reason: 'stale-compaction-seq', state };
    }
    return { confirmed: true, state };
  }

  /** Blocks strong-delivery-dependent controlled writes until required lead state is confirmed. */
  assertLeadStateConfirmed(
    projectId: string,
    action: string,
    recipientAppSessionId?: string,
  ): void {
    const check = this.isLeadStateConfirmed(projectId, recipientAppSessionId);
    if (check.confirmed) return;
    const state = check.state;
    const reason = check.reason ?? 'unconfirmed';
    const compactionSeq = state?.compactionSeq ?? 0;
    const leadGeneration = state?.leadGeneration ?? 0;
    const ruleRevision = this.effectiveRuleRevision(projectId);
    const message = `Controlled action "${action}" blocked until lead confirms complete state delivery (reason=${reason}, compactionSeq=${String(compactionSeq)}, leadGeneration=${String(leadGeneration)}, ruleRevision=${String(ruleRevision)}). Read-only inspection, pause, and revocation remain allowed.`;
    this.appendLiveActionOutcome(projectId, {
      id: randomUUID(),
      action,
      ruleRevision,
      outcome: 'blocked',
      reason: message,
      at: this.now(),
    });
    throw new LeadStateUnconfirmedError(
      projectId,
      reason,
      compactionSeq,
      leadGeneration,
      ruleRevision,
      message,
    );
  }

  /**
   * Synchronously invalidates the lead delivery cursor (on compaction, cold start,
   * session-file loss, lead replacement, lost notification, or budget overflow) and persists it.
   */
  invalidateLeadDelivery(
    projectId: string,
    reason: LeadDeliveryInvalidationReason,
    options: {
      bumpCompactionSeq?: boolean;
      bumpLeadGeneration?: boolean;
      signalReliability?: LeadDeliverySignalReliability;
    } = {},
  ): Promise<LeadDeliveryState> {
    const record = this.find(projectId);
    if (!record || record.archivedAt !== undefined) {
      return Promise.reject(
        new Error(
          record
            ? 'This Project was archived. Nothing was changed.'
            : 'This Project was deleted. Nothing was changed.',
        ),
      );
    }
    const base = this.baseLeadDelivery(record);
    const bumpCompaction =
      options.bumpCompactionSeq ??
      (reason === 'compaction' || reason === 'session-file-lost' || reason === 'lost-notification');
    const bumpGeneration = options.bumpLeadGeneration ?? reason === 'lead-replaced';
    const now = this.now();
    const seq = base.eventSeqHighWater + 1;
    const event: LeadStateEvent = {
      seq,
      kind: reason === 'lead-replaced' ? 'lead-replaced' : 'compaction',
      summary: `Lead delivery cursor invalidated (${reason})`,
      ruleRevision: this.effectiveRuleRevision(projectId),
      at: now,
    };
    const nextState: LeadDeliveryState = {
      leadGeneration: base.leadGeneration + (bumpGeneration ? 1 : 0),
      compactionSeq: base.compactionSeq + (bumpCompaction ? 1 : 0),
      eventSeqHighWater: seq,
      taskRevision: base.taskRevision,
      invalidatedReason: reason,
      ...(base.confirmed ? { confirmed: base.confirmed } : {}),
      deliveredUserMessageIds: [],
      signalReliability: options.signalReliability ?? base.signalReliability,
      recentEvents: [...(base.recentEvents ?? []), event].slice(-RECENT_STATE_EVENT_LIMIT),
      updatedAt: now,
    };
    // Synchronous freeze before awaiting persistence so same-tick controlled writes are blocked at once.
    this.leadDeliveryOverlays.set(projectId, nextState);
    this.pendingDeliveredUserMessageIds.delete(projectId);

    return this.change(async () => {
      const latest = this.find(projectId);
      if (!latest || latest.archivedAt !== undefined) return nextState;
      const currentOverlay = this.leadDeliveryOverlays.get(projectId) ?? nextState;
      const saved = await this.replace({ ...latest, leadDelivery: currentOverlay });
      if (this.leadDeliveryOverlays.get(projectId) === currentOverlay) {
        this.leadDeliveryOverlays.delete(projectId);
      }
      return saved.leadDelivery ?? currentOverlay;
    });
  }

  /** Configures adapter compaction-signal reliability (`reliable` vs `unreliable` every-turn resend). */
  setLeadSignalReliability(
    projectId: string,
    reliability: LeadDeliverySignalReliability,
  ): Promise<LeadDeliveryState> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const base = this.baseLeadDelivery(record);
      const nextState: LeadDeliveryState = {
        ...base,
        signalReliability: reliability,
        updatedAt: this.now(),
      };
      this.leadDeliveryOverlays.set(projectId, nextState);
      const saved = await this.replace({ ...record, leadDelivery: nextState });
      if (this.leadDeliveryOverlays.get(projectId) === nextState) {
        this.leadDeliveryOverlays.delete(projectId);
      }
      return saved.leadDelivery ?? nextState;
    });
  }

  /**
   * Builds and stages the required full or incremental state delivery packet for the lead,
   * preserving active hard restrictions verbatim without truncation and recording `pendingKey`.
   */
  prepareLeadDeliveryPacket(
    projectId: string,
    options: {
      recipientAppSessionId?: string;
      messageId?: string;
      pendingUserMessages?: readonly { id: string; text: string; at: number }[];
      excludeInboxWakes?: boolean;
      maxBytes?: number;
      signalReliability?: LeadDeliverySignalReliability;
    } = {},
  ): Promise<LeadStatePacket> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const base = this.baseLeadDelivery(record);
      const rules = this.effectiveRuleState(projectId);
      const planFile = await this.folder.readIfPresent(projectId, 'PLAN.md');
      const parsedPlan = planFile ? parsePlan(planFile.content) : undefined;
      const recipientAppSessionId =
        options.recipientAppSessionId ?? record.lead.appSessionId ?? 'pending-lead';
      const signalReliability =
        options.signalReliability ??
        base.signalReliability ??
        (record.lead.provider === 'droid' ? 'reliable' : 'unreliable');
      const deliveredIds = new Set(base.deliveredUserMessageIds ?? []);

      // Collect pending user messages in chronological order without duplication.
      const userMessagesById = new Map<string, { id: string; text: string; at: number }>();
      for (const decision of rules.decisions) {
        if (!deliveredIds.has(decision.messageId)) {
          userMessagesById.set(decision.messageId, {
            id: decision.messageId,
            text: decision.verbatim,
            at: decision.createdAt,
          });
        }
      }
      const inboxMessageIds: string[] = [];
      for (const wake of record.inbox) {
        if (wake.kind === 'message') {
          inboxMessageIds.push(wake.id);
          if (!options.excludeInboxWakes && !deliveredIds.has(wake.id)) {
            userMessagesById.set(wake.id, { id: wake.id, text: wake.text, at: wake.at });
          }
        }
      }
      for (const msg of options.pendingUserMessages ?? []) {
        if (!deliveredIds.has(msg.id)) {
          userMessagesById.set(msg.id, msg);
        }
      }
      const orderedUserMessages = [...userMessagesById.values()].sort(
        (a, b) => a.at - b.at || a.id.localeCompare(b.id),
      );

      const confirmed = base.confirmed;
      const needsFull =
        signalReliability === 'unreliable' ||
        base.invalidatedReason !== undefined ||
        !confirmed ||
        confirmed.recipientAppSessionId !== recipientAppSessionId ||
        confirmed.leadGeneration !== base.leadGeneration ||
        confirmed.compactionSeq !== base.compactionSeq;
      const mode: 'full' | 'incremental' = needsFull ? 'full' : 'incremental';

      const eventSeqHighWater = Math.max(
        base.eventSeqHighWater,
        orderedUserMessages.length > 0 ? base.eventSeqHighWater + 1 : base.eventSeqHighWater,
      );
      const confirmationKey: LeadDeliveryConfirmationKey = {
        recipientAppSessionId,
        leadGeneration: base.leadGeneration,
        compactionSeq: base.compactionSeq,
        deliveredMessageId: options.messageId ?? randomUUID(),
        ruleRevision: rules.ruleRevision,
        eventSeqHighWater,
      };
      const deltaEvents =
        mode === 'incremental' && confirmed
          ? (base.recentEvents ?? []).filter((ev) => ev.seq > confirmed.eventSeqHighWater)
          : [];

      const packet = buildLeadStatePacket({
        record,
        restrictions: rules.restrictions,
        decisions: rules.decisions,
        plan: parsedPlan?.ok ? parsedPlan.value : undefined,
        planVersion: planFile?.version,
        taskRevision: base.taskRevision,
        mode,
        confirmationKey,
        pendingUserMessages: orderedUserMessages,
        deltaEvents,
        unsavedRestrictionHold: rules.unsavedHoldError,
        maxBytes: options.maxBytes,
      });

      const nextState: LeadDeliveryState = {
        ...base,
        eventSeqHighWater,
        signalReliability,
        pendingKey: confirmationKey,
        pendingFitHardRestrictions: packet.fitsHardRestrictions,
        ...(!packet.fitsHardRestrictions ? { invalidatedReason: 'budget-exceeded' as const } : {}),
        updatedAt: this.now(),
      };
      this.leadDeliveryOverlays.set(projectId, nextState);
      this.pendingDeliveredUserMessageIds.set(projectId, [
        ...new Set([...packet.includedUserMessageIds, ...inboxMessageIds]),
      ]);
      await this.replace({ ...record, leadDelivery: nextState });
      if (this.leadDeliveryOverlays.get(projectId) === nextState) {
        this.leadDeliveryOverlays.delete(projectId);
      }
      return packet;
    });
  }

  /**
   * Advances the lead delivery confirmation cursor ONLY when ALL 6 key fields match
   * the current pending delivery and hard restrictions fit within the packet budget.
   * Late old confirmations are rejected without advancing the cursor.
   */
  confirmLeadDelivery(
    projectId: string,
    key: LeadDeliveryConfirmationKey,
  ): Promise<LeadDeliveryConfirmationResult> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined) {
        return { accepted: false, reason: 'project-inactive' };
      }
      const state = this.leadDeliveryState(projectId);
      if (!state) return { accepted: false, reason: 'no-delivery-state' };
      if (!state.pendingKey) return { accepted: false, reason: 'no-pending-delivery' };
      if (state.pendingFitHardRestrictions === false) {
        return { accepted: false, reason: 'budget-exceeded' };
      }
      if (key.leadGeneration !== state.leadGeneration) {
        return { accepted: false, reason: 'stale-lead-generation' };
      }
      if (key.compactionSeq !== state.compactionSeq) {
        return { accepted: false, reason: 'stale-compaction-seq' };
      }
      if (key.recipientAppSessionId !== state.pendingKey.recipientAppSessionId) {
        return { accepted: false, reason: 'recipient-mismatch' };
      }
      if (record.lead.appSessionId && key.recipientAppSessionId !== record.lead.appSessionId) {
        return { accepted: false, reason: 'stale-recipient' };
      }
      if (key.deliveredMessageId !== state.pendingKey.deliveredMessageId) {
        return { accepted: false, reason: 'message-id-mismatch' };
      }
      if (key.ruleRevision !== this.effectiveRuleRevision(projectId)) {
        return { accepted: false, reason: 'stale-rule-revision' };
      }
      if (key.eventSeqHighWater !== state.pendingKey.eventSeqHighWater) {
        return { accepted: false, reason: 'stale-event-seq' };
      }

      const deliveredIds = [
        ...new Set([
          ...(state.deliveredUserMessageIds ?? []),
          ...(this.pendingDeliveredUserMessageIds.get(projectId) ?? []),
        ]),
      ];
      const nextState: LeadDeliveryState = {
        leadGeneration: state.leadGeneration,
        compactionSeq: state.compactionSeq,
        eventSeqHighWater: Math.max(state.eventSeqHighWater, key.eventSeqHighWater),
        taskRevision: state.taskRevision,
        confirmed: { ...key },
        deliveredUserMessageIds: deliveredIds,
        ...(state.signalReliability ? { signalReliability: state.signalReliability } : {}),
        ...(state.recentEvents ? { recentEvents: state.recentEvents } : {}),
        updatedAt: this.now(),
      };
      this.leadDeliveryOverlays.set(projectId, nextState);
      this.pendingDeliveredUserMessageIds.delete(projectId);
      await this.replace({ ...record, leadDelivery: nextState });
      if (this.leadDeliveryOverlays.get(projectId) === nextState) {
        this.leadDeliveryOverlays.delete(projectId);
      }
      return { accepted: true, confirmed: nextState.confirmed };
    });
  }

  /**
   * Explicitly rejects non-delivery signals (unrelated tool returns, model self-claims like
   * "我已记住", or stale receipts) without ever advancing the delivery cursor.
   */
  rejectNonDeliveryConfirmation(
    _projectId: string,
    source: 'tool-return' | 'model-self-claim' | 'stale-receipt',
    detail: string,
  ): LeadDeliveryConfirmationResult {
    return {
      accepted: false,
      reason: `ignored-${source}: ${detail}`,
    };
  }

  /**
   * Synchronously stages trusted restrictions in the overlay BEFORE any async wait,
   * immediately freezing affected capabilities and aborting incompatible in-flight gate approvals.
   */
  private stageTrustedRestriction(
    projectId: string,
    input: TrustedUserMessageInput,
  ): { messageId: string; deduplicated: boolean; batch?: StagedRestrictionBatch } {
    if (!isTrustedUserSource(input.source)) {
      throw new UntrustedAuthorizationError(
        String(input.source),
        `Source "${String(input.source)}" is not a trusted user input channel.`,
      );
    }
    const record = this.find(projectId);
    if (!record || record.archivedAt !== undefined) {
      throw new Error(
        record
          ? 'This Project was archived. Nothing was changed.'
          : 'This Project was deleted. Nothing was changed.',
      );
    }
    const messageId = input.messageId ?? randomUUID();
    const existingOverlay = this.ruleOverlays.get(projectId);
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

    if (detected.length === 0) {
      return { messageId, deduplicated: false };
    }

    const now = this.now();
    const state = this.effectiveRuleState(projectId);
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
    const decisionStatus = restrictions.some((entry) => entry.status === 'pending-clarification')
      ? 'pending-clarification'
      : 'active';
    const decision: UserDecision = {
      id: randomUUID(),
      verbatim: input.text,
      messageId,
      source: input.source,
      scope: defaultScope,
      kind: 'restriction',
      ruleRevision: nextRevision,
      status: decisionStatus,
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
    this.ruleOverlays.set(projectId, overlay);

    // Immediately abort any pending gate deliveries that now violate the new restriction.
    for (const [gate, controller] of this.gateDeliveries) {
      if (record.waiting.includes(gate)) {
        const check = this.evaluateAction(projectId, gateControlledAction(gate));
        if (!check.allowed) controller.abort();
      }
    }

    return {
      messageId,
      deduplicated: false,
      batch: { messageId, ruleRevision: nextRevision, restrictions, decision },
    };
  }

  private applyStagedBatchToRecord(
    record: ProjectRecord,
    batch: StagedRestrictionBatch,
  ): ProjectRecord {
    const existingDecisions = record.userDecisions ?? [];
    if (existingDecisions.some((entry) => entry.messageId === batch.messageId)) {
      return record;
    }
    const restrictions = [...(record.restrictions ?? []), ...batch.restrictions];
    const userDecisions = [...existingDecisions, batch.decision];
    const ruleRevision = Math.max(record.ruleRevision ?? 0, batch.ruleRevision);
    const now = this.now();
    // Invalidate existing worker commandGrants that violate the newly active restrictions.
    const tasks = mapWorkers(record.tasks, (worker) => {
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
      actionOutcomes: this.mergeActionOutcomes(record, record.id),
    };
    if (downgradeProtection) next.downgradeProtection = downgradeProtection;
    else delete next.downgradeProtection;
    return this.appendDeliveryEvent(
      next,
      'restriction',
      `Restriction rev ${String(ruleRevision)}: ${batch.decision.verbatim}`,
      batch.messageId,
    );
  }

  private settleStagedOverlay(
    projectId: string,
    batch: StagedRestrictionBatch,
    error?: unknown,
  ): void {
    const overlay = this.ruleOverlays.get(projectId);
    if (!overlay) return;
    if (error !== undefined) {
      // Keep the restriction frozen in memory until persistence succeeds.
      overlay.saveFailedError = error instanceof Error ? error.message : String(error);
      return;
    }
    const persistedIds = new Set(batch.restrictions.map((entry) => entry.id));
    overlay.restrictions = overlay.restrictions.filter((entry) => !persistedIds.has(entry.id));
    overlay.decisions = overlay.decisions.filter((entry) => entry.id !== batch.decision.id);
    overlay.pendingMessageIds.delete(batch.messageId);
    if (overlay.restrictions.length === 0 && overlay.decisions.length === 0) {
      this.ruleOverlays.delete(projectId);
    } else {
      delete overlay.saveFailedError;
    }
  }

  /**
   * Ingests a trusted user message (from project.create, project.message, project.answer,
   * open-chat session.send, or structured restriction entry). Synchronously freezes affected
   * capabilities before awaiting persistence; keeps the pause active if saving fails.
   */
  ingestTrustedUserMessage(
    projectId: string,
    input: TrustedUserMessageInput,
  ): Promise<TrustedUserMessageResult> {
    const staged = this.stageTrustedRestriction(projectId, input);
    if (staged.deduplicated || !staged.batch) {
      return Promise.resolve({
        messageId: staged.messageId,
        ruleRevision: this.effectiveRuleRevision(projectId),
        addedRestrictions: [],
        deduplicated: staged.deduplicated,
      });
    }
    const batch = staged.batch;
    return this.change(async () => {
      try {
        const record = this.leadRecord(projectId);
        const next = this.applyStagedBatchToRecord(record, batch);
        const saved = await this.replace(next);
        this.liveActionOutcomes.delete(projectId);
        await this.writeLead(saved);
        this.settleStagedOverlay(projectId, batch);
        return {
          messageId: batch.messageId,
          ruleRevision: saved.ruleRevision ?? batch.ruleRevision,
          addedRestrictions: batch.restrictions,
          decision: batch.decision,
          deduplicated: false,
        };
      } catch (error) {
        this.settleStagedOverlay(projectId, batch, error);
        throw new RestrictionPersistenceError(
          projectId,
          batch.ruleRevision,
          `Restriction "${input.text}" could not be saved (${error instanceof Error ? error.message : String(error)}). Affected capabilities remain paused until saved.`,
          error,
        );
      }
    });
  }

  /** Retries saving any restrictions held in memory after a previous disk save failure. */
  retryPendingRestrictionSave(projectId: string): Promise<{ saved: boolean; ruleRevision: number }> {
    return this.change(async () => {
      const overlay = this.ruleOverlays.get(projectId);
      if (!overlay) {
        return { saved: true, ruleRevision: this.effectiveRuleRevision(projectId) };
      }
      const record = this.leadRecord(projectId);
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
        this.now(),
      );
      const next: ProjectRecord = {
        ...record,
        ruleRevision,
        restrictions,
        userDecisions,
        actionOutcomes: this.mergeActionOutcomes(record, projectId),
      };
      if (downgradeProtection) next.downgradeProtection = downgradeProtection;
      else delete next.downgradeProtection;
      const saved = await this.replace(next);
      this.ruleOverlays.delete(projectId);
      this.liveActionOutcomes.delete(projectId);
      await this.writeLead(saved);
      return { saved: true, ruleRevision: saved.ruleRevision ?? ruleRevision };
    });
  }

  /** Resolves a `pending-clarification` restriction using trusted user confirmation. */
  clarifyRestriction(
    projectId: string,
    restrictionId: string,
    input: {
      decision: 'confirm-block' | 'narrow' | 'revoke';
      source: TrustedUserSource;
      verbatim: string;
      messageId?: string;
      narrowedKinds?: readonly Exclude<RestrictionKind, 'ambiguous-restriction'>[];
    },
  ): Promise<{ ruleRevision: number; restrictions: ProjectRestriction[] }> {
    if (!isTrustedUserSource(input.source)) {
      throw new UntrustedAuthorizationError(
        String(input.source),
        `Untrusted source "${String(input.source)}" cannot clarify or change restrictions.`,
      );
    }
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const current = (record.restrictions ?? []).find((entry) => entry.id === restrictionId);
      if (!current) throw new Error(`Restriction ${restrictionId} was not found.`);
      const now = this.now();
      const nextRevision = Math.max(record.ruleRevision ?? 0, this.effectiveRuleRevision(projectId)) + 1;
      const messageId = input.messageId ?? randomUUID();
      const added: ProjectRestriction[] = [];

      const updated = (record.restrictions ?? []).map((entry): ProjectRestriction => {
        if (entry.id !== restrictionId) return entry;
        if (input.decision === 'confirm-block') {
          return { ...entry, status: 'active', ruleRevision: nextRevision, updatedAt: now };
        }
        if (input.decision === 'revoke') {
          return { ...entry, status: 'revoked', updatedAt: now };
        }
        return { ...entry, status: 'superseded', updatedAt: now };
      });

      if (input.decision === 'narrow') {
        for (const kind of input.narrowedKinds ?? []) {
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
      const next: ProjectRecord = this.appendDeliveryEvent(
        {
          ...record,
          ruleRevision: nextRevision,
          restrictions,
          userDecisions: [...(record.userDecisions ?? []), decision],
        },
        'decision',
        `Decision (${decision.kind}, rev ${String(nextRevision)}): ${decision.verbatim}`,
        decision.messageId,
      );
      if (downgradeProtection) next.downgradeProtection = downgradeProtection;
      else delete next.downgradeProtection;
      const saved = await this.replace(next);
      await this.writeLead(saved);
      return { ruleRevision: nextRevision, restrictions: saved.restrictions ?? [] };
    });
  }

  /** Explicitly revokes an active restriction ONLY from a trusted user source. */
  revokeRestriction(
    projectId: string,
    restrictionId: string,
    input: { source: TrustedUserSource; verbatim: string; messageId?: string },
  ): Promise<{ ruleRevision: number }> {
    return this.clarifyRestriction(projectId, restrictionId, {
      decision: 'revoke',
      source: input.source,
      verbatim: input.verbatim,
      messageId: input.messageId,
    }).then(({ ruleRevision }) => ({ ruleRevision }));
  }

  /** Enforces strict cross-project boundaries for files, attachments, caches, waiting items, backups, and search. */
  async assertResourceAccess(projectId: string, request: ProjectResourceAccessInput): Promise<void> {
    const actor = this.record(projectId);
    const allowedRoots = [
      this.folder.folder(actor.id),
      actor.cwd,
      ...workersOf(actor.tasks).flatMap(({ worktree }) => worktree ?? []),
    ];
    const otherProjectRoots = new Map<string, readonly string[]>();
    for (const other of this.records) {
      if (other.id === actor.id) continue;
      const roots = [
        this.folder.folder(other.id),
        ...workersOf(other.tasks).flatMap(({ worktree }) => worktree ?? []),
      ];
      if (other.cwd !== actor.cwd && !isPathInside(other.cwd, actor.cwd)) {
        roots.push(other.cwd);
      }
      otherProjectRoots.set(other.id, roots);
    }
    for (const item of this.quarantined) {
      if (item.projectId && item.projectId !== actor.id && !otherProjectRoots.has(item.projectId)) {
        try {
          otherProjectRoots.set(item.projectId, [this.folder.folder(item.projectId)]);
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
      for (const worker of task.workers) {
        if (worker.appSessionId) sessionIds.add(worker.appSessionId);
      }
    }
    const scope: ProjectScopeContext = {
      projectId: actor.id,
      allowedRoots,
      otherProjectRoots,
      waitingIds,
      sessionIds,
    };
    await assertProjectResourceAccess(scope, request);
  }

  /**
   * Explicitly copies a file from `sourceProjectId` into `targetProjectId` as a
   * read-only provenance-tagged note (`notes/<targetSlug>.md`).
   * Never copies or inherits permissions, command grants, or approvals from the source Project.
   */
  copyReadOnlyFromProject(
    sourceProjectId: string,
    sourcePath: string,
    targetProjectId: string,
    targetSlug: string,
    options: { explicitlySelectedByUser: boolean },
  ): Promise<ProjectCopiedProvenance> {
    return this.change(async () => {
      if (!options.explicitlySelectedByUser) {
        throw new CrossProjectAccessError(
          targetProjectId,
          'file',
          `Implicit cross-project copy from ${sourceProjectId} to ${targetProjectId} is refused; explicit user selection is required.`,
          sourceProjectId,
        );
      }
      if (sourceProjectId === targetProjectId) {
        throw new Error('Source and target Projects must differ for a cross-project copy.');
      }
      this.record(sourceProjectId);
      const target = this.leadRecord(targetProjectId);
      const sourceFile = await this.folder.read(sourceProjectId, sourcePath);
      const targetPath = `notes/${targetSlug}.md`;
      const copiedAt = this.now();
      const baseProvenance = {
        sourceProjectId,
        sourcePath,
        sourceVersion: sourceFile.version,
        copiedAt,
        readOnly: true as const,
        inheritedPermissions: [] as [],
      };
      const wrapped = formatProvenanceCopy(sourceFile.content, baseProvenance);
      const targetVersion = await this.folder.write(targetProjectId, targetPath, wrapped);
      const provenance: ProjectCopiedProvenance = {
        ...baseProvenance,
        targetPath,
        targetVersion,
      };
      try {
        await this.replace({
          ...target,
          copiedProvenance: [...(target.copiedProvenance ?? []), provenance],
        });
      } catch (error) {
        await this.folder.restore(targetProjectId, targetPath, undefined);
        throw error;
      }
      return provenance;
    });
  }

  private view(record: ProjectRecord): ProjectView {
    return view(record, this.folder.folder(record.id));
  }

  list(): ProjectView[] {
    return this.records.map((record) => this.view(record));
  }

  /** Where the Projects not archived work: in their own checkout and their workers' worktrees. */
  folders(): string[] {
    return this.records.flatMap(({ archivedAt, cwd, tasks }) =>
      archivedAt === undefined
        ? [cwd, ...workersOf(tasks).flatMap(({ worktree }) => worktree ?? [])]
        : [],
    );
  }

  /** The record as last saved; a change replaces it, so a held copy never changes under the reader. */
  find(projectId: string): Readonly<ProjectRecord> | undefined {
    return this.records.find((record) => record.id === projectId);
  }

  /** Calls `listener` with a Project's id after each saved change to it, including its creation and deletion. */
  onChange(listener: (projectId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasSession(appSessionId: string): boolean {
    return this.projectForSession(appSessionId) !== undefined;
  }

  /** The Project whose lead, worker or rescue this session is; the Library files its work under it. */
  projectForSession(appSessionId: string): { id: string; title: string } | undefined {
    if (this.owners?.records !== this.records)
      this.owners = { records: this.records, bySession: sessionOwners(this.records) };
    const record = this.owners.bySession.get(appSessionId);
    return record && { id: record.id, title: record.name };
  }

  read(projectId: string): ProjectView {
    return this.view(this.record(projectId));
  }

  leadRecord(projectId: string): Readonly<ProjectRecord> {
    const record = this.find(projectId);
    if (!record) throw new Error('This Project was deleted. Nothing was changed.');
    if (record.archivedAt !== undefined)
      throw new Error('This Project was archived. Nothing was changed.');
    return record;
  }

  /**
   * Records the lead's session. `opened` is the lead the session was opened
   * for, so two starts cannot both bind and a harness the user changed in the
   * meantime is not bound.
   */
  bindLead(
    projectId: string,
    appSessionId: string,
    opened: ProjectLead,
    isCurrent?: () => boolean,
  ): Promise<void> {
    return this.change(async () => {
      const checkCurrent = () => {
        if (isCurrent && !isCurrent())
          throw new Error('This wake was withdrawn before the lead started.');
      };
      checkCurrent();
      const record = this.leadRecord(projectId);
      const { lead } = record;
      if (
        lead.appSessionId !== opened.appSessionId ||
        lead.provider !== opened.provider ||
        lead.modelId !== opened.modelId
      )
        throw new Error("This Project's lead changed while its chat was starting.");
      let nextRecord = withLead(record, { ...record.lead, appSessionId });
      const delivery = this.leadDeliveryState(projectId);
      if (delivery?.pendingKey?.recipientAppSessionId === 'pending-lead') {
        const updatedDelivery: LeadDeliveryState = {
          ...delivery,
          pendingKey: { ...delivery.pendingKey, recipientAppSessionId: appSessionId },
          updatedAt: this.now(),
        };
        this.leadDeliveryOverlays.set(projectId, updatedDelivery);
        nextRecord = { ...nextRecord, leadDelivery: updatedDelivery };
      }
      const saved = await this.replace(nextRecord, checkCurrent);
      if (saved.leadDelivery && this.leadDeliveryOverlays.get(projectId) === nextRecord.leadDelivery) {
        this.leadDeliveryOverlays.delete(projectId);
      }
      await this.writeLeadAfter(saved);
    });
  }

  readPlan(projectId: string) {
    this.leadRecord(projectId);
    return this.folder.readIfPresent(projectId, 'PLAN.md');
  }

  /** PLAN.md as the Project view shows it: null before the lead's first plan. */
  async plan(projectId: string): Promise<ProjectPlan | null> {
    this.record(projectId);
    const file = await this.folder.readIfPresent(projectId, 'PLAN.md');
    if (!file) return null;
    const parsed = parsePlan(file.content);
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    return parsed.value;
  }

  /**
   * In a Git repository the Project works on its own integration branch, in a
   * worktree cut for it. `requireCurrent` is asked right before it is saved.
   */
  async create(input: NewProject, requireCurrent?: () => void): Promise<ProjectView> {
    const name = input.name.trim();
    if (!name) throw new Error('A Project needs a name.');
    if (!input.goal.trim()) throw new Error('A Project needs a goal.');
    if (!isAbsolute(input.cwd) || !(await isDirectory(input.cwd)))
      throw new Error(`${input.cwd} is not a folder on this computer.`);
    // One at a time, so two creates never pick the same branch, but outside the
    // change queue: a large checkout must not hold up the other Projects.
    const checkout = this.checkingOut.then(() => createIntegrationWorkspace(input.cwd, name));
    this.checkingOut = checkout.catch(() => undefined);
    const integration = await checkout.catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not create the Project's integration branch and worktree: ${reason}`);
    });
    return this.change(async () => {
      const time = this.now();
      const id = randomUUID();
      const detectedGoalRules = extractRestrictionsFromUserText(input.goal);
      const goalMessageId = `goal:${id}`;
      const goalRestrictions: ProjectRestriction[] = detectedGoalRules.map((entry) => ({
        id: randomUUID(),
        verbatim: input.goal,
        messageId: goalMessageId,
        source: 'project.create',
        scope: 'project',
        kind: entry.kind,
        ruleRevision: 1,
        status: entry.status,
        ...(entry.clarificationPrompt ? { clarificationPrompt: entry.clarificationPrompt } : {}),
        createdAt: time,
        updatedAt: time,
      }));
      const goalDecisions: UserDecision[] = goalRestrictions.length
        ? [
            {
              id: randomUUID(),
              verbatim: input.goal,
              messageId: goalMessageId,
              source: 'project.create',
              scope: 'project',
              kind: 'restriction',
              ruleRevision: 1,
              status: goalRestrictions.some((entry) => entry.status === 'pending-clarification')
                ? 'pending-clarification'
                : 'active',
              restrictionIds: goalRestrictions.map((entry) => entry.id),
              createdAt: time,
              updatedAt: time,
            },
          ]
        : [];
      const downgradeProtection = goalRestrictions.length
        ? syncDowngradeProtection(undefined, goalRestrictions, 1, time)
        : undefined;
      const record: ProjectRecord = {
        id,
        name,
        goal: input.goal,
        cwd: integration?.folder ?? input.cwd,
        ...(integration && { integrationBranch: integration.branch }),
        lead: input.lead,
        tasks: [],
        wakes: [],
        inbox: [],
        waiting: [],
        ...(goalRestrictions.length
          ? {
              ruleRevision: 1,
              restrictions: goalRestrictions,
              userDecisions: goalDecisions,
            }
          : {}),
        ...(downgradeProtection ? { downgradeProtection } : {}),
        createdAt: time,
        updatedAt: time,
      };
      try {
        await this.folder.put(
          record.id,
          'TEAM.md',
          renderTeam({ rules: [], decisions: [], routing: [] }),
        );
        await this.folder.put(record.id, 'LEAD.md', renderLead(record, undefined));
        await this.save([record, ...this.records], record.id, requireCurrent);
      } catch (error) {
        if (integration) await removeThreadWorkspace(input.cwd, integration).catch(() => undefined);
        await this.folder.remove(record.id);
        throw error;
      }
      return this.view(record);
    });
  }

  rename(projectId: string, name: string): Promise<ProjectView> {
    return this.change(async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('A Project needs a name.');
      const record = await this.replace({ ...this.record(projectId), name: trimmed });
      await this.writeLead(record);
      return this.view(record);
    });
  }

  /**
   * A different harness or model leads from a new chat. One that takes over
   * from a lead's chat starts at once, below it in the Project's conversation.
   */
  setLead(projectId: string, lead: NewProject['lead']): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (record.lead.provider === lead.provider && record.lead.modelId === lead.modelId)
        return this.view(record);
      let next = withLead(withoutLeadFailure(record), lead);
      if (record.leadDelivery || record.lead.appSessionId) {
        const base = this.baseLeadDelivery(record);
        const now = this.now();
        const seq = base.eventSeqHighWater + 1;
        const nextDelivery: LeadDeliveryState = {
          leadGeneration: base.leadGeneration + 1,
          compactionSeq: base.compactionSeq,
          eventSeqHighWater: seq,
          taskRevision: base.taskRevision,
          invalidatedReason: 'lead-replaced',
          ...(base.confirmed ? { confirmed: base.confirmed } : {}),
          deliveredUserMessageIds: [],
          signalReliability: lead.provider === 'droid' ? 'reliable' : 'unreliable',
          recentEvents: [
            ...(base.recentEvents ?? []),
            {
              seq,
              kind: 'lead-replaced' as const,
              summary: `Lead replaced (${lead.provider})`,
              ruleRevision: this.effectiveRuleRevision(projectId),
              at: now,
            },
          ].slice(-RECENT_STATE_EVENT_LIMIT),
          updatedAt: now,
        };
        this.leadDeliveryOverlays.set(projectId, nextDelivery);
        next = { ...next, leadDelivery: nextDelivery };
      }
      if (record.lead.appSessionId && record.archivedAt === undefined)
        next = this.takenOver(
          next,
          `${NEW_LEAD}: the user moved the lead to you from another chat, which has stopped. Carry on from LEAD.md, TEAM.md and PLAN.md above.`,
        );
      const saved = await this.replace(next);
      this.leadDeliveryOverlays.delete(projectId);
      return this.view(await this.writeLeadAfter(saved));
    });
  }

  /** The lead's chat moved to another model and stays the lead. */
  setLeadModel(projectId: string, appSessionId: string, modelId: string): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (record.lead.appSessionId !== appSessionId)
        throw new Error("This Project's lead changed meanwhile. Pick the model again.");
      const lead = { ...record.lead, modelId };
      return this.view(
        await this.writeLeadAfter(await this.replace({ ...withoutLeadFailure(record), lead })),
      );
    });
  }

  archive(projectId: string, archived: boolean): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      const next = { ...(archived ? withoutLeadFailure(record) : record) };
      if (archived) {
        next.archivedAt = this.now();
        // An archived Project wakes no one.
        next.wakes = [];
        next.inbox = [];
        next.tasks = mapWorkers(next.tasks, (task) => {
          const { pendingQuestion, ...rest } = task;
          return pendingQuestion ? rest : task;
        });
      } else delete next.archivedAt;
      const saved = await this.replace(next);
      if (archived) this.claimedWakeIds.delete(projectId);
      return this.view(await this.writeLeadAfter(saved));
    });
  }

  /**
   * Removes the record and its folder. Its chats start as ordinary chats from
   * then on, but on every harness a chat keeps the tool set it started with,
   * so a worker chat stays out of the Chats list.
   */
  delete(projectId: string): Promise<void> {
    return this.change(async () => {
      this.record(projectId);
      await this.save(
        this.records.filter((record) => record.id !== projectId),
        projectId,
      );
      this.claimedWakeIds.delete(projectId);
      await this.folder.remove(projectId);
    });
  }

  files(projectId: string): Promise<ProjectFileEntry[]> {
    this.record(projectId);
    return this.change(() => this.folder.list(projectId));
  }

  readFile(projectId: string, path: string): Promise<{ content: string; version: string }> {
    this.record(projectId);
    return this.change(() => this.folder.read(projectId, path));
  }

  writeFile(
    projectId: string,
    path: string,
    content: string,
    baseVersion?: string,
  ): Promise<string> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (record.copiedProvenance?.some((entry) => entry.targetPath === path && entry.readOnly)) {
        throw new CrossProjectAccessError(
          projectId,
          'file',
          `${path} is a read-only copy from another Project and cannot be modified.`,
        );
      }
      if (path !== 'PLAN.md') {
        const mirror = await this.taskFileMirror(record, path);
        if (!mirror) return this.folder.write(projectId, path, content, baseVersion);
        const previous = await this.folder.readIfPresent(projectId, path);
        const modifiedAt = previous && (await this.folder.modifiedAt(projectId, path));
        const version = await this.folder.write(projectId, path, content, baseVersion);
        try {
          await this.folder.write(projectId, mirror.path, content, mirror.version);
        } catch (error) {
          await this.folder.restore(projectId, path, previous?.content, modifiedAt);
          throw error;
        }
        return version;
      }
      const previous = await this.folder.readIfPresent(projectId, path);
      return (await this.writePlan(record, content, previous?.content, baseVersion)).version;
    });
  }

  private async taskFileMirror(record: ProjectRecord, path: string) {
    const match = /^tasks\/(T[1-9]\d*)\/(?:workers\/(W[1-9]\d*)\/)?((?:BRIEF|HANDOFF)\.md)$/.exec(
      path,
    );
    if (!match) return;
    const [, taskId, workerId, name] = match;
    const task = record.tasks.find((t) => t.id === taskId);
    const owner = name === 'BRIEF.md' ? task?.briefFrom : task?.handoffFrom;
    if (!owner || !task?.workers.some((w) => w.id === owner)) return;
    if (workerId && workerId !== owner) return;
    if (name === 'HANDOFF.md') await this.recoverHandoff();
    const mirror = workerId ? `tasks/${taskId}/${name}` : `${workerFolder(taskId, owner)}/${name}`;
    return { path: mirror, version: (await this.folder.readIfPresent(record.id, mirror))?.version };
  }

  updatePlan(
    projectId: string,
    baseVersion: string | undefined,
    checkCurrent: () => void,
    tasks: ProjectPlan['tasks'],
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const specs = tasks.map((task) => ({
        ...task,
        dependsOn:
          task.dependsOn ?? record.tasks.find((entry) => entry.id === task.id)?.dependsOn ?? [],
      }));
      const rendered = renderPlan({ goal: record.goal, tasks: specs });
      const activePlanText = specs
        .filter((spec) => record.tasks.find((entry) => entry.id === spec.id)?.state !== 'done')
        .map((spec) => `${spec.id} ${spec.title} ${spec.doneWhen} ${spec.assumptions.join(' ')}`)
        .join('\n');
      this.assertActionAllowed(projectId, { kind: 'update_plan', text: activePlanText });
      const current = await this.readPlan(projectId);
      if (current && current.version !== baseVersion) {
        const reason = baseVersion
          ? `PLAN.md changed since version ${baseVersion.slice(0, 4)}… (the user edited it).`
          : 'PLAN.md already exists.';
        throw new Error(
          `${reason} Current plan below; apply your change to it.\n${current.content}\nVersion: ${current.version}`,
        );
      }
      const checkWithRules = () => {
        checkCurrent();
        this.assertActionAllowed(projectId, { kind: 'update_plan', text: activePlanText });
      };
      checkWithRules();
      return this.writePlan(record, rendered, current?.content, baseVersion, checkWithRules);
    });
  }

  private async writePlan(
    record: ProjectRecord,
    content: string,
    previous: string | undefined,
    baseVersion?: string,
    checkCurrent?: () => void,
    moving?: string,
  ) {
    const plan = parsePlan(content);
    if (!plan.ok) throw new Error(plan.problems.join('\n'));
    const oldPlan = previous === undefined ? undefined : parsePlan(previous);
    checkPlanEdits(record, plan.value, oldPlan?.ok ? oldPlan.value : undefined, moving);
    const tasks = reconcileTasks(record, plan.value);
    const version = await this.folder.write(
      record.id,
      'PLAN.md',
      content,
      baseVersion,
      checkCurrent,
    );
    try {
      const updatedRecord = this.appendDeliveryEvent(
        { ...record, tasks },
        'plan',
        `Plan updated (${String(tasks.length)} tasks)`,
        undefined,
        true,
      );
      await this.replace(updatedRecord, checkCurrent);
    } catch (error) {
      await this.folder.restore(record.id, 'PLAN.md', previous);
      throw error;
    }
    await this.writeLead(this.record(record.id), plan.value);
    return { version, tasks };
  }

  remember(
    projectId: string,
    section: 'rules' | 'decisions' | 'routing',
    text: string,
    replaces: string | undefined,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      this.leadRecord(projectId);
      const file = await this.folder.read(projectId, 'TEAM.md');
      const content = editTeamLine(file.content, section, text, replaces);
      if (content === file.content) return { section, changed: false, version: file.version };
      const version = await this.folder.write(
        projectId,
        'TEAM.md',
        content,
        file.version,
        checkCurrent,
      );
      return { section, changed: true, version };
    });
  }

  private async tasksAt(record: ProjectRecord, planVersion?: string) {
    return (await this.planAt(record, planVersion)).tasks;
  }

  private async planAt(record: ProjectRecord, planVersion?: string) {
    const plan = await this.folder.read(record.id, 'PLAN.md');
    if (planVersion !== undefined && plan.version !== planVersion)
      throw new Error('PLAN.md changed. Check list_agents and try again.');
    const parsed = parsePlan(plan.content);
    if (!parsed.ok) throw new Error(parsed.problems.join('\n'));
    return { plan: parsed.value, tasks: reconcileTasks(record, parsed.value) };
  }

  resolveTask(
    projectId: string,
    taskId: string,
    summary: string,
    planVersion: string,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      this.assertActionAllowed(projectId, { kind: 'resolve_task', taskId, text: summary });
      const tasks = await this.tasksAt(record, planVersion);
      const task = tasks.find((t) => t.id === taskId);
      if (!task) throw new Error(`${taskId} is not in PLAN.md. Add it with update_plan first.`);
      if (task.state === 'done')
        throw new Error(`${taskId} is already done. Add a new task with update_plan to do more.`);
      if (record.waiting.some((item) => item.taskId === taskId))
        throw new Error(
          `${taskId} is waiting on you. Wait for the open item to be answered first.`,
        );
      const active = task.workers.find(
        (w) => w.state === 'working' || w.state === 'queued' || w.state === 'waiting on you',
      );
      if (active)
        throw new Error(
          `${taskId} still has active worker ${active.id} (${active.state}). Wait for it to report or end it with interrupt_agent first.`,
        );
      if (isBlocked(tasks, task)) throw new Error(`${taskId} still has unresolved dependencies.`);
      if (!task.workers.some((worker) => worker.started))
        throw new Error(
          `No worker has worked on ${taskId} yet. Delegate it with start_agent first.`,
        );
      const resolved: ProjectTask = {
        ...task,
        state: 'done',
        resolvedSummary: summary,
        resolvedAt: this.now(),
      };
      const next = this.appendDeliveryEvent(
        { ...record, tasks: tasks.map((t) => (t === task ? resolved : t)) },
        'task',
        `${taskId} resolved: ${summary}`,
        undefined,
        true,
      );
      await this.writeLeadAfter(
        await this.replace(
          next,
          () => {
            checkCurrent();
            this.assertActionAllowed(projectId, { kind: 'resolve_task', taskId, text: summary });
          },
        ),
      );
      return { task: taskId, state: resolved.state, summary };
    });
  }

  reserveWorkerId(projectId: string) {
    const reserved = this.startingIds.get(projectId) ?? new Set<string>();
    const workers = workersOf(this.leadRecord(projectId).tasks);
    let next = workers.reduce((max, w) => Math.max(max, Number(w.id.slice(1))), 0) + 1;
    while (reserved.has(`W${String(next)}`)) next++;
    const id = `W${String(next)}`;
    reserved.add(id);
    this.startingIds.set(projectId, reserved);
    return {
      id,
      release: () => {
        reserved.delete(id);
        if (!reserved.size) this.startingIds.delete(projectId);
      },
    };
  }

  admitWorker(
    projectId: string,
    taskId: string,
    launch: WorkerLaunch,
  ): Promise<BoundWorkerAdmission> {
    return this.change(async () => {
      launch.checkCurrent();
      const record = this.leadRecord(projectId);
      const briefPayload = [
        launch.brief.title,
        launch.brief.fields.task,
        launch.brief.fields['done when'],
        launch.brief.fields.context,
        launch.brief.fields['already decided'],
      ].join('\n');
      const checkWithRules = () => {
        launch.checkCurrent();
        this.assertActionAllowed(projectId, {
          kind: 'start_agent',
          taskId,
          workerId: launch.workerId,
          text: briefPayload,
        });
      };
      checkWithRules();
      const { plan, tasks } = await this.planAt(record, launch.planVersion);
      const task = tasks.find((t) => t.id === taskId);
      const spec = plan.tasks.find((t) => t.id === taskId);
      if (!task || !spec || task.state === 'done' || task.pendingQuestion)
        throw new Error(`${taskId} is not ready to start.`);
      const { workerId, label, harness, model, worktree, branch, baseCommit, appSessionId, ports } =
        launch;
      const previous = task.workers.find((w) => w.id === workerId);
      if (previous) this.assertWorkerSettled(previous);
      // Here, in the same change as the binding, so a concurrent move or start cannot slip past it.
      const others = tasks.map((t) =>
        t === task ? { ...t, workers: t.workers.filter((w) => w !== previous) } : t,
      );
      checkReview(others, plan, spec, { label, harness });
      const workers = workersOf(tasks);
      if (
        previous !== launch.expectedWorker ||
        (!previous && workers.some((worker) => worker.id === workerId))
      )
        throw new Error('Worker availability changed. Try starting the task again.');
      if (previous) {
        if (previous.state !== 'paused' && previous.state !== 'queued' && previous.state !== 'done')
          throw new Error(`${workerId} is not ready to start.`);
        const firstCheckout =
          previous.state === 'queued' &&
          !previous.worktree &&
          previous.queuedLaunch?.restart === false;
        if (
          (previous.harness !== harness && !launch.moved) ||
          (!firstCheckout && (previous.worktree !== worktree || previous.branch !== branch))
        )
          throw new Error(`${workerId} must restart on the same harness in its own worktree.`);
        // Auto-fix may run in a done worker's chat; reserving it shares this queue.
        if (previous.appSessionId && this.autoFixSlots.has(previous.appSessionId))
          throw new Error(`${workerId} is fixing its pull request. Restart it once that is done.`);
      }
      if (
        appSessionId &&
        (appSessionId === record.lead.appSessionId ||
          workers.some((w) => w !== previous && w.appSessionId === appSessionId))
      )
        throw new Error(`${taskId} needs a worker session of its own.`);
      // Only Projects from before one checkout per worker share a checkout; its workers take turns.
      const other = workers.find(
        (w) =>
          w !== previous &&
          worktree !== undefined &&
          w.worktree === worktree &&
          (w.pendingStart !== undefined ||
            (w.state !== 'done' && w.state !== 'paused' && w.state !== 'stopped') ||
            (w.appSessionId !== undefined && this.autoFixSlots.has(w.appSessionId))),
      );
      if (other)
        throw new Error(
          `${other.id} is still working in this checkout. Start ${workerId} once it is done.`,
        );
      // A dependency may have resolved while the start was being prepared.
      // Finish saving that queue entry so normal promotion can pick it up.
      const admission: WorkerAdmission = launch.queuedLaunch
        ? { state: 'queued', position: queuedWorkers(tasks).length + 1 }
        : { state: 'working' };
      if (
        launch.queuedLaunch
          ? appSessionId !== undefined
          : !appSessionId || !worktree || !branch || isBlocked(tasks, spec)
      )
        throw new Error('Worker availability changed. Try starting the task again.');
      const bound: ProjectWorker = {
        ...previous,
        id: workerId,
        title: launch.title ?? previous?.title ?? spec.title,
        label,
        harness,
        modelId: model,
        worktree,
        branch,
        baseCommit,
        appSessionId: appSessionId ?? previous?.appSessionId,
        ports,
        state: admission.state,
      };
      if (admission.state === 'working') {
        delete bound.queuedAt;
        delete bound.queuedLaunch;
      } else {
        if (!launch.queuedLaunch || previous?.state === 'queued')
          throw new Error(`${workerId} is already queued.`);
        bound.queuedLaunch = launch.queuedLaunch;
        bound.queuedAt = workers.reduce(
          (at, w) => Math.max(at, (w.queuedAt ?? w.pendingStart?.previous?.queuedAt ?? 0) + 1),
          this.now(),
        );
      }
      const updated = {
        ...task,
        workers: previous
          ? task.workers.map((w) => (w === previous ? bound : w))
          : [...task.workers, bound],
      };
      const next = { ...record, tasks: tasks.map((t) => (t === task ? updated : t)) };
      return {
        ...admission,
        ...(await this.bindWorker(next, taskId, bound, { ...launch, checkCurrent: checkWithRules })),
      };
    });
  }

  private async bindWorker(
    record: ProjectRecord,
    taskId: string,
    bound: ProjectWorker,
    launch: WorkerLaunch,
  ) {
    const { id: projectId } = record;
    const { id: workerId } = bound;
    const assignmentId = randomUUID();
    bound.assignmentId = assignmentId;
    const path = `${workerFolder(taskId, workerId)}/BRIEF.md`;
    const canonical = `tasks/${taskId}/BRIEF.md`;
    const oldBrief = await this.folder.readIfPresent(projectId, path);
    const latest = await this.folder.readIfPresent(projectId, canonical);
    if (oldBrief?.version !== launch.baseVersion)
      throw new Error(`${path} changed since you read it; read it again and redo the edit.`);
    const brief = renderBrief({
      ...launch.brief,
      fields: { ...launch.brief.fields, ports: bound.ports },
    });
    const previous = launch.expectedWorker;
    bound.pendingStart = {
      ...(previous && !previous.worktree && bound.worktree && { clearCheckout: true }),
      previous:
        previous &&
        (previous.state === 'paused' || previous.state === 'queued' || previous.state === 'done')
          ? {
              state: previous.state,
              harness: previous.harness,
              assignmentId: previous.assignmentId,
              appSessionId: previous.appSessionId,
              modelId: previous.modelId,
              title: previous.title,
              queuedAt: previous.queuedAt,
              ports: previous.ports,
              queuedLaunch: previous.queuedLaunch,
            }
          : undefined,
      previousBrief: oldBrief?.content,
      previousCanonical: latest?.content,
      previousBriefFrom: record.tasks.find((t) => t.id === taskId)?.briefFrom,
      briefVersion: fileVersion(brief),
    };
    const cleanup = { removeUnstartedWorktree: launch.removeUnstartedWorktree };
    this.starting.set(assignmentId, { ...cleanup, status: 'starting' });
    try {
      await this.replace(
        {
          ...record,
          tasks: record.tasks.map((t) => (t.id === taskId ? { ...t, briefFrom: workerId } : t)),
        },
        launch.checkCurrent,
      );
    } catch (error) {
      this.starting.delete(assignmentId);
      throw error;
    }
    try {
      await this.folder.write(projectId, path, brief, launch.baseVersion, launch.checkCurrent);
      await this.folder.write(projectId, canonical, brief, latest?.version, launch.checkCurrent);
    } catch (error) {
      this.starting.set(assignmentId, { ...cleanup, status: 'refused' });
      await this.finishWorkerStart(this.record(projectId), taskId, bound, false);
      throw error;
    }
    const settle = (outcome: 'accepted' | 'refused' | 'unknown') =>
      this.change(async () => {
        const latest = this.find(projectId);
        const worker =
          latest && workersOf(latest.tasks).find((w) => w.assignmentId === assignmentId);
        if (!latest || !worker?.pendingStart) {
          this.starting.delete(assignmentId);
          return;
        }
        if (outcome === 'unknown') {
          this.starting.delete(assignmentId);
          await this.holdUnsettledStart(
            latest,
            taskId,
            worker,
            unsettledStartText(taskId, worker.id, worker.title),
          );
          return;
        }
        const accepted = outcome === 'accepted';
        this.starting.set(assignmentId, { ...cleanup, status: outcome });
        await this.finishWorkerStart(latest, taskId, worker, accepted);
      });
    return { brief, settle };
  }

  assertWorkerSettled(worker: ProjectWorker) {
    if (worker.pendingStart) throw new Error(`${worker.id} is still starting.`);
  }

  assertWorkerMayEnd(worker: ProjectWorker) {
    if (!this.isInterruptedStart(worker)) this.assertWorkerSettled(worker);
  }

  retryWorkerStartSettlement(
    projectId: string,
    taskId: string,
    workerId: string,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const worker = workersOf(record.tasks).find((w) => w.id === workerId);
      if (!worker?.pendingStart) return;
      const status = worker.assignmentId && this.starting.get(worker.assignmentId)?.status;
      if (status === 'starting') this.assertWorkerSettled(worker);
      if (!status)
        throw new Error(
          record.waiting.find((item) => item.id === startItemId(worker))?.text ??
            interruptedStartText(taskId, worker),
        );
      await this.finishWorkerStart(record, taskId, worker, status === 'accepted');
    });
  }

  isInterruptedStart(worker: ProjectWorker) {
    return worker.pendingStart !== undefined && !this.starting.has(worker.assignmentId ?? '');
  }

  reconcileStarts(evidence: (worker: ProjectWorker) => 'accepted' | 'refused' | 'unknown') {
    return this.change(async () => {
      for (const { id, tasks } of this.records) {
        for (const task of tasks)
          for (const worker of task.workers) {
            if (!worker.pendingStart || !this.isInterruptedStart(worker)) continue;
            const record = this.record(id);
            const found =
              worker.appSessionId === worker.pendingStart.previous?.appSessionId
                ? 'refused'
                : evidence(worker);
            if (found === 'unknown') {
              await this.holdUnsettledStart(
                record,
                task.id,
                worker,
                interruptedStartText(task.id, worker),
              );
              continue;
            }
            const waiting = record.waiting.filter((item) => item.id !== startItemId(worker));
            await this.finishWorkerStart(
              { ...record, waiting },
              task.id,
              worker,
              found === 'accepted',
            );
          }
      }
    });
  }

  private async holdUnsettledStart(
    record: ProjectRecord,
    taskId: string,
    worker: ProjectWorker,
    text: string,
  ) {
    const id = startItemId(worker);
    if (record.waiting.some((item) => item.id === id)) return;
    const item: ProjectWaiting = {
      id,
      kind: 'failure',
      taskId,
      workerId: worker.id,
      text,
      options: [],
      createdAt: this.now(),
    };
    await this.writeLeadAfter(
      await this.replace({ ...record, waiting: [...record.waiting, item] }),
    );
  }

  private async finishWorkerStart(
    record: ProjectRecord,
    taskId: string,
    worker: ProjectWorker,
    admitted: boolean,
  ) {
    const { pendingStart, ...settled } = worker;
    if (!pendingStart) return;
    const { previous, previousBrief, previousCanonical, previousBriefFrom, briefVersion } =
      pendingStart;
    if (admitted && holdsSlot(worker)) settled.started = true;
    let briefFromRestored = false;
    if (!admitted) {
      const restore = async (path: string, content?: string) => {
        if ((await this.folder.readIfPresent(record.id, path))?.version !== briefVersion)
          return false;
        await this.folder.restore(record.id, path, content);
        return true;
      };
      await restore(`${workerFolder(taskId, worker.id)}/BRIEF.md`, previousBrief);
      briefFromRestored = await restore(`tasks/${taskId}/BRIEF.md`, previousCanonical);
      if (previous) {
        if (pendingStart.clearCheckout) {
          delete settled.worktree;
          delete settled.branch;
          delete settled.baseCommit;
        }
        delete settled.resumeState;
        delete settled.appSessionId;
        delete settled.assignmentId;
        delete settled.queuedAt;
        delete settled.ports;
        delete settled.queuedLaunch;
        delete settled.modelId;
        delete settled.title;
        Object.assign(settled, previous);
      }
    }
    const removed = !admitted && !previous;
    const tasks = record.tasks.map((t) => {
      if (t.id !== taskId) return t;
      const { briefFrom, ...rest } = t;
      const workers = t.workers.flatMap((w) => (w === worker ? (removed ? [] : [settled]) : [w]));
      const rolledBack = briefFrom === worker.id && (briefFromRestored || removed);
      const owner = rolledBack ? previousBriefFrom : briefFrom;
      return {
        ...rest,
        ...(owner && workers.some((w) => w.id === owner) && { briefFrom: owner }),
        workers,
      };
    });
    await this.writeLeadAfter(await this.replace({ ...record, tasks }));
    if (worker.assignmentId) {
      const attempt = this.starting.get(worker.assignmentId);
      this.starting.delete(worker.assignmentId);
      if (!admitted) await attempt?.removeUnstartedWorktree?.();
    }
  }

  workerCounts(projectId: string, tasks: readonly ProjectTask[]) {
    const reserved = [...this.autoFixSlots.values()].filter((id) => id === projectId).length;
    return {
      running: workersOf(tasks).filter(holdsSlot).length + reserved,
      queued: queuedWorkers(tasks),
    };
  }

  reserveAutoFix(projectId: string, appSessionId: string, current: () => boolean) {
    // Serialize the reservation with restarts of this worker.
    return this.change(() => {
      if (!current()) return 'cancelled' as const;
      this.leadRecord(projectId);
      if (this.autoFixSlots.has(appSessionId)) return 'busy' as const;
      this.autoFixSlots.set(appSessionId, projectId);
      return () => this.autoFixSlots.delete(appSessionId);
    });
  }

  readyQueuedWorkers(projectId: string): string[] {
    const record = this.find(projectId);
    if (!record || record.archivedAt !== undefined) return [];
    return queuedWorkers(
      record.tasks.filter((task) => !task.pendingQuestion && !isBlocked(record.tasks, task)),
      true,
    );
  }

  releaseWorker(
    projectId: string,
    workerId: string,
    state: 'paused' | 'done' | 'stopped',
    ended?: ProjectWorker,
    checkCurrent?: () => void,
  ): Promise<string[]> {
    return this.change(async () => {
      checkCurrent?.();
      const record = ended ? this.find(projectId) : this.leadRecord(projectId);
      const worker = record && workersOf(record.tasks).find((w) => w.id === workerId);
      if (
        ended &&
        (!worker ||
          worker.assignmentId !== ended.assignmentId ||
          worker.appSessionId !== ended.appSessionId ||
          (!holdsSlot(worker) && worker.state !== 'queued'))
      )
        return [];
      if (!record || !worker) throw new Error(`${workerId} is not in this Project's plan.`);
      this.assertWorkerMayEnd(worker);
      const released = { ...worker, state };
      delete released.pendingStart;
      delete released.pendingQuestion;
      delete released.queuedAt;
      delete released.queuedLaunch;
      delete released.ports;
      delete released.resumeState;
      const tasks = mapWorkers(record.tasks, (w) => (w === worker ? released : w));
      const waiting = record.waiting.filter((item) => item.id !== startItemId(worker));
      const inbox = record.inbox.filter((wake) => wake.id !== worker.pendingQuestion?.requestId);
      await this.writeLeadAfter(
        await this.replace({ ...record, tasks, waiting, inbox }, checkCurrent),
      );
      return this.readyQueuedWorkers(projectId);
    });
  }

  recordPullRequest(
    projectId: string,
    worker: ProjectWorker,
    planVersion: string,
    url: string,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const tasks = await this.tasksAt(record, planVersion);
      if (!workersOf(tasks).includes(worker))
        throw new Error('The worker changed. Check list_agents and try again.');
      await this.replace(
        {
          ...record,
          tasks: mapWorkers(tasks, (w) => (w === worker ? { ...w, pullRequestUrl: url } : w)),
        },
        checkCurrent,
      );
    });
  }

  askQuestion(
    projectId: string,
    text: string,
    options: string[],
    taskId: string | undefined,
    checkCurrent: () => void,
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const open = record.waiting.filter((item) => item.kind === 'question');
      const same = open.find((item) => item.taskId === taskId && item.text === text);
      if (same) return { waitingId: same.id };
      if (open.length >= 5)
        throw new Error(
          '5 questions already wait on the user. Wait for answers before asking more.',
        );
      let tasks = record.tasks;
      if (taskId) {
        tasks = await this.tasksAt(record);
        if (!tasks.some((entry) => entry.id === taskId))
          throw new Error(`${taskId} is not in PLAN.md. Add it with update_plan first.`);
      }
      const item: ProjectWaiting = {
        id: randomUUID(),
        kind: 'question',
        taskId,
        text,
        options,
        createdAt: this.now(),
      };
      const next = await this.replace(
        { ...record, tasks, waiting: [...record.waiting, item] },
        checkCurrent,
      );
      await this.writeLead(next);
      return { waitingId: item.id, item };
    });
  }

  gateRequestGuard(worker: ProjectWorker) {
    const generation = this.gateStops.get(worker);
    return () => {
      if (this.gateStops.get(worker) !== generation)
        throw new Error('The worker was stopped. No step was requested.');
    };
  }

  interruptGateRequests(appSessionId: string) {
    for (const record of this.records)
      for (const worker of workersOf(record.tasks))
        if (worker.appSessionId === appSessionId) this.gateStops.set(worker, Symbol());
  }

  requestGate(projectId: string, edit: WorkerEdit, step: WorkerStep) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const { taskId } = edit;
      const { id: workerId, appSessionId, assignmentId } = edit.worker;
      if (!appSessionId || !assignmentId) throw new Error('This worker is no longer active.');
      if (record.waiting.some((item) => item.kind === 'gate' && item.workerId === workerId))
        throw new Error('You already have a step waiting on the user.');
      const workerName = edit.worker.title
        ? `${edit.worker.title} (${taskId}/${workerId})`
        : `${taskId}/${workerId}`;
      const text = [
        `${workerName} wants to ${gateActions[step.kind]}: ${step.what}`,
        ...(step.command ? [`Command: ${step.command}`] : []),
        `Why: ${step.why}`,
      ].join('\n');
      return this.addGate(
        record,
        { taskId, workerId, appSessionId, assignmentId, step, text },
        edit.checkCurrent,
      );
    });
  }

  openPromptGate(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    { requestId, detail, diff, access }: WorkerRequest,
    gate: Exclude<ApprovalGate, 'none'>,
    summary: string,
  ) {
    return this.change(async () => {
      const record = this.find(projectId);
      const { id: workerId, appSessionId, assignmentId } = worker;
      const current = record && workersOf(record.tasks).find((entry) => entry.id === workerId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        !appSessionId ||
        !assignmentId ||
        current?.appSessionId !== appSessionId ||
        current.assignmentId !== assignmentId ||
        !(holdsSlot(current) || current.state === 'done')
      )
        return;
      if (record.waiting.some((item) => item.kind === 'gate' && item.workerId === workerId)) return;
      const workerName = current.title
        ? `${current.title} (${taskId}/${workerId})`
        : `${taskId}/${workerId}`;
      const text =
        gate === 'unreadable'
          ? `${workerName} needs your approval. Review the harness request: ${summary}`
          : `${workerName} wants to ${gateActions[gate.kind]}: ${summary.includes(gate.detail) ? summary : gate.detail}`;
      await this.addGate(record, {
        taskId,
        workerId,
        appSessionId,
        assignmentId,
        step: { requestId, detail, ...(diff && { diff }), ...(access && { access }) },
        text,
      });
    });
  }

  private async addGate(
    record: ProjectRecord,
    gate: Pick<Gate, 'taskId' | 'workerId' | 'appSessionId' | 'assignmentId' | 'step' | 'text'>,
    checkCurrent?: () => void,
  ) {
    const item: Gate = {
      ...gate,
      id: randomUUID(),
      kind: 'gate',
      options: ['Approve', 'Deny'],
      createdAt: this.now(),
    };
    await this.writeLead(
      await this.replace({ ...record, waiting: [...record.waiting, item] }, checkCurrent),
    );
    return item.id;
  }

  async answerGate(
    projectId: string,
    waitingId: string,
    decision: 'Approve' | 'Deny',
    deliver: (gate: Gate, decision: 'Approve' | 'Deny', signal: AbortSignal) => Promise<boolean>,
    deliveryWorktree?: (gate: Gate) => string | undefined,
  ) {
    const gate = this.leadRecord(projectId).waiting.find((item) => item.id === waitingId);
    if (gate?.kind !== 'gate' || this.gateDeliveries.has(gate))
      throw new Error('That step was already answered or cancelled.');
    // Stop must also withdraw an answer still queued behind another Project write.
    const delivery = new AbortController();
    this.gateDeliveries.set(gate, delivery);
    try {
      const { grant, evicted } = await this.change(async () => {
        const record = this.leadRecord(projectId);
        if (delivery.signal.aborted || !record.waiting.includes(gate))
          throw new Error('That step was already answered or cancelled.');
        if (decision === 'Approve') {
          this.assertActionAllowed(projectId, gateControlledAction(gate));
        }
        const worktree = deliveryWorktree?.(gate);
        if (deliveryWorktree && !worktree)
          throw new Error('This Project worker is no longer active.');
        const waiting = record.waiting.filter((item) => item !== gate);
        const command = 'command' in gate.step ? gate.step.command : undefined;
        let approved: ProjectCommandGrant | undefined;
        if (command && decision === 'Approve') {
          if (!worktree) throw new Error('This Project worker has no worktree.');
          approved = {
            command,
            assignmentId: gate.assignmentId,
            worktree,
            expiresAt: this.now() + 30 * 60_000,
          };
        }
        let oldest: ProjectCommandGrant | undefined;
        const tasks = mapWorkers(record.tasks, (worker) => {
          if (!command || worker.id !== gate.workerId) return worker;
          const grants = worker.commandGrants ?? [];
          if (approved && grants.length === COMMAND_GRANT_LIMIT) oldest = grants[0];
          return {
            ...worker,
            commandGrants: approved
              ? [...grants, approved]
              : grants.filter((entry) => entry.command !== command),
          };
        });
        const saved = await this.replace({ ...record, tasks, waiting });
        await this.writeLead(saved);
        const kept = workersOf(saved.tasks).find(
          (worker) => worker.id === gate.workerId,
        )?.commandGrants;
        return { grant: approved, evicted: oldest && !kept?.includes(oldest) ? oldest : undefined };
      });
      // Delivery can itself request permission and need the Project writer to consume the grant.
      try {
        if (delivery.signal.aborted || !(await deliver(gate, decision, delivery.signal)))
          throw new Error('That request was already answered or cancelled.');
        return gate;
      } catch (error) {
        await this.change(async () => {
          const record = this.find(projectId);
          if (!record || delivery.signal.aborted || !ownsGate(record, gate)) return;
          if ('requestId' in gate.step && deliveryWorktree && !deliveryWorktree(gate)) return;
          const tasks = mapWorkers(record.tasks, (worker) => {
            if (!grant || worker.id !== gate.workerId) return worker;
            const commandGrants = (worker.commandGrants ?? []).filter((entry) => entry !== grant);
            // Reconciliation drops expired grants and keeps the newest eight.
            if (evicted) commandGrants.unshift(evicted);
            return { ...worker, commandGrants };
          });
          const replaced = record.waiting.some(
            (item) => item.kind === 'gate' && item.workerId === gate.workerId,
          );
          const waiting = replaced ? record.waiting : [...record.waiting, gate];
          await this.writeLead(await this.replace({ ...record, tasks, waiting }));
        });
        throw error;
      }
    } finally {
      this.gateDeliveries.delete(gate);
    }
  }

  consumeCommandGrant(projectId: string, workerId: string, grant: ProjectCommandGrant) {
    return this.change(async () => {
      const record = this.find(projectId);
      const current = record && workersOf(record.tasks).find((entry) => entry.id === workerId);
      // Concurrent requests can both have seen the same grant before the first save.
      if (!record || !current?.commandGrants?.includes(grant)) return false;
      const commandGrants = current.commandGrants.filter((entry) => entry !== grant);
      const tasks = mapWorkers(record.tasks, (entry) =>
        entry === current ? { ...entry, commandGrants } : entry,
      );
      await this.replace({ ...record, tasks });
      return this.now() < grant.expiresAt;
    });
  }

  clearWorkerGates(appSessionId: string, scope: 'stop' | { requestId?: string }) {
    if (scope === 'stop') {
      this.interruptGateRequests(appSessionId);
      for (const [gate, delivery] of this.gateDeliveries)
        if (gate.appSessionId === appSessionId) delivery.abort();
    }
    return this.change(async () => {
      for (const record of this.records) {
        const waiting = record.waiting.filter(
          (item) =>
            item.kind !== 'gate' ||
            item.appSessionId !== appSessionId ||
            (scope !== 'stop' &&
              (!('requestId' in item.step) ||
                (scope.requestId !== undefined && item.step.requestId !== scope.requestId))),
        );
        const tasks = mapWorkers(record.tasks, (worker) => {
          if (scope !== 'stop' || worker.appSessionId !== appSessionId || !worker.commandGrants)
            return worker;
          const stopped = { ...worker };
          delete stopped.commandGrants;
          return stopped;
        });
        if (
          waiting.length !== record.waiting.length ||
          tasks.some((task, i) => task !== record.tasks[i])
        )
          await this.writeLead(await this.replace({ ...record, tasks, waiting }));
      }
    });
  }

  async briefVersion(projectId: string, taskId: string, workerId: string) {
    this.leadRecord(projectId);
    return (
      await this.folder.readIfPresent(projectId, `${workerFolder(taskId, workerId)}/BRIEF.md`)
    )?.version;
  }

  readBrief(projectId: string, taskId: string, workerId: string) {
    return this.change(() =>
      this.folder.readIfPresent(projectId, `${workerFolder(taskId, workerId)}/BRIEF.md`),
    );
  }

  handoffTime(projectId: string, taskId: string, workerId: string) {
    return this.change(() =>
      this.folder.modifiedAt(projectId, `${workerFolder(taskId, workerId)}/HANDOFF.md`),
    );
  }

  readHandoff(projectId: string, taskId: string, workerId: string) {
    return this.change(async () => {
      this.leadRecord(projectId);
      await this.recoverHandoff();
      const path = `${workerFolder(taskId, workerId)}/HANDOFF.md`;
      const file = await this.folder.readIfPresent(projectId, path);
      if (!file) return undefined;
      const updatedAt = await this.folder.modifiedAt(projectId, path);
      return updatedAt === undefined ? undefined : { ...file, path, updatedAt };
    });
  }

  async readTeam(
    projectId: string,
    taskId: string,
    file: 'team' | 'plan' | 'brief' | 'handoff' | 'notes' | 'all',
    workerId?: string,
  ) {
    this.leadRecord(projectId);
    if (file === 'handoff' && workerId) {
      const handoff = await this.readHandoff(projectId, taskId, workerId);
      return handoff
        ? [{ path: handoff.path, content: handoff.content, version: handoff.version }]
        : [];
    }
    const paths: string[] = [];
    if (file === 'team' || file === 'all') paths.push('TEAM.md');
    if (file === 'plan' || file === 'all') paths.push('PLAN.md');
    if (workerId && (file === 'brief' || file === 'all'))
      paths.push(`${workerFolder(taskId, workerId)}/BRIEF.md`);
    if (file === 'notes' || file === 'all') {
      const notes = await this.folder.notes(projectId);
      notes.sort((a, b) => b.updatedAt - a.updatedAt);
      paths.push(...notes.slice(0, 20).map(({ path }) => path));
    }
    const files = await Promise.all(
      paths.map(async (path) => {
        const entry = await this.folder.readIfPresent(projectId, path);
        return entry && { path, ...entry };
      }),
    );
    return files.filter((entry) => entry !== undefined);
  }

  writeNote(projectId: string, edit: WorkerEdit, slug: string, content: string) {
    return this.change(async () => {
      await this.checkWorkerEdit(projectId, edit);
      const notes = await this.folder.notes(projectId);
      let count = 0;
      for (const { path } of notes) {
        const note = await this.folder.read(projectId, path);
        if (note.content.startsWith(`by ${edit.taskId} (`) && ++count === 20)
          throw new Error(`${edit.taskId} has written 20 notes; put more detail in HANDOFF.md.`);
      }
      let path = `notes/${slug}.md`;
      for (let i = 2; notes.some((note) => note.path === path); i++) {
        const suffix = `-${String(i)}`;
        path = `notes/${slug.slice(0, 64 - suffix.length)}${suffix}.md`;
      }
      await this.folder.write(projectId, path, content, undefined, edit.checkCurrent);
      return { path };
    });
  }

  answerWorkerQuestion(projectId: string, worker: ProjectWorker, deliver: () => Promise<unknown>) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      if (!worker.pendingQuestion || !workersOf(record.tasks).includes(worker))
        throw new Error(`${worker.id}'s question changed. Check list_agents and try again.`);
      const { requestId } = worker.pendingQuestion;
      const key = `${projectId}:${worker.id}:${requestId}`;
      if (!this.deliveredAnswers.has(key)) {
        await deliver();
        this.deliveredAnswers.add(key);
      }
      const answered = { ...worker };
      delete answered.pendingQuestion;
      await this.writeLeadAfter(
        await this.replace({
          ...record,
          tasks: mapWorkers(record.tasks, (t) => (t === worker ? answered : t)),
          inbox: this.claimedWakeIds.get(projectId)?.has(requestId)
            ? record.inbox
            : record.inbox.filter((wake) => wake.id !== requestId),
        }),
      );
      this.deliveredAnswers.delete(key);
    });
  }

  private async checkWorkerEdit(projectId: string, edit: WorkerEdit) {
    edit.checkCurrent();
    if ((await this.readPlan(projectId))?.version !== edit.planVersion)
      throw new Error('PLAN.md changed. Read the plan and try again.');
  }

  askLead(
    projectId: string,
    edit: WorkerEdit,
    question: NonNullable<ProjectWorker['pendingQuestion']>,
    message: string,
  ) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const inbox = this.appendWake(record, {
        id: question.requestId,
        kind: 'report',
        text: message,
        at: question.createdAt,
      });
      const tasks = mapWorkers(record.tasks, (worker) =>
        worker === edit.worker ? { ...worker, pendingQuestion: question } : worker,
      );
      await this.writeLeadAfter(await this.replace({ ...record, tasks, inbox }, edit.checkCurrent));
    });
  }

  notifyWorkerPrompt(
    projectId: string,
    taskId: string,
    appSessionId: string,
    { requestId, text, at }: { requestId: string; text: string; at: number },
  ): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      const task = record?.tasks
        .find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.appSessionId === appSessionId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        !task ||
        !(holdsSlot(task) || task.state === 'done') ||
        record.inbox.some(
          ({ nativeRequest }) =>
            nativeRequest?.appSessionId === appSessionId && nativeRequest.requestId === requestId,
        )
      )
        return;
      const inbox = this.appendWake(record, {
        id: randomUUID(),
        kind: 'report',
        text,
        at,
        nativeRequest: { appSessionId, requestId },
      });
      await this.writeLeadAfter(await this.replace({ ...record, inbox }));
    });
  }

  clearWorkerPromptWake(appSessionId: string, requestId?: string): Promise<void> {
    const matches = ({ nativeRequest }: LeadWake) =>
      nativeRequest?.appSessionId === appSessionId &&
      (requestId === undefined || nativeRequest.requestId === requestId);
    const retireClaims = (record: ProjectRecord) => {
      const claimed = this.claimedWakeIds.get(record.id);
      if (!claimed) return;
      for (const wake of record.inbox)
        if (matches(wake) && claimed.has(wake.id)) claimed.set(wake.id, 'retired');
    };
    // Invalidate dispatch now, even if another save is holding up inbox cleanup.
    this.records.forEach(retireClaims);
    return this.change(async () => {
      for (const record of this.records) {
        retireClaims(record);
        const inbox = record.inbox.filter((wake) => !matches(wake) || this.sentWakes.has(wake.id));
        if (inbox.length !== record.inbox.length)
          await this.writeLeadAfter(await this.replace({ ...record, inbox }));
      }
    });
  }

  async report(projectId: string, edit: HandoffEdit, message?: string) {
    const terminal = edit.status === 'done' || edit.status === 'stopped';
    const report = message ?? (terminal ? `${edit.taskId} ${edit.status}` : undefined);
    // Counted before the save takes its turn, so a slow Git holds up no other write.
    const { worktree, baseCommit } = edit.worker;
    const changedFiles =
      report && worktree && baseCommit ? await countChangedFiles(worktree, baseCommit) : undefined;
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      edit.checkCurrent();
      await this.checkWorkerEdit(projectId, edit);
      const worker = { ...edit.worker };
      const next = {
        ...record,
        tasks: mapWorkers(record.tasks, (w) => (w === edit.worker ? worker : w)).map((t) =>
          t.id === edit.taskId ? { ...t, handoffFrom: worker.id } : t,
        ),
      };
      if (report) {
        const questionId = worker.pendingQuestion?.requestId;
        if (terminal && questionId) next.inbox = record.inbox.filter(({ id }) => id !== questionId);
        const wake = `${edit.taskId} (${worker.id}, ${worker.label}, ${harnessNames[worker.harness]}) reported ${edit.status}: ${report}`;
        next.inbox = this.appendWake(next, this.leadWake('report', wake));
        worker.lastReport = report
          .trim()
          .split(/\r\n?|\n/, 1)[0]
          .trim();
        worker.reportedAt = Date.now();
        if (changedFiles === undefined) delete worker.changedFiles;
        else worker.changedFiles = changedFiles;
      }
      if (terminal) {
        worker.state = edit.status === 'done' ? 'done' : 'stopped';
        delete worker.resumeState;
        delete worker.pendingQuestion;
        delete worker.ports;
      }
      const saved = await this.saveHandoff(next, worker, edit);
      if (report) await this.writeLeadAfter(saved);
      return { sent: report !== undefined, terminal };
    });
  }

  private async saveHandoff(next: ProjectRecord, worker: ProjectWorker, edit: HandoffEdit) {
    const { id } = next;
    const { taskId } = edit;
    const path = `${workerFolder(taskId, worker.id)}/HANDOFF.md`;
    const canonical = `tasks/${taskId}/HANDOFF.md`;
    await this.recoverHandoff();
    const latest = await this.folder.readIfPresent(id, canonical);
    const modified = latest && (await this.folder.modifiedAt(id, canonical));
    await this.store.saveHandoffUndo({
      projectId: id,
      taskId,
      workerId: worker.id,
      priorReportAt: worker.handoffUpdatedAt,
      version: fileVersion(edit.content),
      previous: edit.previous,
      previousCanonical:
        latest && modified !== undefined
          ? { content: latest.content, updatedAt: modified }
          : undefined,
    });
    let saved: ProjectRecord;
    try {
      await this.folder.write(id, path, edit.content, edit.previous?.version, edit.checkCurrent);
      await this.folder.write(id, canonical, edit.content, latest?.version, edit.checkCurrent);
      const modifiedAt = await this.folder.modifiedAt(id, path);
      if (modifiedAt === undefined) throw new Error(`${path} disappeared. Try reporting again.`);
      // Distinguish two commits in the same millisecond during crash recovery.
      worker.handoffUpdatedAt = Math.max(modifiedAt, (worker.handoffUpdatedAt ?? 0) + 1);
      saved = await this.replace(next, edit.checkCurrent);
    } catch (error) {
      await this.recoverHandoff();
      throw error;
    }
    await this.store.clearHandoffUndo().catch((error: unknown) => {
      console.warn('Could not clear the Project handoff undo file:', error);
    });
    return saved;
  }

  private async recoverHandoff() {
    const undo = await this.store.loadHandoffUndo();
    if (!undo) return;
    const { projectId, taskId, workerId } = undo;
    if (this.quarantined.some((item) => item.projectId === projectId)) return;
    const worker = this.find(projectId)
      ?.tasks.find((t) => t.id === taskId)
      ?.workers.find((w) => w.id === workerId);
    if (worker && worker.handoffUpdatedAt === undo.priorReportAt) {
      const restore = async (path: string, previous: typeof undo.previous) => {
        const file = await this.folder.readIfPresent(projectId, path);
        if (file?.version === undo.version)
          await this.folder.restore(projectId, path, previous?.content, previous?.updatedAt);
      };
      await restore(`${workerFolder(taskId, workerId)}/HANDOFF.md`, undo.previous);
      await restore(`tasks/${taskId}/HANDOFF.md`, undo.previousCanonical);
    }
    await this.store.clearHandoffUndo();
  }

  /** The user's move tap: PLAN.md takes the task's new harness, which the lead cannot change itself. Returns the one it had. */
  setTaskHarness(
    projectId: string,
    taskId: string,
    harness: ProviderKind,
    checkCurrent: () => void,
  ): Promise<ProviderKind> {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const file = await this.readPlan(projectId);
      const parsed = file && parsePlan(file.content);
      if (!file || !parsed?.ok)
        throw new Error(`PLAN.md could not be read, so ${taskId} was not moved.`);
      const spec = parsed.value.tasks.find((t) => t.id === taskId);
      if (!spec) throw new Error(`${taskId} is no longer in PLAN.md.`);
      const tasks = parsed.value.tasks.map((t) => (t === spec ? { ...t, harness } : t));
      const content = renderPlan({ ...parsed.value, tasks });
      if (content !== file.content)
        await this.writePlan(record, content, file.content, file.version, checkCurrent, taskId);
      return spec.harness;
    });
  }

  beginRescue(projectId: string, taskId: string, rescue: ProjectRescue): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const task = record.tasks.find((t) => t.id === taskId);
      const worker = task?.workers.find((w) => w.id === rescue.workerId);
      if (
        !task ||
        worker?.appSessionId !== rescue.workerAppSessionId ||
        holdsSlot(worker) ||
        worker.state === 'queued'
      )
        throw new Error(`${rescue.workerId} on ${taskId} is no longer the stopped run to rescue.`);
      if (task.rescue) throw new Error(`A rescue for ${taskId} is already running.`);
      const tasks = record.tasks.map((t) => (t === task ? { ...t, rescue } : t));
      await this.replace({ ...record, tasks });
    });
  }

  /** Clears a rescue that ended without its report; returns it when it was still the task's. */
  endRescue(
    projectId: string,
    taskId: string,
    appSessionId: string,
  ): Promise<ProjectRescue | undefined> {
    return this.change(async () => {
      const record = this.find(projectId);
      const task = record?.tasks.find((t) => t.id === taskId);
      if (!record || task?.rescue?.appSessionId !== appSessionId) return undefined;
      const ended: ProjectTask = { ...task };
      delete ended.rescue;
      await this.replace({ ...record, tasks: record.tasks.map((t) => (t === task ? ended : t)) });
      return task.rescue;
    });
  }

  /** The rescue agent's HANDOFF.md replaces the stopped worker's and wakes the lead. */
  rescueReport(
    projectId: string,
    edit: HandoffEdit,
    rescuer: { appSessionId: string; harness: ProviderKind },
    message: string,
  ): Promise<ProjectRescue> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      await this.checkWorkerEdit(projectId, edit);
      const { taskId } = edit;
      const task = record.tasks.find((t) => t.id === taskId);
      const rescue = task?.rescue;
      if (
        !task ||
        rescue?.appSessionId !== rescuer.appSessionId ||
        edit.worker.appSessionId !== rescue.workerAppSessionId ||
        edit.worker.state !== 'paused'
      )
        throw new Error(`You are no longer the rescue agent on ${taskId}. Nothing was changed.`);
      const worker = { ...edit.worker };
      const rescued: ProjectTask = {
        ...task,
        handoffFrom: worker.id,
        workers: task.workers.map((w) => (w === edit.worker ? worker : w)),
      };
      delete rescued.rescue;
      const next = { ...record, tasks: record.tasks.map((t) => (t === task ? rescued : t)) };
      const wake = `${taskId}: the rescue agent (${harnessNames[rescuer.harness]}) rewrote ${worker.id}'s HANDOFF.md from its transcript. ${message}`;
      next.inbox = this.appendWake(next, this.leadWake('report', wake));
      await this.writeLeadAfter(await this.saveHandoff(next, worker, edit));
      return rescue;
    });
  }

  /** Stores a wake the lead set, replacing the one with its id or, for a pull request, its URL. */
  setWake(
    projectId: string,
    wake: WakeRequest & { id?: string },
    checkCurrent?: () => void,
    allowDue = false,
  ): Promise<ProjectWake> {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.leadRecord(projectId);
      if (wake.kind === 'pull-request') {
        this.assertActionAllowed(projectId, {
          kind: 'external_pr',
          touchesNetwork: true,
          touchesOutbound: true,
          text: `${wake.url} ${wake.note}`,
        });
      }
      if (wake.kind === 'time' && wake.at > this.now() + MAX_WAKE_MINUTES * 60_000)
        throw new Error(WAKE_TOO_LATE);
      const replaces = (known: ProjectWake) =>
        known.id === wake.id ||
        (wake.kind === 'pull-request' && known.kind === 'pull-request' && known.url === wake.url);
      const prior = record.wakes.find(replaces);
      const kept = record.wakes.filter((known) => !replaces(known));
      // A failure's reset wake is DROIDEX's, so it never crowds out the lead's own.
      const leadWakes = kept.filter((known) => known.kind !== 'time' || !known.resumes);
      if (!(wake.kind === 'time' && wake.resumes) && leadWakes.length >= STORED_WAKE_LIMIT)
        throw new Error('This Project already has 5 wakes set. They clear when they fire.');
      const stored = { ...wake, id: wake.id ?? prior?.id ?? randomUUID() };
      if (
        stored.kind === 'pull-request' &&
        prior?.kind === 'pull-request' &&
        prior.url === stored.url &&
        prior.seen
      )
        stored.seen ??= prior.seen;
      await this.writeLeadAfter(
        await this.replace({ ...record, wakes: [...kept, stored] }, () => {
          checkCurrent?.();
          if (stored.kind === 'time' && !allowDue && stored.at <= this.now())
            throw new Error('The wake must be in the future.');
        }),
      );
      return stored;
    });
  }

  /** A working worker ended a turn without reaching the lead; the lead hears of it, unless the worker has since moved on. */
  wakeForSilentWorker(
    projectId: string,
    taskId: string,
    { appSessionId, assignmentId }: ProjectWorker,
    text: string,
    checkCurrent: () => void,
  ): Promise<void> {
    return this.change(async () => {
      checkCurrent();
      const record = this.find(projectId);
      const worker = record?.tasks
        .find((task) => task.id === taskId)
        ?.workers.find((w) => w.appSessionId === appSessionId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        !worker ||
        worker.assignmentId !== assignmentId ||
        worker.state !== 'working' ||
        worker.pendingQuestion ||
        record.waiting.some((item) => item.workerId === worker.id)
      )
        return;
      const inbox = this.appendWake(record, this.leadWake('report', text));
      await this.writeLeadAfter(await this.replace({ ...record, inbox }, checkCurrent));
    });
  }

  /** Queues a message of the user's or Bot's, or a worker's report, for the lead's next turn. */
  queueWake(
    projectId: string,
    wake: { kind: 'message' | 'bot' | 'report'; text: string; messageId?: string },
  ): Promise<void> {
    const staged =
      wake.kind === 'message'
        ? this.stageTrustedRestriction(projectId, {
            text: wake.text,
            source: 'project.message',
            messageId: wake.messageId,
          })
        : undefined;
    return this.change(async () => {
      try {
        const record = this.leadRecord(projectId);
        const withRules = staged?.batch
          ? this.applyStagedBatchToRecord(record, staged.batch)
          : record;
        const inbox = this.appendWake(withRules, this.leadWake(wake.kind, wake.text));
        const saved = await this.writeLeadAfter(await this.replace({ ...withRules, inbox }));
        if (staged?.batch) {
          this.liveActionOutcomes.delete(projectId);
          this.settleStagedOverlay(projectId, staged.batch);
        }
        return void saved;
      } catch (error) {
        if (staged?.batch) {
          this.settleStagedOverlay(projectId, staged.batch, error);
          throw new RestrictionPersistenceError(
            projectId,
            staged.batch.ruleRevision,
            `Restriction "${wake.text}" could not be saved (${error instanceof Error ? error.message : String(error)}). Affected capabilities remain paused until saved.`,
            error,
          );
        }
        throw error;
      }
    });
  }

  private appendWake(record: ProjectRecord, wake: LeadWake) {
    if (!wake.text.trim()) throw new Error('A wake needs text.');
    // The user's own messages are never refused, even when reports fill the inbox.
    if ((wake.kind === 'report' || wake.kind === 'bot') && record.inbox.length >= INBOX_LIMIT)
      throw new Error(
        `The lead already has ${String(INBOX_LIMIT)} wakes waiting. Try again once it has read them.`,
      );
    return [...record.inbox, wake];
  }

  /** Moves the time wakes that are due into the inbox, oldest first; returns the chats their resets continue. */
  fireDueWakes(projectId: string): Promise<string[]> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined) return [];
      const now = this.now();
      const due = record.wakes
        .filter((wake) => wake.kind === 'time' && wake.at <= now)
        .sort((a, b) => (a.kind === 'time' && b.kind === 'time' ? a.at - b.at : 0));
      if (!due.length) return [];
      const resumed = due.flatMap((wake) =>
        wake.kind === 'time' && wake.resumes ? [wake.resumes] : [],
      );
      const held = record.heldLead;
      await this.fire(
        held && resumed.includes(held) ? withoutHeldLead(record) : record,
        due,
        (wake) => this.leadWake('time', wake.note.trim() || 'It set no note.'),
      );
      return resumed;
    });
  }

  /** Moves a pull-request wake into the inbox with what changed. */
  firePullRequestWake(projectId: string, wakeId: string, url: string, text: string): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      const wake = record?.wakes.find((known) => known.id === wakeId);
      // The wake may have been replaced while the poll that found the change was running.
      if (!record || record.archivedAt !== undefined || wake?.kind !== 'pull-request') return;
      if (wake.url !== url) return;
      await this.fire(record, [wake], (fired) =>
        this.leadWake('pull-request', `${text}${fired.note ? ` (${fired.note})` : ''}`),
      );
    });
  }

  /** Remembers what a poll saw on a pull request, so the next poll can tell what changed. */
  notePullRequest(
    projectId: string,
    wakeId: string,
    url: string,
    seen: PullRequestSeen,
  ): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      const current = record?.wakes.find((wake) => wake.id === wakeId);
      if (!record || current?.kind !== 'pull-request' || current.url !== url) return;
      const wakes = record.wakes.map((wake) => (wake === current ? { ...current, seen } : wake));
      await this.replace({ ...record, wakes });
    });
  }

  /** Claims pending wakes for the lead unless its chat is held after a failure. */
  claimLeadWake(projectId: string): Promise<LeadWake[]> {
    return this.change(() => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined) return [];
      if (record.heldLead !== undefined && record.heldLead === record.lead.appSessionId) return [];
      const claimed = this.claimedWakeIds.get(projectId) ?? new Map<string, 'live' | 'retired'>();
      const wakes = record.inbox.filter(
        (wake) => !this.sentWakes.has(wake.id) && claimed.get(wake.id) !== 'retired',
      );
      if (wakes.length) {
        for (const wake of wakes) claimed.set(wake.id, 'live');
        this.claimedWakeIds.set(projectId, claimed);
      }
      return wakes;
    });
  }

  admitAutoFix(projectId: string, id: string, current: () => boolean): Promise<boolean> {
    return this.change(() => {
      const record = this.find(projectId);
      if (
        !record ||
        record.archivedAt !== undefined ||
        record.lead.appSessionId !== id ||
        !current() ||
        record.heldLead === id ||
        record.inbox.length
      )
        return false;
      return true;
    });
  }

  isLeadWakeCurrent(projectId: string, wakeId: string): boolean {
    return (
      this.claimedWakeIds.get(projectId)?.get(wakeId) === 'live' &&
      this.find(projectId)?.inbox.some(({ id }) => id === wakeId) === true
    );
  }

  /** Removes retired wakes and wakes the lead took or may have taken from the inbox. */
  settleLeadWake(projectId: string, wakeIds: readonly string[], sent = true): Promise<void> {
    const claimed = this.claimedWakeIds.get(projectId);
    if (sent) for (const id of wakeIds) if (claimed?.get(id) !== 'retired') this.sentWakes.add(id);
    return this.change(async () => {
      const record = this.find(projectId);
      if (record) {
        // A lead that failed before this was saved never read them.
        const held = record.heldLead !== undefined && record.heldLead === record.lead.appSessionId;
        const wasSent = (id: string) => sent && !held && this.sentWakes.has(id);
        const retired = (id: string) => claimed?.get(id) === 'retired';
        const taken = record.inbox.filter(
          ({ id }) => wakeIds.includes(id) && wasSent(id) && !retired(id),
        );
        const inbox = record.inbox.filter(
          ({ id }) => !wasSent(id) && !(wakeIds.includes(id) && retired(id)),
        );
        if (taken.length)
          this.leadBatches.set(projectId, { lead: record.lead.appSessionId, wakes: taken });
        if (inbox.length !== record.inbox.length)
          await this.writeLeadAfter(await this.replace({ ...record, inbox }));
        for (const { id } of record.inbox)
          if (wasSent(id) && this.sentWakes.delete(id)) claimed?.delete(id);
      }
      for (const id of wakeIds) {
        claimed?.delete(id);
        if (sent) this.sentWakes.delete(id);
      }
      if (claimed?.size === 0 && this.claimedWakeIds.get(projectId) === claimed)
        this.claimedWakeIds.delete(projectId);
    });
  }

  /**
   * Queues the user's or Bot's words for the lead and closes the item in one save.
   * A failure without choices stays until the lead settles it. Words on the
   * lead's own failure let it carry on in its chat.
   * ProjectRuntime.answerGate delivers gate answers to the worker that asked.
   */
  answer(
    projectId: string,
    waitingId: string,
    answer: string,
    from: 'message' | 'bot' = 'message',
  ): Promise<void> {
    const waitingItem = this.find(projectId)?.waiting.find(({ id }) => id === waitingId);
    const staged =
      from === 'message' && waitingItem && waitingItem.kind !== 'gate'
        ? this.stageTrustedRestriction(projectId, {
            text: answer,
            source: 'project.answer',
            messageId: `answer:${waitingId}:${answer}`,
          })
        : undefined;
    return this.change(async () => {
      try {
        const record = this.leadRecord(projectId);
        // Another window may have answered first; its answer stands.
        const item = record.waiting.find(({ id }) => id === waitingId);
        if (!item) throw new Error('That is no longer waiting on you.');
        if (item.kind === 'gate') throw new Error('A gate goes back to its worker, not the lead.');
        const withRules = staged?.batch
          ? this.applyStagedBatchToRecord(record, staged.batch)
          : record;
        const who = from === 'bot' ? 'Bot' : 'The user';
        const text =
          item.kind === 'question'
            ? `You asked: ${item.text}\n${who} answered: ${answer}`
            : `About: ${item.text}\n${who} said: ${answer}`;
        // Saving reconciles the task, which resumes once nothing else holds it.
        const stays = item.kind === 'failure' && !item.choices;
        const answered = {
          ...withRules,
          waiting: stays ? withRules.waiting : withRules.waiting.filter((entry) => entry.id !== item.id),
          inbox: this.appendWake(withRules, this.leadWake(from, text)),
        };
        const leadFailure = item.kind === 'failure' && item.taskId === undefined;
        await this.writeLeadAfter(
          await this.replace(leadFailure ? withoutHeldLead(answered) : answered),
        );
        if (staged?.batch) {
          this.liveActionOutcomes.delete(projectId);
          this.settleStagedOverlay(projectId, staged.batch);
        }
      } catch (error) {
        if (staged?.batch) {
          this.settleStagedOverlay(projectId, staged.batch, error);
          throw new RestrictionPersistenceError(
            projectId,
            staged.batch.ruleRevision,
            `Restriction "${answer}" could not be saved (${error instanceof Error ? error.message : String(error)}). Affected capabilities remain paused until saved.`,
            error,
          );
        }
        throw error;
      }
    });
  }

  /**
   * Holds the failed lead's wakes, with those its failed turn took put back,
   * until it is restarted, answers a turn, or its reset wake fires.
   */
  holdLead(projectId: string, appSessionId: string): Promise<void> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (record?.lead.appSessionId !== appSessionId || record.heldLead === appSessionId) return;
      // Archiving cleared the lead's failure, and nothing would lift a hold set after it.
      if (record.archivedAt !== undefined) return;
      const batch = this.leadBatches.get(projectId);
      this.leadBatches.delete(projectId);
      const lost =
        batch?.lead === appSessionId
          ? batch.wakes.filter((wake) => !record.inbox.some(({ id }) => id === wake.id))
          : [];
      await this.writeLeadAfter(
        await this.replace({
          ...record,
          heldLead: appSessionId,
          inbox: [...lost, ...record.inbox],
        }),
      );
    });
  }

  /** The lead's turn ended without failing: what it took was read, and a hold on it is over. */
  leadAnswered(projectId: string, appSessionId: string): Promise<void> {
    // Queued behind any settlement of this turn's wakes, so that batch cannot outlive the turn.
    return this.change(async () => {
      if (this.leadBatches.get(projectId)?.lead === appSessionId)
        this.leadBatches.delete(projectId);
      const record = this.find(projectId);
      if (record?.heldLead === appSessionId) await this.replace(withoutHeldLead(record));
    });
  }

  /** Raises a failure item for the task's worker, or the lead's without a task, replacing the one before it. */
  offerFailure(
    projectId: string,
    offer: Omit<Extract<ProjectWaiting, { kind: 'failure' }>, 'id' | 'kind' | 'createdAt'>,
    checkCurrent?: () => void,
  ): Promise<string> {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.leadRecord(projectId);
      // A fresh id, so a tap on the item it replaces cannot carry out this one.
      const id = randomUUID();
      const prior = record.waiting.find(
        (item) =>
          item.kind === 'failure' &&
          item.taskId === offer.taskId &&
          item.workerId === offer.workerId,
      );
      const item: ProjectWaiting = {
        ...offer,
        id,
        kind: 'failure',
        createdAt: prior?.createdAt ?? this.now(),
      };
      const waiting = [...record.waiting.filter((entry) => entry !== prior), item];
      await this.writeLeadAfter(await this.replace({ ...record, waiting }, checkCurrent));
      return id;
    });
  }

  /** Clears an item the user settled with a tap; false when another tap settled it first. */
  settleWaiting(projectId: string, waitingId: string): Promise<boolean> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      if (!record.waiting.some((item) => item.id === waitingId)) return false;
      const waiting = record.waiting.filter((item) => item.id !== waitingId);
      await this.writeLeadAfter(await this.replace({ ...record, waiting }));
      return true;
    });
  }

  /**
   * The user's restart tap: a new lead chat takes over, with the inbox the
   * failed one left and a wake that tells it why, so it starts even when no
   * report is waiting.
   */
  restartLead(
    projectId: string,
    waitingId: string,
    lead: NewProject['lead'],
    reason: string,
  ): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      if (!record.waiting.some((item) => item.id === waitingId))
        throw new Error('That is no longer waiting on you.');
      const waiting = record.waiting.filter((item) => item.id !== waitingId);
      let next = this.takenOver({ ...withLead(withoutHeldLead(record), lead), waiting }, reason);
      if (record.leadDelivery || record.lead.appSessionId) {
        const base = this.baseLeadDelivery(record);
        const now = this.now();
        const seq = base.eventSeqHighWater + 1;
        const nextDelivery: LeadDeliveryState = {
          leadGeneration: base.leadGeneration + 1,
          compactionSeq: base.compactionSeq,
          eventSeqHighWater: seq,
          taskRevision: base.taskRevision,
          invalidatedReason: 'lead-replaced',
          ...(base.confirmed ? { confirmed: base.confirmed } : {}),
          deliveredUserMessageIds: [],
          signalReliability: lead.provider === 'droid' ? 'reliable' : 'unreliable',
          recentEvents: [
            ...(base.recentEvents ?? []),
            {
              seq,
              kind: 'lead-replaced' as const,
              summary: `Lead restarted (${lead.provider})`,
              ruleRevision: this.effectiveRuleRevision(projectId),
              at: now,
            },
          ].slice(-RECENT_STATE_EVENT_LIMIT),
          updatedAt: now,
        };
        this.leadDeliveryOverlays.set(projectId, nextDelivery);
        next = { ...next, leadDelivery: nextDelivery };
      }
      const saved = await this.replace(next);
      this.leadDeliveryOverlays.delete(projectId);
      await this.writeLeadAfter(saved);
    });
  }

  private leadWake(kind: LeadWake['kind'], text: string): LeadWake {
    return { id: randomUUID(), kind, text, at: this.now() };
  }

  /** A lead that takes over hears why even if the inbox is full. */
  private takenOver(record: ProjectRecord, why: string): ProjectRecord {
    return {
      ...record,
      inbox: [...record.inbox, this.leadWake('report', why)],
    };
  }

  private async fire(
    record: Readonly<ProjectRecord>,
    fired: readonly ProjectWake[],
    toLeadWake: (wake: ProjectWake) => LeadWake,
  ): Promise<void> {
    const ids = new Set(fired.map((wake) => wake.id));
    await this.writeLeadAfter(
      await this.replace({
        ...record,
        wakes: record.wakes.filter((wake) => !ids.has(wake.id)),
        inbox: [...record.inbox, ...fired.map(toLeadWake)],
      }),
    );
  }

  private writeLeadAfter(record: ProjectRecord): Promise<ProjectRecord> {
    return this.writeLead(record).then(() => record);
  }

  private change<T>(work: () => T | Promise<T>): Promise<T> {
    const result = this.changing.then(work);
    this.changing = result.catch(() => undefined);
    return result;
  }

  private record(projectId: string): ProjectRecord {
    const record = this.records.find((candidate) => candidate.id === projectId);
    if (!record) throw new Error('That Project no longer exists.');
    return record;
  }

  private async replace(record: ProjectRecord, checkCurrent?: () => void): Promise<ProjectRecord> {
    const updatedAt = this.now();
    const next = reconcileWaiting({ ...record, updatedAt }, updatedAt);
    await this.save(
      this.records.map((known) => (known.id === next.id ? next : known)),
      next.id,
      checkCurrent,
    );
    return next;
  }

  private async save(
    records: ProjectRecord[],
    changedId: string,
    checkCurrent?: () => void,
  ): Promise<void> {
    await this.store.save(records, checkCurrent);
    this.records = records;
    for (const [gate, delivery] of this.gateDeliveries)
      if (!records.some((record) => ownsGate(record, gate))) delivery.abort();
    try {
      this.published(this.list());
    } catch (error) {
      console.warn('Project saved but its snapshot could not be published:', error);
    }
    for (const listener of this.listeners) {
      try {
        listener(changedId);
      } catch (error) {
        console.warn('Project saved but its change listener failed:', error);
      }
    }
  }

  private async savedPlan(projectId: string) {
    const file = await this.folder.readIfPresent(projectId, 'PLAN.md');
    const plan = file && parsePlan(file.content);
    return plan?.ok ? plan.value : undefined;
  }

  private async writeLead(record: ProjectRecord, plan?: ProjectPlan): Promise<void> {
    try {
      const content = renderLead(record, plan ?? (await this.savedPlan(record.id)));
      await this.folder.put(record.id, 'LEAD.md', content);
    } catch (error) {
      console.warn('Project saved but LEAD.md could not be refreshed:', error);
    }
  }
}

const waitingOrder: Record<ProjectWaiting['kind'], number> = {
  gate: 0,
  failure: 1,
  question: 2,
};

function sessionOwners(records: readonly ProjectRecord[]): Map<string, ProjectRecord> {
  const owners = new Map<string, ProjectRecord>();
  for (const record of records)
    for (const { appSessionId } of [
      record.lead,
      ...workersOf(record.tasks),
      ...record.tasks.flatMap(({ rescue }) => rescue ?? []),
    ])
      if (appSessionId && !owners.has(appSessionId)) owners.set(appSessionId, record);
  return owners;
}

export function workersOf(tasks: readonly ProjectTask[]) {
  return tasks.flatMap((task) => task.workers);
}

function mapWorkers(tasks: ProjectTask[], edit: (worker: ProjectWorker) => ProjectWorker) {
  return tasks.map((task) => {
    const workers = task.workers.map(edit);
    return workers.some((worker, i) => worker !== task.workers[i]) ? { ...task, workers } : task;
  });
}

function ownsGate(record: ProjectRecord, gate: Gate): boolean {
  const worker = record.tasks
    .find((t) => t.id === gate.taskId)
    ?.workers.find((w) => w.id === gate.workerId);
  return (
    record.archivedAt === undefined &&
    worker?.appSessionId === gate.appSessionId &&
    worker.assignmentId === gate.assignmentId &&
    (holdsSlot(worker) || (worker.state === 'done' && 'requestId' in gate.step))
  );
}

// A worker's failure asks about one stopped run. It goes once that run no
// longer holds the task: the worker ran again, a later worker is on the task,
// or the task is done. A start still settling has taken nothing yet.
function failureStands(record: ProjectRecord, item: Failure): boolean {
  if (item.workerId === undefined) return true;
  const task = record.tasks.find((t) => t.id === item.taskId);
  const run = task?.workers.find((w) => w.id === item.workerId);
  if (!task || !run) return false;
  if (run.pendingStart) return true;
  if (task.state === 'done' || run.state !== 'paused') return false;
  if (item.workerAppSessionId !== undefined && run.appSessionId !== item.workerAppSessionId)
    return false;
  return !task.workers
    .slice(task.workers.indexOf(run) + 1)
    .some((w) => !w.pendingStart && w.state !== 'done' && w.state !== 'stopped');
}

function taskState(task: ProjectTask, blocked: boolean): ProjectTaskState {
  if (task.state === 'done') return 'done';
  if (blocked) return 'waiting on you';
  if (!task.workers.length) return 'planned';
  if (task.workers.some((w) => w.state === 'working' || w.state === 'done')) return 'working';
  if (task.workers.some((w) => w.state === 'queued')) return 'queued';
  return 'paused';
}

function reconcileWaiting(record: ProjectRecord, now: number): ProjectRecord {
  const waiting = record.waiting
    .filter((item) => item.kind !== 'gate' || ownsGate(record, item))
    .filter((item) => item.kind !== 'failure' || failureStands(record, item))
    .sort((a, b) => waitingOrder[a.kind] - waitingOrder[b.kind] || a.createdAt - b.createdAt);
  const updated = mapWorkers(record.tasks, (worker) => {
    if (worker.commandGrants) {
      const grants =
        record.archivedAt === undefined && holdsSlot(worker) && worker.appSessionId
          ? worker.commandGrants
              .filter(
                (grant) => grant.assignmentId === worker.assignmentId && grant.expiresAt > now,
              )
              .slice(-COMMAND_GRANT_LIMIT)
          : [];
      if (!grants.length || grants.length !== worker.commandGrants.length) {
        worker = { ...worker };
        if (grants.length) worker.commandGrants = grants;
        else delete worker.commandGrants;
      }
    }
    const gated = waiting.some((item) => item.kind === 'gate' && item.workerId === worker.id);
    if (gated && worker.state === 'working')
      return { ...worker, state: 'waiting on you', resumeState: 'working' };
    if (!gated && worker.resumeState) {
      const { resumeState, ...rest } = worker;
      return { ...rest, state: resumeState };
    }
    return worker;
  });
  const tasks = updated.map((task) => {
    const items = waiting.filter((item) => item.taskId === task.id);
    const state = taskState(task, items.length > 0);
    const pendingQuestion = items.find((item) => item.kind === 'question')?.id;
    if (task.state === state && task.pendingQuestion === pendingQuestion) return task;
    const next = { ...task, state };
    if (pendingQuestion) next.pendingQuestion = pendingQuestion;
    else delete next.pendingQuestion;
    return next;
  });
  return { ...record, tasks, waiting };
}

/** One failure item per task, and one for the lead. */
function withoutHeldLead(record: Readonly<ProjectRecord>): ProjectRecord {
  const released = { ...record };
  delete released.heldLead;
  return released;
}

// A failed lead the user moves on from, as a restart would: its hold, its
// failure item (the one without a task) and a reset it waits for go.
function withoutLeadFailure(record: ProjectRecord): ProjectRecord {
  const held = record.heldLead;
  if (held === undefined || held !== record.lead.appSessionId) return record;
  return {
    ...withoutHeldLead(record),
    waiting: record.waiting.filter((item) => item.kind !== 'failure' || item.taskId !== undefined),
    wakes: record.wakes.filter((wake) => wake.kind !== 'time' || wake.resumes !== held),
  };
}

// A replaced lead that had a chat stays on the record, so the Project's conversation keeps its words.
function withLead(record: ProjectRecord, lead: ProjectLead): ProjectRecord {
  const { appSessionId } = record.lead;
  if (!appSessionId || appSessionId === lead.appSessionId) return { ...record, lead };
  const previous = { ...record.lead, appSessionId };
  return { ...record, lead, earlierLeads: [...(record.earlierLeads ?? []), previous] };
}

function interruptedStartText(taskId: string, { id, title }: ProjectWorker): string {
  const workerName = title ? `${title} (${taskId}/${id})` : `${taskId}'s worker ${id}`;
  return `DROIDEX stopped while ${workerName} was starting, so it cannot tell whether the worker began. Its worktree and brief are kept, and it will not be resumed or started again until you check it.`;
}

export function unsettledStartText(taskId: string, workerId: string, title?: string): string {
  const workerName = title ? `${title} (${taskId}/${workerId})` : `${taskId}'s worker ${workerId}`;
  return `${workerName} did not confirm its start, or could not be stopped after its start failed, so DROIDEX cannot tell whether it is running. Its worktree and brief are kept, and it will not be resumed or started again until you check it.`;
}

function startItemId(task: ProjectWorker): string {
  return `start-${task.assignmentId ?? task.id}`;
}

function holdsSlot(task: ProjectWorker): boolean {
  return (task.resumeState ?? task.state) === 'working';
}

function queuedWorkers(tasks: readonly ProjectTask[], settledOnly = false) {
  return workersOf(tasks)
    .filter(
      (worker) =>
        worker.state === 'queued' && worker.queuedLaunch && (!settledOnly || !worker.pendingStart),
    )
    .sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0))
    .map((worker) => worker.id);
}

export function isBlocked(tasks: readonly ProjectTask[], spec: { dependsOn?: string[] }) {
  return (
    spec.dependsOn?.some((id) => !tasks.some((task) => task.id === id && task.state === 'done')) ??
    false
  );
}

function reconcileTasks(record: ProjectRecord, plan: ProjectPlan): ProjectTask[] {
  for (const task of record.tasks) {
    if (plan.tasks.some((entry) => entry.id === task.id)) continue;
    if (task.state === 'waiting on you' || record.waiting.some((item) => item.taskId === task.id))
      throw new Error(`${task.id} is waiting on you, so it stays in the plan.`);
    if (task.workers.some(holdsSlot))
      throw new Error(`${task.id} still has a worker, so it stays in the plan.`);
    if (protectsTask(task))
      throw new Error(`${task.id} has a worker or is done, so it stays in the plan.`);
  }
  return plan.tasks.map(({ id, title, dependsOn }) => {
    const task = record.tasks.find((task) => task.id === id);
    const dependencies = dependsOn?.length ? dependsOn : undefined;
    if (!task)
      return {
        id,
        title,
        ...(dependencies && { dependsOn: dependencies }),
        state: 'planned',
        workers: [],
      };
    if (task.title === title && task.dependsOn?.join() === dependencies?.join()) return task;
    return { ...task, title, dependsOn: dependencies };
  });
}

function protectsTask(task: ProjectTask) {
  return task.workers.length > 0 || task.state === 'done';
}

export function checkReview(...args: Parameters<typeof reviewConflict>) {
  const conflict = reviewConflict(...args);
  if (conflict) throw new Error(conflict);
}

/** Why the candidate may not work on this task's harness: it would review its own build, or build what it reviews. */
export function reviewConflict(
  tasks: readonly ProjectTask[],
  plan: ProjectPlan,
  spec: ProjectPlan['tasks'][number],
  candidate: Pick<ProjectWorker, 'label' | 'harness'>,
): string | undefined {
  const isReviewer = (worker: Pick<ProjectWorker, 'label'>, task: ProjectPlan['tasks'][number]) =>
    worker.label.toLowerCase() === 'reviewer' || task.reviews !== undefined;
  const isBuilder = (worker: Pick<ProjectWorker, 'label'>, task: ProjectPlan['tasks'][number]) => {
    const role = worker.label.toLowerCase();
    return !isReviewer(worker, task) && role !== 'tester' && role !== 'qa';
  };
  const reviewer = isReviewer(candidate, spec);
  const builder = isBuilder(candidate, spec);
  for (const other of plan.tasks) {
    const workers = tasks.find((t) => t.id === other.id)?.workers ?? [];
    if (other.id === spec.id) {
      if (
        workers.some(
          (w) =>
            w.harness === candidate.harness &&
            ((reviewer && isBuilder(w, spec)) || (builder && isReviewer(w, spec))),
        )
      )
        return `${spec.id} needs different harnesses for builder and reviewer. Choose another harness.`;
    } else if ((reviewer && other.id === spec.reviews) || (builder && other.reviews === spec.id)) {
      if (
        other.harness === candidate.harness ||
        workers.some(
          (w) =>
            w.harness === candidate.harness &&
            (reviewer ? isBuilder(w, other) : isReviewer(w, other)),
        )
      )
        return `${spec.id} and ${other.id} need different harnesses for review. Choose another harness.`;
    }
  }
}

/** `moving` is the task whose harness the user's move tap changes. */
function checkPlanEdits(
  record: ProjectRecord,
  plan: ProjectPlan,
  previous: ProjectPlan | undefined,
  moving?: string,
) {
  for (const task of record.tasks) {
    if (!protectsTask(task)) continue;
    const next = plan.tasks.find((entry) => entry.id === task.id);
    if (!next) continue;
    const old = previous?.tasks.find((entry) => entry.id === task.id);
    for (const worker of task.workers) checkReview(record.tasks, plan, next, worker);
    const state = task.state;
    if (old && next.harness !== old.harness && task.id !== moving)
      throw new Error(
        `${task.id} has run on ${harnessNames[old.harness]}. Changing its harness needs the user's tap: use move_task.`,
      );
    if (old && state === 'done' && next.doneWhen !== old.doneWhen)
      throw new Error(`${task.id} is done; its done-when stays as it was.`);
    if ((state === 'done' || task.workers.some(holdsSlot)) && isBlocked(record.tasks, next))
      throw new Error(`${task.id} has already started and cannot wait for unfinished work.`);
  }
}

function view(record: ProjectRecord, folder: string): ProjectView {
  return {
    id: record.id,
    name: record.name,
    goal: record.goal,
    cwd: record.cwd,
    folder,
    ...(record.integrationBranch && { integrationBranch: record.integrationBranch }),
    lead: record.lead,
    ...(record.earlierLeads && { earlierLeads: record.earlierLeads }),
    tasks: record.tasks.map(
      ({ id, title: planTitle, state, workers, resolvedSummary, resolvedAt }) => {
        // Only a record older than titles whose PLAN.md is gone has none.
        const title = planTitle ?? id;
        return {
          id,
          title,
          state,
          ...(resolvedSummary && { resolvedSummary }),
          ...(resolvedAt && { resolvedAt }),
          workers: workers.map(
            ({
              id,
              title: workerTitle,
              label,
              harness,
              state,
              modelId,
              appSessionId,
              pullRequestUrl,
              lastReport,
              reportedAt,
              changedFiles,
              worktree,
              baseCommit,
            }) => ({
              id,
              title: workerTitle ?? title,
              label,
              harness,
              state,
              ...(modelId && { modelId }),
              ...(appSessionId && { appSessionId }),
              ...(pullRequestUrl && { pullRequestUrl }),
              ...(lastReport && { lastReport }),
              ...(reportedAt !== undefined && { reportedAt }),
              ...(changedFiles !== undefined && { changedFiles }),
              ...(worktree && baseCommit && { baseCommit }),
            }),
          ),
        };
      },
    ),
    // A gate exposes the worker's request it holds, or only the command from its step.
    waiting: record.waiting.map((item) => ({
      id: item.id,
      kind: item.kind,
      ...(item.taskId ? { taskId: item.taskId } : {}),
      ...(item.workerId ? { workerId: item.workerId } : {}),
      text: item.text,
      options: item.options,
      ...(item.kind === 'gate' && 'requestId' in item.step ? { request: item.step } : {}),
      ...(item.kind === 'gate' && 'command' in item.step && item.step.command
        ? { command: item.step.command }
        : {}),
      createdAt: item.createdAt,
    })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.archivedAt === undefined ? {} : { archivedAt: record.archivedAt }),
  };
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );
}

function gateControlledAction(gate: Gate): ControlledActionRequest {
  const step = gate.step;
  if ('requestId' in step) {
    return {
      kind: 'approve_gate',
      taskId: gate.taskId,
      workerId: gate.workerId,
      text: [gate.text, step.detail, step.diff].filter(Boolean).join('\n'),
    };
  }
  return {
    kind: 'approve_gate',
    taskId: gate.taskId,
    workerId: gate.workerId,
    touchesMerge: step.kind === 'merge-to-main',
    touchesPublish: step.kind === 'deploy',
    touchesDelete: step.kind === 'delete',
    touchesOutbound: step.kind === 'send-outside',
    text: [gate.text, step.what, step.command, step.why].filter(Boolean).join('\n'),
  };
}
