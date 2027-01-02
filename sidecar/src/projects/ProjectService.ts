import { ProjectLeadStore } from './ProjectLeadStore.js';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { DedicatedRootLease, DedicatedRootOptions } from '../dedicatedDir/index.js';
import {
  ProjectFirstMateDirectory,
  type ProjectFirstMateDirectoryOptions,
} from './firstMateDirectory.js';
import { FirstMateMemoryStore } from './firstMateMemory.js';
import {
  SEALED_PROJECT_ACCESS,
  type ProjectAccessChange,
  type ProjectPreferenceChange,
  type ProjectConditionInput,
  type ProjectDetailView,
  type ProjectFileEntry,
  type ProjectLead,
  type ProjectMark,
  type ProjectPlan,
  type ProjectReach,
  type ProjectView,
  type ProviderKind,
  type UnreadableProject,
} from '@droidex/protocol';

import { DispatchSettingsFile } from './dispatchSettings.js';
import { planChanges } from './planChanges.js';
import { lastUsed, settledStops, withRoute } from './dispatchStops.js';
import {
  briefForStart,
  parsePlan,
  renderBrief,
  renderLead,
  renderPlan,
  renderTeam,
  type Handoff,
} from './formats.js';
import {
  accessOf,
  changedAccess,
  libraryReachOf,
  OPEN_TO_BOTS,
  ProjectAccessFile,
  reachOf,
  type Visitor,
} from './projectAccess.js';
import type { LibraryReach } from '../library/libraryReach.js';
import { fileVersion, ProjectFolder, workerFolder } from './projectFolder.js';
import type { MemberGate } from './gateApproval.js';
import { copyProjectFileReadOnly, CrossProjectAccessError } from './projectIsolation.js';
import {
  previewProjectWorktreesReadOnly,
  type WorktreeCleanupPreviewResult,
} from './projectCleanupPreview.js';
import { ProjectCleanupConsent, type CleanupScope } from './projectCleanupConsent.js';
import {
  inspectProjectCleanup,
  precedingRegistration,
  withWorkerCleanup,
} from './projectCleanupPlan.js';
import type { LeadStatePacket } from './projectMessages.js';
import {
  applyConditionEvidenceToRecord,
  applyMergeProofForConditionToRecord,
  applyTaskCommitToRecord,
  applyTaskRevisionBumpToRecord,
  invalidateConditionsForPlanChanges,
  revalidateIndependentReviews,
  verifyMergeProofInRepo,
  type MergeProofInput,
} from './projectProofs.js';
import {
  anchorEvidence,
  observedMergeInput,
  refreshAcceptance,
  type ArtifactSource,
  verifiedEvidence,
  verifyCommit,
} from './projectEvidence.js';
import { unreadableProjects } from './unreadableProjects.js';
import {
  ProjectStore,
  type DowngradeReconciliationReport,
  type QuarantinedProject,
} from './projectStore.js';
import {
  appendDeliveryEventToRecord,
  baseLeadDeliveryState,
  buildLeadReplacedDeliveryState,
  LeadStateUnconfirmedError,
  ProjectRecoveryCoordinator,
  type LeadDeliveryConfirmationResult,
  type PrepareLeadPacketOptions,
} from './projectRecovery.js';
import {
  evaluateActionAgainstRestrictions,
  isTrustedUserSource,
  ProjectRestrictionCoordinator,
  RestrictionPersistenceError,
  RestrictionViolationError,
  UntrustedAuthorizationError,
  type ActionRuleEvaluation,
  type ControlledActionRequest,
  type TrustedUserMessageInput,
  type TrustedUserMessageResult,
} from './projectRestrictions.js';
import { environmentChanged, isEnvironmentChange, readEnvironment } from './projectEnvironment.js';
import { changedPreferences } from './projectPreferences.js';
import { newTidy } from './projectTidy.js';
import { teamForAgent } from './projectMemory.js';
import { ProjectMemoryStore, type ProjectMemoryLibrary } from './ProjectMemoryStore.js';
import {
  applyGateAnswerToRecord,
  areTaskBoundConditionsSatisfied,
  buildFinishedWorkerStartTasks,
  buildNextWakesList,
  buildFailureOffer,
  buildPendingWorkerStart,
  buildProjectDetail,
  buildProjectOverview,
  buildStorageDiagnostics,
  buildUpdatedConditionsWithRevision,
  checkPlanEdits,
  checkReview,
  conditionRevisionHighWater,
  gateControlledAction,
  holdsSlot,
  inspectProjectStorage,
  interruptedStartText,
  isBlocked,
  isConditionEffectivelySatisfied,
  mapWorkers,
  mergeTaskBasis,
  ownsGate,
  projectView,
  queuedWorkers,
  reconcileRecordsOnOpen,
  reconcileTasks,
  reconcileWaiting,
  requeuePausedWorker,
  releasedWorker,
  reviewConflict,
  applyWorkerReport,
  rollbackGateAnswerToRecord,
  sessionOwners,
  startItemId,
  unsettledStartText,
  validateAndBuildWorkerAdmission,
  validateTaskResolution,
  withLead,
  withoutHeldLead,
  withoutLeadFailure,
  workersOf,
  saveReportFollowUp,
  type Gate,
  type ProjectServiceInspection,
  type ProjectStorageDiagnostics,
  type WorkerAdmission,
  type WorkerLaunchInput,
} from './projectStateHelpers.js';
import { landingKey, type Landing } from './taskLanding.js';
export {
  checkReview,
  isBlocked,
  LeadStateUnconfirmedError,
  reviewConflict,
  unsettledStartText,
  workersOf,
};
export type {
  LeadDeliveryConfirmationResult,
  ProjectServiceInspection,
  ProjectStorageDiagnostics,
  TrustedUserMessageInput,
  TrustedUserMessageResult,
};
import { createIntegrationWorkspace, removeThreadWorkspace } from './threadWorkspace.js';
import { measureWorkerChanges, workerDiff } from './workerDiff.js';
import type {
  AcceptanceCondition,
  ContributorIdentity,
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
  TrackedActionOutcome,
  TrustedUserSource,
  UntrustedSource,
  UserDecision,
  WakeRequest,
  WorkerRequest,
  WorkerFailure,
  WorktreeRegistration,
  WorkerReportFollowUp,
  StopsChange,
} from './types.js';
import { harnessNames } from '../providers/harnessNames.js';

/** How the first wake of a lead chat that takes over starts, which the chat reads as that (projectTranscript.tsx). */
export const NEW_LEAD = "You are the Project's lead now";
const STORED_WAKE_LIMIT = 5;
export const MAX_WAKE_MINUTES = 24 * 60;
export const WAKE_TOO_LATE =
  "Wakes can be at most 24 hours ahead. Set a later one when you're next woken.";
const INBOX_LIMIT = 100;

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

// A held step's first line is the wait line, which the Project and the Bot read, so
// it says what and why in plain words. The command is for the approval card only.
function heldStepText(who: string, gate: Exclude<MemberGate, 'none'>, detail: string): string {
  if (gate === 'unreadable')
    return `${who} needs your approval: DROIDEX could not tell what this step would do.`;
  if (gate.kind === 'outside-folders')
    return [
      `${who} wants to change a file outside its folders, which only you can allow.`,
      `File: ${gate.detail}`,
      ...(gate.command ? [`Command: ${gate.command.trim().replaceAll('\n', ' ⏎ ')}`] : []),
      'Why: it is not in the folders this Project may change. Allowing it covers this one step.',
    ].join('\n');
  // The whole request where it holds the command, so the card shows it once.
  const command = detail.includes(gate.detail) ? detail : gate.detail;
  return [
    `${who} wants to ${gateActions[gate.kind]}, which only you can allow.`,
    `Command: ${command.trim().replaceAll('\n', ' ⏎ ')}`,
    'Why: DROIDEX stops an agent before this kind of step so you can check it first.',
  ].join('\n');
}

type BoundWorkerAdmission = WorkerAdmission & {
  brief: string;
  settle: (outcome: 'accepted' | 'refused' | 'unknown') => Promise<void>;
};

type WorkerLaunch = WorkerLaunchInput;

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
  mark?: ProjectMark;
  openToBots?: true;
}

type ProjectsPublished = (projects: ProjectView[], unreadable: UnreadableProject[]) => void;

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
    {
      status: 'starting' | 'accepted' | 'refused';
      removeUnstartedWorktree?: () => Promise<void>;
      worktreeRegistration?: WorktreeRegistration;
    }
  >();
  /** Wakes the lead was sent. One whose removal failed to save stays here, so it is never sent again. */
  private readonly sentWakes = new Set<string>();
  private readonly claimedWakeIds = new Map<string, Map<string, 'live' | 'retired'>>();
  /** Each Project's last wakes a lead turn took, which go back to the inbox if that turn fails. */
  private readonly leadBatches = new Map<string, { lead?: string; wakes: LeadWake[] }>();
  private readonly deliveredAnswers = new Set<string>();
  private readonly gateStops = new WeakMap<ProjectWorker, symbol>();
  private readonly gateDeliveries = new Map<Gate, AbortController>();
  private readonly cleanupConsent = new ProjectCleanupConsent();
  private readonly restrictionCoordinator = new ProjectRestrictionCoordinator();
  private readonly recoveryCoordinator = new ProjectRecoveryCoordinator();
  /** The Project of every session in `records`, read once per save since a list asks for each chat. */
  private owners?: { records: ProjectRecord[]; bySession: Map<string, ProjectRecord> };

  private library?: ArtifactSource & ProjectMemoryLibrary;
  readonly memory: ProjectMemoryStore;
  readonly firstMate: FirstMateMemoryStore;
  readonly leadSessions: ProjectLeadStore;
  /** The work levels every Project shares. */
  readonly dispatch: DispatchSettingsFile;

  private constructor(
    private readonly store: ProjectStore,
    private readonly folder: ProjectFolder,
    private records: ProjectRecord[],
    private readonly published: ProjectsPublished,
    private readonly now: () => number,
    private readonly quarantined: readonly QuarantinedProject[],
    private readonly diagnostics: ProjectStorageDiagnostics,
    private readonly accessFile: ProjectAccessFile,
    firstMateDirectory: ProjectFirstMateDirectory,
  ) {
    this.dispatch = new DispatchSettingsFile(join(folder.rootDir(), 'dispatch.json'));
    this.leadSessions = new ProjectLeadStore(folder, {
      change: (edit) => this.change(edit),
      leadRecord: (id) => this.leadRecord(id),
      find: (id) => this.find(id),
      replace: (record, check) => this.replace(record, check),
      now,
    });
    this.firstMate = new FirstMateMemoryStore(firstMateDirectory, {
      change: (edit) => this.change(edit),
      record: (id) => this.record(id),
      leadRecord: (id) => this.leadRecord(id),
      find: (id) => this.find(id),
      folder,
    });
    this.memory = new ProjectMemoryStore(folder, {
      change: (edit) => this.change(edit),
      record: (id) => this.record(id),
      leadRecord: (id) => this.leadRecord(id),
      replace: (record, check) => this.replace(record, check),
      assertLeadStateConfirmed: (id) => {
        this.assertLeadStateConfirmed(id, 'remember');
      },
      library: () => this.library,
      now,
    });
  }

  /** Pure read-only inspection of Projects storage without writing, repairing, or migrating. */
  static inspectReadOnly(
    root: string,
    now: () => number = () => Date.now(),
  ): Promise<ProjectServiceInspection> {
    return inspectProjectStorage(
      new ProjectStore(join(root, 'records.json'), { now }),
      new ProjectFolder(root),
    );
  }

  /** `root` is `<profile>/projects`; `published` receives the list after every record change. */
  static async open(
    root: string,
    published: ProjectsPublished,
    now: () => number = () => Date.now(),
    options?: { dedicatedRoot?: DedicatedRootOptions; lease?: DedicatedRootLease },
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
    const folder = new ProjectFolder(root);
    const firstMateOpts: ProjectFirstMateDirectoryOptions = {
      profileDir: dirname(root),
      ...options?.dedicatedRoot,
      ...(options?.lease ? { lease: options.lease } : {}),
    };
    const [accessFile, firstMateDirectory] = await Promise.all([
      ProjectAccessFile.open(root),
      ProjectFirstMateDirectory.open(firstMateOpts),
    ]);
    const service = new ProjectService(
      store,
      folder,
      inspection.records,
      published,
      now,
      inspection.quarantinedProjects,
      buildStorageDiagnostics(inspection),
      accessFile,
      firstMateDirectory,
    );
    await service.recoverHandoff();
    // Never silently overwrite a truncated/corrupt records.json during snapshot-recovered open.
    const reconciled = await reconcileRecordsOnOpen(inspection.records, folder, now);
    const opened = service.accessFile.openLooseFiles(inspection.records);
    if ((reconciled || opened) && !inspection.recoveredFromSnapshots)
      await store.save(inspection.records);
    await service.accessFile.looseFilesDone();
    return service;
  }

  quarantinedProjects(): readonly QuarantinedProject[] {
    return this.quarantined;
  }

  unreadable(): UnreadableProject[] {
    return unreadableProjects(this.quarantined, this.store.quarantinedLegacyPath);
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
    return this.restrictionCoordinator.unsavedHold(projectId);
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
    return this.restrictionCoordinator.actionOutcomes(this.find(projectId), projectId);
  }

  private effectiveRuleState(projectId: string) {
    return this.restrictionCoordinator.effectiveState(this.find(projectId), projectId);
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
   * Synchronously enforces current restrictions and delivery confirmation before/after async prep, claim, and dispatch.
   * Records a `blocked` audit entry and throws when refused.
   */
  assertActionAllowed(
    projectId: string,
    action: ControlledActionRequest,
    options: { skipLeadConfirmation?: boolean } = {},
  ): ActionRuleEvaluation {
    if (action.kind !== 'local_read' && !options.skipLeadConfirmation) {
      this.assertLeadStateConfirmed(projectId, action.kind);
    }
    const evaluation = this.evaluateAction(projectId, action);
    if (!evaluation.allowed) {
      const reason = evaluation.reason ?? `Action "${action.kind}" blocked by active restriction.`;
      this.restrictionCoordinator.appendLiveOutcome(projectId, {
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
    this.restrictionCoordinator.appendLiveOutcome(projectId, entry);
    await this.change(async () => {
      const record = this.find(projectId);
      if (!record || this.restrictionCoordinator.unsavedHold(projectId)) return;
      const merged = this.restrictionCoordinator.mergeOutcomes(record, projectId);
      const saved = await this.replace({ ...record, actionOutcomes: merged });
      this.restrictionCoordinator.clearPersistedLiveOutcomes(projectId, saved.actionOutcomes);
    }).catch(() => undefined);
    return entry;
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
  rejectUntrustedAuthorization(_projectId: string, source: UntrustedSource, detail: string): never {
    throw new UntrustedAuthorizationError(
      source,
      `Refused authorization/rule change from untrusted source "${source}": ${detail}`,
    );
  }

  leadDeliveryState(projectId: string): LeadDeliveryState | undefined {
    return this.recoveryCoordinator.stateOf(this.find(projectId));
  }

  private appendDeliveryEvent(
    record: ProjectRecord,
    kind: LeadStateEvent['kind'],
    summary: string,
    messageId?: string,
    bumpTaskRevision = false,
  ): ProjectRecord {
    return appendDeliveryEventToRecord(
      record,
      kind,
      summary,
      Math.max(record.ruleRevision ?? 0, this.effectiveRuleRevision(record.id)),
      this.now(),
      messageId,
      bumpTaskRevision,
    );
  }

  isLeadStateConfirmed(projectId: string, recipientAppSessionId?: string) {
    return this.recoveryCoordinator.isConfirmed(this.find(projectId), recipientAppSessionId);
  }

  assertLeadStateConfirmed(
    projectId: string,
    action: string,
    recipientAppSessionId?: string,
  ): void {
    const check = this.isLeadStateConfirmed(projectId, recipientAppSessionId);
    if (check.confirmed) return;
    const reason = check.reason ?? 'unconfirmed';
    const compactionSeq = check.state?.compactionSeq ?? 0;
    const leadGeneration = check.state?.leadGeneration ?? 0;
    const ruleRevision = this.effectiveRuleRevision(projectId);
    const message = `Controlled action "${action}" blocked until lead confirms complete state delivery (reason=${reason}, compactionSeq=${String(compactionSeq)}, leadGeneration=${String(leadGeneration)}, ruleRevision=${String(ruleRevision)}). Read-only inspection, pause, and revocation remain allowed.`;
    this.restrictionCoordinator.appendLiveOutcome(projectId, {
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
    const nextState = this.recoveryCoordinator.stageInvalidation(
      record,
      reason,
      this.effectiveRuleRevision(projectId),
      this.now(),
      options,
    );
    return this.change(async () => {
      const latest = this.find(projectId);
      if (!latest || latest.archivedAt !== undefined) return nextState;
      const currentOverlay = this.recoveryCoordinator.stateOf(latest) ?? nextState;
      const saved = await this.replace({ ...latest, leadDelivery: currentOverlay });
      this.recoveryCoordinator.clearOverlay(projectId, currentOverlay);
      return saved.leadDelivery ?? currentOverlay;
    });
  }

  setLeadSignalReliability(
    projectId: string,
    reliability: LeadDeliverySignalReliability,
  ): Promise<LeadDeliveryState> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const nextState: LeadDeliveryState = {
        ...baseLeadDeliveryState(record, this.recoveryCoordinator.stateOf(record), this.now()),
        signalReliability: reliability,
        updatedAt: this.now(),
      };
      this.recoveryCoordinator.setOverlay(projectId, nextState);
      const saved = await this.replace({ ...record, leadDelivery: nextState });
      this.recoveryCoordinator.clearOverlay(projectId, nextState);
      return saved.leadDelivery ?? nextState;
    });
  }

  prepareLeadDeliveryPacket(
    projectId: string,
    options: PrepareLeadPacketOptions = {},
  ): Promise<LeadStatePacket> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const planFile = await this.folder.readIfPresent(projectId, 'PLAN.md');
      const parsedPlan = planFile ? parsePlan(planFile.content) : undefined;
      const { packet, nextState } = this.recoveryCoordinator.preparePacket({
        record,
        rules: this.effectiveRuleState(projectId),
        plan: parsedPlan?.ok ? parsedPlan.value : undefined,
        planVersion: planFile?.version,
        now: this.now(),
        options,
      });
      await this.replace({ ...record, leadDelivery: nextState });
      this.recoveryCoordinator.clearOverlay(projectId, nextState);
      return packet;
    });
  }

  /**
   * Synchronously validates and stages a confirmed delivery overlay without waiting on disk I/O,
   * so the immediately following `settleLeadWake` persists both inbox and confirmation in one save.
   */
  stageLeadDeliveryConfirmation(
    projectId: string,
    key: LeadDeliveryConfirmationKey,
  ): LeadDeliveryConfirmationResult {
    const record = this.find(projectId);
    if (!record || record.archivedAt !== undefined)
      return { accepted: false, reason: 'project-inactive' };
    const outcome = this.recoveryCoordinator.validateAndBuildConfirmation({
      record,
      key,
      effectiveRuleRevision: this.effectiveRuleRevision(projectId),
      now: this.now(),
    });
    if (!outcome.ok) return outcome.result;
    return { accepted: true, confirmed: outcome.nextState.confirmed };
  }

  confirmLeadDelivery(
    projectId: string,
    key: LeadDeliveryConfirmationKey,
  ): Promise<LeadDeliveryConfirmationResult> {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined)
        return { accepted: false, reason: 'project-inactive' };
      const outcome = this.recoveryCoordinator.validateAndBuildConfirmation({
        record,
        key,
        effectiveRuleRevision: this.effectiveRuleRevision(projectId),
        now: this.now(),
      });
      if (!outcome.ok) return outcome.result;
      await this.replace({ ...record, leadDelivery: outcome.nextState });
      this.recoveryCoordinator.clearOverlay(projectId, outcome.nextState);
      return { accepted: true, confirmed: outcome.nextState.confirmed };
    });
  }

  rejectNonDeliveryConfirmation(
    _projectId: string,
    source: 'tool-return' | 'model-self-claim' | 'stale-receipt',
    detail: string,
  ): LeadDeliveryConfirmationResult {
    return { accepted: false, reason: `ignored-${source}: ${detail}` };
  }

  private stageTrustedRestriction(projectId: string, input: TrustedUserMessageInput) {
    const record = this.find(projectId);
    const staged = this.restrictionCoordinator.stageTrustedInput(
      record,
      projectId,
      input,
      this.now(),
    );
    if (staged.batch && record) {
      for (const [gate, controller] of this.gateDeliveries) {
        if (
          record.waiting.includes(gate) &&
          !this.evaluateAction(projectId, gateControlledAction(gate)).allowed
        )
          controller.abort();
      }
    }
    return staged;
  }

  private applyStagedBatchToRecord(
    record: ProjectRecord,
    batch: NonNullable<ReturnType<ProjectService['stageTrustedRestriction']>['batch']>,
  ): ProjectRecord {
    const next = this.restrictionCoordinator.applyBatchToRecord(record, batch, this.now());
    return this.appendDeliveryEvent(
      next,
      'restriction',
      `Restriction rev ${String(next.ruleRevision ?? batch.ruleRevision)}: ${batch.decision.verbatim}`,
      batch.messageId,
    );
  }

  private async runWithStagedRestriction<T>(
    projectId: string,
    staged: ReturnType<ProjectService['stageTrustedRestriction']> | undefined,
    verbatimText: string,
    work: (applyRules: (record: ProjectRecord) => ProjectRecord) => Promise<T>,
  ): Promise<T> {
    try {
      const result = await work((record) =>
        staged?.batch ? this.applyStagedBatchToRecord(record, staged.batch) : record,
      );
      if (staged?.batch) {
        const latest = this.find(projectId);
        this.restrictionCoordinator.clearPersistedLiveOutcomes(projectId, latest?.actionOutcomes);
        this.restrictionCoordinator.settleOverlay(projectId, staged.batch, undefined, latest);
      }
      return result;
    } catch (error) {
      if (staged?.batch) {
        this.restrictionCoordinator.settleOverlay(projectId, staged.batch, error);
        throw new RestrictionPersistenceError(
          projectId,
          staged.batch.ruleRevision,
          `Restriction "${verbatimText}" could not be saved (${error instanceof Error ? error.message : String(error)}). Affected capabilities remain paused until saved.`,
          error,
        );
      }
      throw error;
    }
  }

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
    return this.change(() =>
      this.runWithStagedRestriction(projectId, staged, input.text, async (applyRules) => {
        const saved = await this.replace(applyRules(this.leadRecord(projectId)));
        await this.writeLead(saved);
        return {
          messageId: batch.messageId,
          ruleRevision: saved.ruleRevision ?? batch.ruleRevision,
          addedRestrictions: batch.restrictions,
          decision: batch.decision,
          deduplicated: false,
        };
      }),
    );
  }

  retryPendingRestrictionSave(
    projectId: string,
  ): Promise<{ saved: boolean; ruleRevision: number }> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const built = this.restrictionCoordinator.buildRetrySaveRecord(record, this.now());
      if (!built) return { saved: true, ruleRevision: this.effectiveRuleRevision(projectId) };
      const saved = await this.replace(built.next);
      this.restrictionCoordinator.clearOverlay(projectId);
      this.restrictionCoordinator.clearPersistedLiveOutcomes(projectId, saved.actionOutcomes);
      await this.writeLead(saved);
      return { saved: true, ruleRevision: saved.ruleRevision ?? built.ruleRevision };
    });
  }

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
    // Validate trusted source synchronously before entering change queue.
    const rawSource: string = input.source;
    if (!isTrustedUserSource(rawSource)) {
      throw new UntrustedAuthorizationError(
        rawSource,
        `Untrusted source "${rawSource}" cannot clarify or change restrictions.`,
      );
    }
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const { next, nextRevision, decision } = this.restrictionCoordinator.buildClarificationUpdate(
        record,
        restrictionId,
        input,
        this.effectiveRuleRevision(projectId),
        this.now(),
      );
      const saved = await this.replace(
        this.appendDeliveryEvent(
          next,
          'decision',
          `Decision (${decision.kind}, rev ${String(nextRevision)}): ${decision.verbatim}`,
          decision.messageId,
        ),
      );
      await this.writeLead(saved);
      return { ruleRevision: nextRevision, restrictions: saved.restrictions ?? [] };
    });
  }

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
    return this.change(() => {
      if (options.explicitlySelectedByUser && sourceProjectId !== targetProjectId)
        this.record(sourceProjectId);
      const target = options.explicitlySelectedByUser
        ? this.leadRecord(targetProjectId)
        : this.record(targetProjectId);
      return copyProjectFileReadOnly({
        folder: this.folder,
        sourceProjectId,
        sourcePath,
        target,
        targetSlug,
        explicitlySelectedByUser: options.explicitlySelectedByUser,
        projectSharedTeam: teamForAgent,
        now: this.now(),
        replace: (next) => this.replace(next),
      });
    });
  }

  requestLedgerPath(): string {
    return join(this.folder.rootDir(), 'request-ledger.json');
  }

  conditionRevision(projectId: string): number {
    return conditionRevisionHighWater(this.record(projectId));
  }

  readDetail(projectId: string): ProjectDetailView {
    const record = this.record(projectId);
    const delivery = this.leadDeliveryState(projectId);
    const confirmed = this.isLeadStateConfirmed(projectId, record.lead.appSessionId).confirmed;
    return buildProjectDetail(record, {
      ruleRevision: this.effectiveRuleRevision(projectId),
      activeRestrictions: this.activeRestrictions(projectId),
      allRestrictions: this.allRestrictions(projectId),
      decisions: this.userDecisions(projectId),
      actionOutcomes: this.actionOutcomes(projectId),
      unsavedRestrictionHold: this.unsavedRestrictionHold(projectId),
      leadDelivery: delivery,
      leadDeliveryConfirmed: confirmed,
      quarantinedCount: this.quarantined.length,
    });
  }

  updateConditionsWithRevision(
    projectId: string,
    expectedRevision: number,
    inputs: readonly ProjectConditionInput[],
  ): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const { conditions, conditionRevision } = buildUpdatedConditionsWithRevision(
        record,
        expectedRevision,
        inputs,
        this.now(),
      );
      // D3: if a task was already `done` and new/tightened bound conditions are no longer satisfied,
      // mark it stale-revision immediately so dependent downstream tasks are blocked.
      const tasks = record.tasks.map((task) => {
        if (task.state !== 'done') return task;
        if (!areTaskBoundConditionsSatisfied(conditions, task.id)) {
          return { ...task, verificationStatus: 'stale-revision' as const };
        }
        return task;
      });
      const saved = await this.replace({ ...record, conditionRevision, conditions, tasks });
      await this.writeLead(saved);
      return this.view(saved);
    });
  }

  private view(record: ProjectRecord): ProjectView {
    return projectView(
      record,
      this.folder.folder(record.id),
      buildProjectOverview(record, {
        ruleRevision: this.effectiveRuleRevision(record.id),
        activeRestrictions: this.activeRestrictions(record.id),
        unsavedRestrictionHold: this.unsavedRestrictionHold(record.id),
        quarantinedCount: this.quarantined.length,
      }),
    );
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

  /** The Project a chat is or was part of, also a deleted one. No agent outside it lists or reads the chat. */
  projectIdOfChat(appSessionId: string): string | undefined {
    return (
      this.sessionsOfRecords().get(appSessionId)?.id ??
      this.accessFile.formerProjectOf(appSessionId)
    );
  }

  /** Chats the Project had that its record no longer names, as a restarted worker's. */
  formerChatsOf(projectId: string): string[] {
    return this.accessFile.formerChatsOf(projectId);
  }

  /** Who a chat outside the Bots is to the Projects: its own Project while that exists, else an ordinary chat. */
  visitorOf(appSessionId: string): Visitor {
    const projectId = this.projectIdOfChat(appSessionId);
    return projectId !== undefined && this.find(projectId)
      ? { by: 'project', projectId }
      : { by: 'chat' };
  }

  /** The Project whose lead, worker or rescue this session is; the Library files its work under it. */
  projectForSession(appSessionId: string): { id: string; title: string } | undefined {
    const record = this.sessionsOfRecords().get(appSessionId);
    return record && { id: record.id, title: record.name };
  }

  private sessionsOfRecords(): Map<string, ProjectRecord> {
    if (this.owners?.records !== this.records)
      this.owners = { records: this.records, bySession: sessionOwners(this.records) };
    return this.owners.bySession;
  }

  /** What the visitor may do with the Project, now. A deleted one is no one's. */
  reach(projectId: string, visitor: Visitor): ProjectReach {
    const record = this.find(projectId);
    return record ? reachOf(record, visitor) : 'none';
  }

  libraryReach(visitor: Visitor): LibraryReach {
    return libraryReachOf(this.records, visitor);
  }

  setAccess(projectId: string, change: ProjectAccessChange): Promise<ProjectView> {
    return this.change(async () => {
      const record = this.record(projectId);
      const access = changedAccess(accessOf(record), change);
      return this.view(await this.replace({ ...record, access }));
    });
  }

  async environment(projectId: string) {
    return readEnvironment(this.record(projectId));
  }

  /** The Project's own files a member may edit: its task's and the shared notes. */
  memberFiles(projectId: string, taskId: string): string[] {
    const folder = this.folder.folder(projectId);
    return [join(folder, 'tasks', taskId), join(folder, 'notes')];
  }

  setPreferences(projectId: string, change: ProjectPreferenceChange): Promise<ProjectView> {
    return this.change(async () => {
      if (isEnvironmentChange(change)) {
        const changed = await environmentChanged(this.record(projectId), change);
        return this.view(await this.replace(changed));
      }
      const { record, tell } = changedPreferences(this.record(projectId), change, this.now());
      // An archived Project takes no wake.
      const wake = tell && record.archivedAt === undefined && this.leadWake('report', tell);
      const inbox = wake
        ? this.appendWake(record, wake, change.kind === 'unattended')
        : record.inbox;
      const saved = await this.replace({ ...record, inbox });
      await this.writeLeadAfter(saved);
      return this.view(saved);
    });
  }

  /** Once: a Project from before grants were kept stays open to the Bot that could reach it then. */
  upgradeAccess(firstBotId: string): Promise<void> {
    return this.change(async () => {
      if (this.accessFile.upgraded) return;
      const access = { ...SEALED_PROJECT_ACCESS, bots: { [firstBotId]: 'message' as const } };
      for (const record of this.records)
        if (!record.access)
          await this.save(
            this.records.map((known) => (known.id === record.id ? { ...known, access } : known)),
            record.id,
          );
      await this.accessFile.setUpgraded();
    });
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
        this.recoveryCoordinator.setOverlay(projectId, updatedDelivery);
        nextRecord = { ...nextRecord, leadDelivery: updatedDelivery };
      }
      const saved = await this.replace(nextRecord, checkCurrent);
      this.recoveryCoordinator.clearOverlay(projectId, nextRecord.leadDelivery);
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
      const record: ProjectRecord = {
        id,
        name,
        goal: input.goal,
        cwd: integration?.folder ?? input.cwd,
        ...(integration ? { integrationBranch: integration.branch } : { hasGit: false }),
        access: input.openToBots ? OPEN_TO_BOTS : SEALED_PROJECT_ACCESS,
        tidy: newTidy(time),
        lead: input.lead,
        ...(input.mark && { mark: input.mark }),
        tasks: [],
        wakes: [],
        inbox: [],
        waiting: [],
        ...this.restrictionCoordinator.buildGoalRestrictions(id, input.goal, time),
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
        await this.firstMate.onProjectCreated(record.id, record.name);
        await this.save([record, ...this.records], record.id, requireCurrent);
      } catch (error) {
        if (integration) await removeThreadWorkspace(input.cwd, integration).catch(() => undefined);
        await this.firstMate.onProjectDeleted(record.id).catch(() => undefined);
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
      await this.firstMate.onProjectRenamed(projectId, trimmed);
      await this.writeLead(record);
      return this.view(record);
    });
  }

  /** Saves a change to a Project not archived, to its stops or tidy-up; `tell` wakes the lead. */
  changeStops(projectId: string, change: StopsChange, checkCurrent?: () => void): Promise<boolean> {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.find(projectId);
      const next = record && record.archivedAt === undefined ? change(record) : undefined;
      if (!next) return false;
      const { tell } = next;
      const inbox = tell
        ? this.appendWake(next.record, this.leadWake(next.as ?? 'report', tell))
        : next.record.inbox;
      await this.writeLeadAfter(await this.replace({ ...next.record, inbox }, checkCurrent));
      return true;
    });
  }

  modelsLastUsed(): Map<string, number> {
    return lastUsed(this.records);
  }

  setLook(
    projectId: string,
    { pinned, mark }: { pinned?: boolean; mark?: ProjectMark },
  ): Promise<ProjectView> {
    return this.change(async () => {
      const record = await this.replace({
        ...this.record(projectId),
        ...(pinned !== undefined && { pinned: pinned || undefined }),
        ...(mark && { mark }),
      });
      return this.view(record);
    });
  }

  pinnedNotes(projectId: string): readonly string[] {
    return this.record(projectId).pinnedNotes ?? [];
  }

  pinNote(projectId: string, path: string, pinned: boolean): Promise<void> {
    return this.change(async () => {
      const record = this.record(projectId);
      if (pinned) await this.folder.read(projectId, path);
      const others = (record.pinnedNotes ?? []).filter((entry) => entry !== path);
      const pinnedNotes = pinned ? [...others, path] : others;
      await this.replace({ ...record, pinnedNotes: pinnedNotes.length ? pinnedNotes : undefined });
    });
  }

  isCleanupRevoked(projectId: string, authorizationId: string): boolean {
    return this.cleanupConsent.isRevoked(projectId, authorizationId);
  }

  setAutoCleanup(projectId: string, enabled: boolean, scope?: CleanupScope): Promise<ProjectView> {
    return this.cleanupConsent.set(projectId, enabled, scope, (edit) =>
      this.change(async () => {
        const record = this.record(projectId);
        const next = await edit(record);
        return this.view(next === record ? record : await this.replace(next));
      }),
    );
  }

  setWorkerCleanup(
    projectId: string,
    worker: ProjectWorker,
    update: Pick<ProjectWorker, 'cleanup' | 'changeCommits' | 'remoteCleanup'>,
  ): Promise<boolean> {
    return this.change(async () => {
      const record = this.find(projectId);
      const task = record?.tasks.find((entry) =>
        entry.workers.some((member) => member.id === worker.id),
      );
      const current = task?.workers.find((entry) => entry.id === worker.id);
      if (
        !record ||
        !task ||
        !current ||
        current.assignmentId !== worker.assignmentId ||
        current.worktree !== worker.worktree ||
        current.branch !== worker.branch ||
        current.reportedAt !== worker.reportedAt
      )
        return false;
      if (update.changeCommits)
        await this.folder.read(projectId, `${workerFolder(task.id, worker.id)}/HANDOFF.md`);
      const next = withWorkerCleanup(record, current, update);
      if (next !== record) await this.replace(next);
      return true;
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
        const nextDelivery = buildLeadReplacedDeliveryState(
          record,
          this.recoveryCoordinator.stateOf(record),
          `Lead replaced (${lead.provider})`,
          lead.provider,
          this.effectiveRuleRevision(projectId),
          this.now(),
        );
        this.recoveryCoordinator.setOverlay(projectId, nextDelivery);
        next = { ...next, leadDelivery: nextDelivery };
      }
      if (record.lead.appSessionId && record.archivedAt === undefined)
        next = this.takenOver(
          next,
          `${NEW_LEAD}: the user moved the lead to you from another chat, which has stopped. Use read_team to open the current lead state, rules and plan.`,
        );
      const saved = await this.replace(next);
      this.recoveryCoordinator.clearOverlay(projectId);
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
      delete next.paused;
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
   * then on, which stay the user's alone: no agent lists or reads them.
   */
  delete(projectId: string): Promise<void> {
    return this.change(async () => {
      this.record(projectId);
      await this.save(
        this.records.filter((record) => record.id !== projectId),
        projectId,
      );
      this.claimedWakeIds.delete(projectId);
      await this.firstMate.onProjectDeleted(projectId);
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

  /** Undefined when there is no such file; one that cannot be read throws. */
  readFileIfPresent(projectId: string, path: string) {
    this.record(projectId);
    return this.change(() => this.folder.readIfPresent(projectId, path));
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
      if (path === 'TEAM.md') return this.memory.writeTeam(projectId, content, baseVersion);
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
    remove: readonly string[] = [],
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      const current = await this.readPlan(projectId);
      const parsed = current && parsePlan(current.content);
      const planned = parsed?.ok ? parsed.value.tasks : [];
      const specs = tasks.map((task) => {
        const before = planned.find((entry) => entry.id === task.id);
        return {
          ...task,
          harness: task.harness ?? before?.harness,
          reviews: task.reviews ?? before?.reviews,
          dependsOn:
            task.dependsOn ?? record.tasks.find((entry) => entry.id === task.id)?.dependsOn ?? [],
        };
      });
      const kept = planned
        .filter(({ id }) => !remove.includes(id))
        .map(
          (task) =>
            specs.find(({ id }) => id === task.id) ?? { ...task, dependsOn: task.dependsOn ?? [] },
        );
      const added = specs.filter(({ id }) => !planned.some((task) => task.id === id));
      const rendered = renderPlan({ goal: record.goal, tasks: [...kept, ...added] });
      const activePlanText = specs
        .filter((spec) => record.tasks.find((entry) => entry.id === spec.id)?.state !== 'done')
        .map((spec) => `${spec.id} ${spec.title} ${spec.doneWhen} ${spec.assumptions.join(' ')}`)
        .join('\n');
      this.assertActionAllowed(projectId, { kind: 'update_plan', text: activePlanText });
      if (current && current.version !== baseVersion) {
        throw new Error(
          `PLAN.md ${baseVersion ? 'changed' : 'already exists'}. Read PLAN.md and retry with version ${current.version}.`,
        );
      }
      const checkWithRules = () => {
        checkCurrent();
        this.assertActionAllowed(projectId, { kind: 'update_plan', text: activePlanText });
      };
      checkWithRules();
      const result = await this.writePlan(
        record,
        rendered,
        current?.content,
        baseVersion,
        checkWithRules,
      );
      return planChanges(rendered, planned, record.tasks, result, remove);
    });
  }

  /** The user moved this task's worker, so the harness its plan names moves too. */
  movePlannedHarness(projectId: string, taskId: string, harness: ProviderKind) {
    return this.change(async () => {
      const current = await this.readPlan(projectId);
      const plan = current && parsePlan(current.content);
      if (!current || !plan?.ok) return;
      if (!plan.value.tasks.some((task) => task.id === taskId && task.harness)) return;
      const tasks = plan.value.tasks.map((task) =>
        task.id === taskId ? { ...task, harness } : task,
      );
      const content = renderPlan({ ...plan.value, tasks });
      await this.writePlan(this.leadRecord(projectId), content, current.content, current.version);
    });
  }

  private async writePlan(
    record: ProjectRecord,
    content: string,
    previous: string | undefined,
    baseVersion?: string,
    checkCurrent?: () => void,
  ) {
    const plan = parsePlan(content);
    if (!plan.ok) throw new Error(plan.problems.join('\n'));
    const oldPlan = previous === undefined ? undefined : parsePlan(previous);
    checkPlanEdits(record, plan.value, oldPlan?.ok ? oldPlan.value : undefined);
    const reconciledTasks = reconcileTasks(record, plan.value);
    const { tasks, conditions } = invalidateConditionsForPlanChanges(
      record.tasks,
      reconciledTasks,
      record.conditions,
      this.now(),
    );
    const version = await this.folder.write(
      record.id,
      'PLAN.md',
      content,
      baseVersion,
      checkCurrent,
    );
    try {
      const updatedRecord = this.appendDeliveryEvent(
        { ...record, tasks, ...(conditions !== undefined ? { conditions } : {}) },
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
    options?: {
      cancelled?: boolean;
      leadSelfDeliverable?: boolean;
      evidenceConditionId?: string;
      evidence?: Parameters<typeof applyConditionEvidenceToRecord>[2];
    },
  ) {
    return this.change(async () => {
      checkCurrent();
      const record = this.leadRecord(projectId);
      this.assertActionAllowed(projectId, { kind: 'resolve_task', taskId, text: summary });
      const tasks = await this.tasksAt(record, planVersion);
      let workingRecord = await refreshAcceptance({ ...record, tasks }, this.library, this.now());
      // Saved even when the resolution is refused: the change is real either way.
      if (workingRecord.conditions !== record.conditions)
        workingRecord = await this.replace(workingRecord, checkCurrent);
      if (options?.evidenceConditionId && options.evidence) {
        workingRecord = applyConditionEvidenceToRecord(
          workingRecord,
          options.evidenceConditionId,
          await verifiedEvidence(workingRecord, options.evidenceConditionId, options.evidence, {
            library: this.library,
            folder: this.folder,
          }),
          this.now(),
        ).next;
      }
      const hasVerifiedCondition = (workingRecord.conditions ?? []).some(
        (c) => c.boundTaskId === taskId && isConditionEffectivelySatisfied(c),
      );
      const task = validateTaskResolution({
        record: workingRecord,
        tasks: workingRecord.tasks,
        taskId,
        conditions: workingRecord.conditions,
        leadSelfDeliverable: options?.leadSelfDeliverable,
        hasVerifiedEvidence: hasVerifiedCondition,
        cancelled: options?.cancelled,
      });
      const resolved: ProjectTask = {
        ...task,
        state: 'done',
        resolvedSummary: summary,
        resolvedAt: this.now(),
        ...(options?.cancelled && { cancelled: true }),
      };
      await this.saveResolved(workingRecord, task, resolved, () => {
        checkCurrent();
        this.assertActionAllowed(projectId, { kind: 'resolve_task', taskId, text: summary });
      });
      const blocked = options?.cancelled
        ? workingRecord.tasks.filter((t) => t.state !== 'done' && t.dependsOn?.includes(taskId))
        : [];
      return {
        task: taskId,
        state: options?.cancelled ? 'cancelled' : resolved.state,
        summary,
        ...(blocked.length > 0 && {
          stillDependOnIt: blocked.map((t) => t.id),
          next: 'They never start while they depend on a cancelled task. Change depends_on with update_plan.',
        }),
      };
    });
  }

  /**
   * Finishes a task on its merged pull request, without the lead. Does nothing
   * unless the task is still as it was when the pull request was read and passes
   * every check the lead's own resolve does.
   */
  completeMerged(projectId: string, read: ProjectTask, landing: Landing) {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record || record.archivedAt !== undefined) return;
      const current = await refreshAcceptance(record, this.library, this.now());
      const task = current.tasks.find((t) => t.id === read.id);
      if (!task || landingKey(task) !== landingKey(read)) return;
      const url = landing.map((pr) => pr.url).join(', ');
      const summary = `Merged with its checks passing: ${url}`.slice(0, 400);
      try {
        this.assertActionAllowed(projectId, {
          kind: 'resolve_task',
          taskId: task.id,
          text: summary,
        });
        validateTaskResolution({ record: current, tasks: current.tasks, taskId: task.id });
      } catch {
        // Something the lead has to settle first: a later look tries again.
        return;
      }
      const resolved: ProjectTask = {
        ...task,
        state: 'done',
        resolvedSummary: summary,
        resolvedAt: this.now(),
        unaccepted: true,
        // So the task shows the pull request it was finished on.
        workers: task.workers.map((worker) => {
          const merged = landing.find((pr) => pr.workerId === worker.id);
          return merged ? { ...worker, pullRequestUrl: merged.url } : worker;
        }),
      };
      const told = `DROIDEX marked ${task.id} done: ${url} merged and its checks passed. Do not resolve it again. The user has not accepted it yet; if its done-when is not met, plan the fix as a new task.`;
      const inbox = this.appendWake(current, this.leadWake('pull-request', told));
      await this.saveResolved({ ...current, inbox }, task, resolved);
    });
  }

  /** The user accepts a task DROIDEX finished by itself. */
  acceptTask(projectId: string, taskId: string) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const task = record.tasks.find((t) => t.id === taskId);
      if (!task) throw new Error(`${taskId} is not in this Project.`);
      if (!task.unaccepted) return;
      const accepted = { ...task };
      delete accepted.unaccepted;
      const tasks = record.tasks.map((t) => (t === task ? accepted : t));
      await this.writeLeadAfter(await this.replace({ ...record, tasks }));
    });
  }

  private async saveResolved(
    record: ProjectRecord,
    task: ProjectTask,
    resolved: ProjectTask,
    checkCurrent?: () => void,
  ) {
    const next = this.appendDeliveryEvent(
      { ...record, tasks: record.tasks.map((t) => (t === task ? resolved : t)) },
      'task',
      `${task.id} ${resolved.cancelled ? 'cancelled' : 'resolved'}: ${resolved.resolvedSummary ?? ''}`,
      undefined,
      true,
    );
    await this.writeLeadAfter(await this.replace(next, checkCurrent));
  }

  setConditions(projectId: string, conditions: AcceptanceCondition[]) {
    return this.change(async () => {
      const saved = await this.replace({ ...this.leadRecord(projectId), conditions });
      await this.writeLead(saved);
      return saved.conditions ?? [];
    });
  }

  /** The Library used to check that accepted artifacts exist. Without it none count. */
  useLibrary(library: NonNullable<ProjectService['library']>) {
    this.library = library;
  }

  /** Outdates accepted conditions whose commits, merges or files have changed since. */
  refreshAcceptance(projectId: string) {
    return this.change(async () => {
      const record = this.find(projectId);
      if (!record) return;
      const next = await refreshAcceptance(record, this.library, this.now());
      if (next !== record) await this.writeLead(await this.replace(next));
    });
  }

  recordTaskCommit(
    projectId: string,
    taskId: string,
    commit: string,
    contributor?: ContributorIdentity,
    checkCurrent?: () => void,
  ) {
    return this.change(async () => {
      checkCurrent?.();
      const saved = await this.replace(
        applyTaskCommitToRecord(
          this.leadRecord(projectId),
          taskId,
          commit,
          contributor,
          this.now(),
        ),
        checkCurrent,
      );
      await this.writeLead(saved);
      const updated = saved.tasks.find((t) => t.id === taskId);
      if (!updated) throw new Error(`${taskId} is not in this Project.`);
      return updated;
    });
  }

  reviseTaskDoneWhen(
    projectId: string,
    taskId: string,
    newDoneWhen: string,
    reason = 'doneWhen changed',
  ) {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const { next, previousRevision, newRevision, invalidatedIds } = applyTaskRevisionBumpToRecord(
        record,
        taskId,
        { newDoneWhen, reason, now: this.now() },
      );
      // Keep PLAN.md synchronized with doneWhenSnapshot so restarts do not revert or re-bump taskRevision.
      const existingPlanFile = await this.folder.readIfPresent(projectId, 'PLAN.md');
      const parsedPlan = existingPlanFile ? parsePlan(existingPlanFile.content) : undefined;
      let wrotePlan = false;
      if (
        existingPlanFile &&
        parsedPlan?.ok &&
        parsedPlan.value.tasks.some((t) => t.id === taskId)
      ) {
        const rendered = renderPlan({
          goal: parsedPlan.value.goal,
          tasks: parsedPlan.value.tasks.map((spec) =>
            spec.id === taskId ? { ...spec, doneWhen: newDoneWhen } : spec,
          ),
        });
        await this.folder.write(projectId, 'PLAN.md', rendered, existingPlanFile.version);
        wrotePlan = true;
      }
      try {
        await this.writeLeadAfter(await this.replace(next));
      } catch (error) {
        if (wrotePlan && existingPlanFile) {
          await this.folder.restore(projectId, 'PLAN.md', existingPlanFile.content);
        }
        throw error;
      }
      return { previousRevision, newRevision, invalidatedIds };
    });
  }

  recordConditionEvidence(
    projectId: string,
    conditionId: string,
    evidence: Parameters<typeof applyConditionEvidenceToRecord>[2],
    checkCurrent?: () => void,
  ) {
    return this.change(async () => {
      checkCurrent?.();
      const record = await refreshAcceptance(this.leadRecord(projectId), this.library, this.now());
      const verified = await verifiedEvidence(record, conditionId, evidence, {
        library: this.library,
        folder: this.folder,
      });
      checkCurrent?.();
      const applied = applyConditionEvidenceToRecord(record, conditionId, verified, this.now());
      await this.writeLeadAfter(await this.replace(applied.next, checkCurrent));
      return {
        evidence: applied.evidence,
        mergeVerification: applied.mergeVerification,
        reviewVerification: applied.reviewVerification,
      };
    });
  }

  verifyMergeProofForCondition(
    projectId: string,
    conditionId: string,
    input: MergeProofInput,
    meta: {
      forTaskId?: string;
      forTaskRevision: number;
      forConditionRevision: number;
      note?: string;
    },
    checkCurrent?: () => void,
  ) {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.leadRecord(projectId);
      const condition = record.conditions?.find((entry) => entry.id === conditionId);
      if (!condition) throw new Error(`Acceptance condition ${conditionId} does not exist.`);
      const observed = await observedMergeInput(record, input);
      const precomputedVerification = await verifyMergeProofInRepo(record.cwd, observed);
      // The merged source has to be this task's finished work, not any commit that merged.
      const source = precomputedVerification.allowed
        ? await verifyCommit(record, condition, observed.expectedSourceCommit, true)
        : undefined;
      checkCurrent?.();
      const applied = applyMergeProofForConditionToRecord(
        record,
        conditionId,
        observed,
        { ...meta, precomputedVerification },
        this.now(),
      );
      const { verification } = applied;
      let next = applied.next;
      if (next && source) next = anchorEvidence(next, conditionId, source.heads, observed);
      if (next) await this.writeLeadAfter(await this.replace(next, checkCurrent));
      return verification;
    });
  }

  async previewWorktreeCleanup(
    projectId: string,
    options?: Parameters<typeof previewProjectWorktreesReadOnly>[1],
  ): Promise<WorktreeCleanupPreviewResult[]> {
    if (options) return previewProjectWorktreesReadOnly(this.record(projectId), options);
    return (await this.planWorkerCleanup(projectId)).entries;
  }

  planWorkerCleanup(projectId: string, workerId?: string) {
    return inspectProjectCleanup(
      this.record(projectId),
      this.records,
      this,
      this.folder,
      this.autoFixSlots,
      workerId,
    );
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
        launch.brief.fields['until accepted'],
      ].join('\n');
      const checkWithRules = () => {
        launch.checkCurrent();
        this.assertActionAllowed(
          projectId,
          {
            kind: 'start_agent',
            taskId,
            workerId: launch.workerId,
            text: briefPayload,
          },
          { skipLeadConfirmation: launch.moved === true },
        );
      };
      checkWithRules();
      const { plan, tasks } = await this.planAt(record, launch.planVersion);
      const { admission, bound, next } = validateAndBuildWorkerAdmission({
        record,
        plan,
        tasks,
        taskId,
        launch,
        autoFixSlots: this.autoFixSlots,
        now: this.now(),
        assertWorkerSettled: (w) => {
          this.assertWorkerSettled(w);
        },
      });
      return {
        ...admission,
        ...(await this.bindWorker(next, taskId, bound, {
          ...launch,
          checkCurrent: checkWithRules,
        })),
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
    const storedBrief = {
      ...launch.brief,
      fields: { ...launch.brief.fields, ports: bound.ports },
    };
    const brief = renderBrief(storedBrief);
    const currentTask = record.tasks.find((t) => t.id === taskId);
    const nextBasis = mergeTaskBasis(currentTask?.basis, launch.basis);
    bound.pendingStart = buildPendingWorkerStart({
      previous: launch.expectedWorker,
      bound,
      oldBriefContent: oldBrief?.content,
      latestCanonicalContent: latest?.content,
      previousBriefFrom: currentTask?.briefFrom,
      ...(nextBasis !== undefined && { previousBasis: currentTask?.basis ?? [] }),
      briefVersion: fileVersion(brief),
    });
    if (launch.route) bound.pendingStart.previousRoute = record.dispatch?.routes[workerId] ?? null;
    if (launch.rework) bound.pendingStart.rework = true;
    record = withRoute(record, taskId, workerId, launch.route);
    const cleanup = {
      removeUnstartedWorktree: launch.removeUnstartedWorktree,
      ...(launch.worktreeRegistration ? { worktreeRegistration: launch.worktreeRegistration } : {}),
    };
    this.starting.set(assignmentId, { ...cleanup, status: 'starting' });
    try {
      await this.replace(
        {
          ...record,
          tasks: record.tasks.map((t) =>
            t.id === taskId
              ? { ...t, briefFrom: workerId, ...(nextBasis !== undefined && { basis: nextBasis }) }
              : t,
          ),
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
    return { brief: briefForStart(storedBrief, record.tasks), settle };
  }

  assertWorkerSettled(worker: ProjectWorker) {
    if (worker.pendingStart) throw new Error(`${worker.id} is still starting.`);
  }

  assertWorkerMayEnd(worker: ProjectWorker) {
    if (worker.failure || worker.pendingStart?.previous?.state === 'queued') return;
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
    const { pendingStart } = worker;
    if (!pendingStart) return;
    const { previousBrief, previousCanonical, briefVersion, previousRoute } = pendingStart;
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
    }
    const { tasks } = buildFinishedWorkerStartTasks({
      tasks: record.tasks,
      taskId,
      worker,
      admitted,
      briefFromRestored,
      now: this.now(),
    });
    const attempt = worker.assignmentId ? this.starting.get(worker.assignmentId) : undefined;
    const reg =
      admitted && (attempt?.worktreeRegistration ?? precedingRegistration(record, taskId, worker));
    const worktreeRegistrations = reg
      ? [
          ...(record.worktreeRegistrations ?? []).filter(
            (item) => item.canonicalPath !== reg.canonicalPath,
          ),
          { ...reg, assignmentId: worker.assignmentId },
        ]
      : record.worktreeRegistrations;
    let dispatch = record.dispatch;
    if (!admitted && previousRoute !== undefined && dispatch) {
      const routes = { ...dispatch.routes };
      if (previousRoute) routes[worker.id] = previousRoute;
      else delete routes[worker.id];
      dispatch = { ...dispatch, routes };
    }
    await this.writeLeadAfter(
      await this.replace({
        ...record,
        dispatch,
        tasks,
        ...(worktreeRegistrations ? { worktreeRegistrations } : {}),
      }),
    );
    if (worker.assignmentId) {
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
      record.tasks.filter(
        (task) => !task.pendingQuestion && !isBlocked(record.tasks, task, record.conditions),
      ),
      true,
    );
  }

  setWorkerFailure(
    projectId: string,
    taskId: string,
    expected: ProjectWorker,
    failure: WorkerFailure | undefined,
    isCurrent: () => boolean,
  ): Promise<ProjectWorker | undefined> {
    return this.change(async () => {
      const record = this.find(projectId);
      const task = record?.tasks.find((entry) => entry.id === taskId);
      const worker = task?.workers.find((entry) => entry.id === expected.id);
      if (
        !record ||
        !task ||
        task.state === 'done' ||
        !worker ||
        worker.assignmentId !== expected.assignmentId ||
        worker.appSessionId !== expected.appSessionId ||
        worker.state !== expected.state ||
        worker.failure !== expected.failure ||
        !isCurrent()
      )
        return undefined;
      const next = { ...worker, failure };
      if (failure?.recovery === 'retry') next.crashRetried = true;
      const tasks = mapWorkers(record.tasks, (entry) => (entry === worker ? next : entry));
      await this.replace({ ...record, tasks }, () => {
        if (!isCurrent()) throw new Error('The worker changed.');
      });
      return next;
    });
  }

  releaseWorker(
    projectId: string,
    workerId: string,
    state: 'paused' | 'done' | 'stopped',
    ended?: ProjectWorker,
    {
      checkCurrent,
      pauseReason,
      preserveFailure,
      onRelease,
    }: {
      checkCurrent?: () => void;
      pauseReason?: string;
      preserveFailure?: true;
      onRelease?: (record: ProjectRecord) => ProjectRecord;
    } = {},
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
          (!holdsSlot(worker) && worker.state !== 'queued' && !worker.failure))
      )
        return [];
      if (!record || !worker) throw new Error(`${workerId} is not in this Project's plan.`);
      this.assertWorkerMayEnd(worker);
      const tasks = mapWorkers(record.tasks, (w) =>
        w === worker
          ? {
              ...releasedWorker(w, state, pauseReason),
              ...(preserveFailure && { failure: w.failure }),
            }
          : w,
      );
      const waiting = record.waiting.filter((item) => item.id !== startItemId(worker));
      const inbox = record.inbox.filter((wake) => wake.id !== worker.pendingQuestion?.requestId);
      const next = { ...record, tasks, waiting, inbox };
      await this.writeLeadAfter(
        await this.replace(onRelease ? onRelease(next) : next, checkCurrent),
      );
      return this.readyQueuedWorkers(projectId);
    });
  }

  requeuePausedWorker(projectId: string, worker: ProjectWorker): Promise<void> {
    return this.change(async () => {
      const next = requeuePausedWorker(this.leadRecord(projectId), worker, this.now());
      await this.writeLeadAfter(await this.replace(next));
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
      this.assertLeadStateConfirmed(projectId, 'ask_user');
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
    gate: Exclude<MemberGate, 'none'>,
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
      const text = heldStepText(workerName, gate, detail);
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
          this.assertActionAllowed(projectId, gateControlledAction(gate), {
            skipLeadConfirmation: true,
          });
        }
        const worktree = deliveryWorktree?.(gate);
        if (deliveryWorktree && !worktree)
          throw new Error('This Project worker is no longer active.');
        const { next, approved, oldest } = applyGateAnswerToRecord(
          record,
          gate,
          decision,
          worktree,
          this.now(),
        );
        const saved = await this.replace(next);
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
          await this.writeLead(
            await this.replace(rollbackGateAnswerToRecord(record, gate, grant, evicted)),
          );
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
        // A failed lead can restore its last batch. A retired callback is gone for good.
        const batch = this.leadBatches.get(record.id);
        if (batch) batch.wakes = batch.wakes.filter((wake) => !matches(wake));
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
    const changes = report
      ? await measureWorkerChanges(this.leadRecord(projectId), edit.worker)
      : undefined;
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      edit.checkCurrent();
      await this.checkWorkerEdit(projectId, edit);
      edit.checkCurrent();
      const { worker, next } = applyWorkerReport(record, edit, report, terminal, changes);
      if (report) {
        const wake = `${edit.taskId} (${worker.id}, ${worker.label}, ${harnessNames[worker.harness]}) reported ${edit.status}: ${report}`;
        next.inbox = this.appendWake(next, this.leadWake('report', wake));
      }
      const saved = await this.saveHandoff(next, worker, edit);
      if (report) await this.writeLeadAfter(saved);
      return { sent: report !== undefined, terminal };
    });
  }

  async readWorkerDiff(projectId: string, workerId: string) {
    const record = this.record(projectId);
    const worker = workersOf(record.tasks).find((w) => w.id === workerId);
    if (!worker) throw new Error('That Project worker no longer exists.');
    const { diff, commits } = await workerDiff(record, worker);
    return this.change(async () => {
      const latest = this.record(projectId);
      if (!workersOf(latest.tasks).includes(worker)) return null;
      if (
        commits &&
        !isDeepStrictEqual(commits, worker.changeCommits) &&
        latest.archivedAt === undefined &&
        !worker.pendingStart
      ) {
        await this.replace({
          ...latest,
          tasks: mapWorkers(latest.tasks, (w) =>
            w === worker ? { ...w, changeCommits: commits } : w,
          ),
        });
      }
      return diff;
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

  beginRescue(projectId: string, taskId: string, rescue: ProjectRescue): Promise<void> {
    return this.change(async () => {
      const record = this.leadRecord(projectId);
      const task = record.tasks.find((t) => t.id === taskId);
      const worker = task?.workers.find((w) => w.id === rescue.workerId);
      if (
        !task ||
        worker?.appSessionId !== rescue.workerAppSessionId ||
        (rescue.workerAssignmentId !== undefined &&
          worker.assignmentId !== rescue.workerAssignmentId) ||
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
        (rescue.workerAssignmentId !== undefined &&
          edit.worker.assignmentId !== rescue.workerAssignmentId) ||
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
    skipLeadConfirmation = false,
  ): Promise<ProjectWake> {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.leadRecord(projectId);
      if (wake.kind === 'pull-request') {
        this.assertActionAllowed(
          projectId,
          {
            kind: 'external_pr',
            touchesNetwork: true,
            touchesOutbound: true,
            text: `${wake.url} ${wake.note}`,
          },
          { skipLeadConfirmation },
        );
      } else if (!skipLeadConfirmation) {
        this.assertLeadStateConfirmed(projectId, 'set_wake');
      }
      const { wakes, stored } = buildNextWakesList({
        record,
        wake,
        now: this.now(),
        maxWakeMinutes: MAX_WAKE_MINUTES,
        wakeTooLate: WAKE_TOO_LATE,
        storedWakeLimit: STORED_WAKE_LIMIT,
        newId: randomUUID(),
      });
      await this.writeLeadAfter(
        await this.replace({ ...record, wakes }, () => {
          checkCurrent?.();
          if (stored.kind === 'time' && !allowDue && stored.at <= this.now())
            throw new Error('The wake must be in the future.');
        }),
      );
      return stored;
    });
  }

  updateReportFollowUp(
    projectId: string,
    workerId: string,
    followUp: WorkerReportFollowUp,
    isCurrent: () => boolean,
    notice?: string,
  ): Promise<boolean> {
    return this.change(() => {
      const record = this.find(projectId);
      if (!record || !isCurrent()) return false;
      const inbox = notice
        ? this.appendWake(record, this.leadWake('report', notice))
        : record.inbox;
      return saveReportFollowUp(
        { ...record, inbox },
        workerId,
        followUp,
        isCurrent,
        async (next, check) => {
          const saved = await this.replace(next, check);
          if (notice) await this.writeLeadAfter(saved);
        },
      );
    });
  }

  /** Queues a message of the user's or Bot's, or a worker's report, for the lead's next turn. */
  queueWake(
    projectId: string,
    wake: { kind: 'message' | 'bot' | 'report'; text: string; messageId?: string },
    checkCurrent?: () => void,
  ): Promise<void> {
    const staged =
      wake.kind === 'message'
        ? this.stageTrustedRestriction(projectId, {
            text: wake.text,
            source: 'project.message',
            messageId: wake.messageId,
          })
        : undefined;
    return this.change(() =>
      this.runWithStagedRestriction(projectId, staged, wake.text, async (applyRules) => {
        const withRules = applyRules(this.leadRecord(projectId));
        const inbox = this.appendWake(withRules, this.leadWake(wake.kind, wake.text));
        await this.writeLeadAfter(await this.replace({ ...withRules, inbox }, checkCurrent));
      }),
    );
  }

  private appendWake(record: ProjectRecord, wake: LeadWake, fromSettings = false) {
    if (!wake.text.trim()) throw new Error('A wake needs text.');
    // The user's own messages are never refused, even when reports fill the inbox.
    if (
      !fromSettings &&
      (wake.kind === 'report' || wake.kind === 'bot') &&
      record.inbox.filter(({ dispatch }) => !dispatch).length >= INBOX_LIMIT
    )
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
      const available = record.inbox.filter(
        (wake) =>
          !wake.dispatch && !this.sentWakes.has(wake.id) && claimed.get(wake.id) !== 'retired',
      );
      const chatInput = available.findIndex((wake) => wake.chatInput !== undefined);
      const wakes =
        chatInput < 0
          ? available
          : chatInput === 0
            ? available.slice(0, 1)
            : available.slice(0, chatInput);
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
        record.inbox.some(({ dispatch }) => !dispatch)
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
          ({ id, dispatch }) => !dispatch && wakeIds.includes(id) && wasSent(id) && !retired(id),
        );
        const inbox = record.inbox.filter(
          ({ id, dispatch }) =>
            (dispatch !== undefined || !wasSent(id)) && !(wakeIds.includes(id) && retired(id)),
        );
        if (taken.length)
          this.leadBatches.set(projectId, { lead: record.lead.appSessionId, wakes: taken });
        const stagedDelivery = this.recoveryCoordinator.stateOf(record);
        const deliveryChanged =
          stagedDelivery !== undefined && stagedDelivery !== record.leadDelivery;
        if (inbox.length !== record.inbox.length || deliveryChanged) {
          const next = deliveryChanged
            ? { ...record, inbox, leadDelivery: stagedDelivery }
            : { ...record, inbox };
          await this.writeLeadAfter(await this.replace(next));
          if (deliveryChanged) this.recoveryCoordinator.clearOverlay(projectId, stagedDelivery);
        }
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
    return this.change(() =>
      this.runWithStagedRestriction(projectId, staged, answer, async (applyRules) => {
        const record = this.leadRecord(projectId);
        // Another window may have answered first; its answer stands.
        const item = record.waiting.find(({ id }) => id === waitingId);
        if (!item) throw new Error('That is no longer waiting on you.');
        if (item.kind === 'gate') throw new Error('A gate goes back to its worker, not the lead.');
        const withRules = applyRules(record);
        const who = from === 'bot' ? 'Bot' : 'The user';
        const text =
          item.kind === 'question'
            ? `You asked: ${item.text}\n${who} answered: ${answer}`
            : `About: ${item.text}\n${who} said: ${answer}`;
        // Saving reconciles the task, which resumes once nothing else holds it.
        const stays = item.kind === 'failure' && !item.choices;
        const answered = {
          ...withRules,
          waiting: stays
            ? withRules.waiting
            : withRules.waiting.filter((entry) => entry.id !== item.id),
          inbox: this.appendWake(withRules, this.leadWake(from, text)),
        };
        const leadFailure = item.kind === 'failure' && item.taskId === undefined;
        await this.writeLeadAfter(
          await this.replace(leadFailure ? withoutHeldLead(answered) : answered),
        );
      }),
    );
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
    clearWorkerRecovery = false,
  ): Promise<string> {
    return this.change(async () => {
      checkCurrent?.();
      const record = this.leadRecord(projectId);
      const id = randomUUID();
      const next = buildFailureOffer(record, offer, id, this.now());
      // The card can be tapped as soon as this save publishes it.
      if (clearWorkerRecovery)
        next.tasks = mapWorkers(next.tasks, (worker) =>
          worker.id === offer.workerId &&
          worker.appSessionId === offer.workerAppSessionId &&
          worker.assignmentId === offer.workerAssignmentId
            ? { ...worker, failure: undefined }
            : worker,
        );
      await this.writeLeadAfter(await this.replace(next, checkCurrent));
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
        const nextDelivery = buildLeadReplacedDeliveryState(
          record,
          this.recoveryCoordinator.stateOf(record),
          `Lead restarted (${lead.provider})`,
          lead.provider,
          this.effectiveRuleRevision(projectId),
          this.now(),
        );
        this.recoveryCoordinator.setOverlay(projectId, nextDelivery);
        next = { ...next, leadDelivery: nextDelivery };
      }
      const saved = await this.replace(next);
      this.recoveryCoordinator.clearOverlay(projectId);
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
    const next = revalidateIndependentReviews(
      reconcileWaiting(settledStops({ ...record, updatedAt }), updatedAt),
      updatedAt,
    );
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
    const named = sessionOwners(records);
    // Before the record goes: a chat it named is never taken for an ordinary one.
    await this.accessFile.addFormerChats(
      new Map(
        [...this.sessionsOfRecords()].flatMap(([chat, { id }]) =>
          named.has(chat) ? [] : [[chat, id]],
        ),
      ),
    );
    await this.store.save(records, checkCurrent);
    this.records = records;
    for (const [gate, delivery] of this.gateDeliveries)
      if (!records.some((record) => ownsGate(record, gate))) delivery.abort();
    try {
      this.published(this.list(), this.unreadable());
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

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );
}
