import {
  PROJECT_PROTOCOL_VERSION,
  type ProjectCleanupPreviewEntry,
  type ProjectConditionInput,
  type ProjectDetailView,
  type ProjectLead,
  type ProjectOverviewView,
  type ProjectPlan,
  type ProjectTaskBasis,
  type ProjectTaskState,
  type ProjectView,
  type ProviderKind,
  type WorkerRoute,
} from '@droidex/protocol';

import { choiceViews, stopViews } from './dispatchStops.js';
import { designsUnder } from './designTasks.js';
import { parsePlan, renderLead, type Brief } from './formats.js';
import type { WorktreeCleanupPreviewResult } from './projectCleanupPreview.js';
import type { ProjectFolder } from './projectFolder.js';
import { effectiveDowngradeProtection } from './projectIsolation.js';
import {
  checkBuilderAgainstReviewers,
  checkWorkerModelFamilyConflict,
  isTaskRevisionSpecChanged,
  normalizeModelFamily,
} from './projectProofs.js';
import type { ControlledActionRequest } from './projectRestrictions.js';
import type {
  ProjectReconciliationRow,
  ProjectStore,
  ProjectStoreInspection,
  QuarantinedProject,
} from './projectStore.js';
import type {
  AcceptanceCondition,
  EarlierRun,
  LeadDeliveryState,
  ProjectCommandGrant,
  ProjectRecord,
  ProjectRestriction,
  ProjectTask,
  ProjectWaiting,
  ProjectWake,
  ProjectWorker,
  QueuedWorkerLaunch,
  TrackedActionOutcome,
  UserDecision,
  WakeRequest,
  WorkerFailure,
  WorktreeRegistration,
} from './types.js';
import { isUnattended, waitForReset } from './unattended.js';
import type { measureWorkerChanges } from './workerDiff.js';

const COMMAND_GRANT_LIMIT = 8;

export type Gate = Extract<ProjectWaiting, { kind: 'gate' }>;
type Failure = Extract<ProjectWaiting, { kind: 'failure' }>;
export type WorkerAdmission = { state: 'working' } | { state: 'queued'; position: number };

export interface WorkerLaunchInput {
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
  worktreeRegistration?: WorktreeRegistration;
  removeUnstartedWorktree?: () => Promise<void>;
  queuedLaunch?: ProjectWorker['queuedLaunch'];
  brief: Brief;
  baseVersion?: string;
  planVersion: string;
  expectedWorker?: ProjectWorker;
  moved?: QueuedWorkerLaunch['moved'];
  rework?: true;
  route?: WorkerRoute;
  basis?: readonly ProjectTaskBasis[];
  checkCurrent: () => void;
}

export interface ReleaseWorkerOptions {
  checkCurrent?: () => void;
  pauseReason?: string;
  preserveFailure?: true;
  onRelease?: (record: ProjectRecord) => ProjectRecord;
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

const waitingOrder: Record<ProjectWaiting['kind'], number> = {
  gate: 0,
  failure: 1,
  question: 2,
};

export function sessionOwners(records: readonly ProjectRecord[]): Map<string, ProjectRecord> {
  const owners = new Map<string, ProjectRecord>();
  for (const record of records)
    for (const { appSessionId } of [
      record.lead,
      ...(record.earlierLeads ?? []),
      ...workersOf(record.tasks),
      ...record.tasks.flatMap(({ rescue }) => rescue ?? []),
    ])
      if (appSessionId && !owners.has(appSessionId)) owners.set(appSessionId, record);
  return owners;
}

export function workersOf(tasks: readonly ProjectTask[]) {
  return tasks.flatMap((task) => task.workers);
}

export function applyWorkerReport(
  record: ProjectRecord,
  edit: { taskId: string; worker: ProjectWorker; status: string },
  report: string | undefined,
  terminal: boolean,
  changes: Awaited<ReturnType<typeof measureWorkerChanges>> | undefined,
) {
  const task = record.tasks.find((t) => t.id === edit.taskId);
  const current = task?.workers.find((w) => w.id === edit.worker.id);
  if (
    !current ||
    current.assignmentId !== edit.worker.assignmentId ||
    current.worktree !== edit.worker.worktree
  )
    throw new Error('This task’s worker changed. Try reporting again.');
  const worker = { ...current };
  const followUp = terminal
    ? undefined
    : { state: 'reported' as const, assignmentId: worker.assignmentId };
  const next = {
    ...withReportFollowUp(record, worker.id, followUp),
    tasks: record.tasks.map((t) =>
      t === task
        ? {
            ...t,
            handoffFrom: worker.id,
            workers: t.workers.map((w) => (w === current ? worker : w)),
          }
        : t,
    ),
  };
  if (report) {
    const questionId = worker.pendingQuestion?.requestId;
    if (terminal && questionId) next.inbox = record.inbox.filter(({ id }) => id !== questionId);
    worker.lastReport = report
      .trim()
      .split(/\r\n?|\n/, 1)[0]
      .trim();
    worker.reportedAt = Date.now();
    if (changes?.count !== undefined) worker.changedFiles = changes.count;
    else if (changes?.legacy) delete worker.changedFiles;
    if (changes?.commits && current.changeCommits === edit.worker.changeCommits)
      worker.changeCommits = changes.commits;
  }
  if (terminal) {
    worker.state = edit.status === 'done' ? 'done' : 'stopped';
    delete worker.resumeState;
    delete worker.pendingQuestion;
    delete worker.ports;
    delete worker.failure;
  }
  return { worker, next };
}

export function releasedWorker(
  worker: ProjectWorker,
  state: 'paused' | 'done' | 'stopped',
  pauseReason?: string,
  preserveFailure?: true,
): ProjectWorker {
  const released = { ...worker, state };
  delete released.pendingStart;
  delete released.pendingQuestion;
  delete released.queuedAt;
  delete released.ports;
  delete released.resumeState;
  if (!preserveFailure) delete released.failure;
  if (state === 'paused' && pauseReason) released.pauseReason = pauseReason;
  else delete released.pauseReason;
  // A failed queued start can be retried with the same launch settings.
  if (state !== 'paused' || worker.state !== 'queued') delete released.queuedLaunch;
  return released;
}

export function buildWorkerFailure(
  record: ProjectRecord | undefined,
  taskId: string,
  expected: ProjectWorker,
  failure: WorkerFailure | undefined,
) {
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
    worker.failure !== expected.failure
  )
    return undefined;
  const next = { ...worker, failure };
  if (failure?.recovery === 'retry') next.crashRetried = true;
  const tasks = mapWorkers(record.tasks, (entry) => (entry === worker ? next : entry));
  return { record: { ...record, tasks }, worker: next };
}

export function requeuePausedWorker(
  record: Readonly<ProjectRecord>,
  expected: ProjectWorker,
  now: number,
): ProjectRecord {
  const worker = workersOf(record.tasks).find(({ id }) => id === expected.id);
  if (worker !== expected || worker.state !== 'paused' || !worker.queuedLaunch)
    throw new Error('This worker is no longer paused after a failed start.');
  const queued = { ...worker, state: 'queued' as const, queuedAt: now };
  delete queued.pauseReason;
  const tasks = mapWorkers(record.tasks, (entry) => (entry === worker ? queued : entry));
  return { ...record, tasks };
}

export function mapWorkers(tasks: ProjectTask[], edit: (worker: ProjectWorker) => ProjectWorker) {
  return tasks.map((task) => {
    const workers = task.workers.map(edit);
    return workers.some((worker, i) => worker !== task.workers[i]) ? { ...task, workers } : task;
  });
}

export async function saveReportFollowUp(
  record: ProjectRecord,
  workerId: string,
  followUp: NonNullable<ProjectRecord['reportFollowUps']>[string],
  isCurrent: () => boolean,
  save: (record: ProjectRecord, checkCurrent: () => void) => Promise<void>,
): Promise<boolean> {
  const stale = new Error('The worker is no longer waiting to report.');
  try {
    await save(withReportFollowUp(record, workerId, followUp), () => {
      if (!isCurrent()) throw stale;
    });
    return true;
  } catch (error) {
    if (error === stale) return false;
    throw error;
  }
}

function withReportFollowUp(
  record: ProjectRecord,
  workerId: string,
  followUp?: NonNullable<ProjectRecord['reportFollowUps']>[string],
): ProjectRecord {
  if (!followUp && !record.reportFollowUps?.[workerId]) return record;
  const reportFollowUps = followUp
    ? { ...record.reportFollowUps, [workerId]: followUp }
    : Object.fromEntries(
        Object.entries(record.reportFollowUps ?? {}).filter(([id]) => id !== workerId),
      );
  return { ...record, reportFollowUps };
}

export function ownsGate(record: ProjectRecord, gate: Gate): boolean {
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
  // A queued worker that a spent allowance stopped never ran, so the task is still ahead.
  if (task.workers.every((w) => w.state === 'stopped' && !w.appSessionId)) return 'planned';
  if (task.workers.some((w) => w.state === 'working' || w.state === 'done')) return 'working';
  if (task.workers.some((w) => w.state === 'queued')) return 'queued';
  return 'paused';
}

export function reconcileWaiting(record: ProjectRecord, now: number): ProjectRecord {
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

export function withoutHeldLead(record: Readonly<ProjectRecord>): ProjectRecord {
  const released = { ...record };
  delete released.heldLead;
  return released;
}

export function withoutLeadFailure(record: ProjectRecord): ProjectRecord {
  const held = record.heldLead;
  if (held === undefined || held !== record.lead.appSessionId) return record;
  return {
    ...withoutHeldLead(record),
    waiting: record.waiting.filter((item) => item.kind !== 'failure' || item.taskId !== undefined),
    wakes: record.wakes.filter((wake) => wake.kind !== 'time' || wake.resumes !== held),
  };
}

export function withLead(record: ProjectRecord, lead: ProjectLead): ProjectRecord {
  const { appSessionId } = record.lead;
  if (!appSessionId || appSessionId === lead.appSessionId) return { ...record, lead };
  const previous = { ...record.lead, appSessionId };
  return { ...record, lead, earlierLeads: [...(record.earlierLeads ?? []), previous] };
}

export function interruptedStartText(taskId: string, { id, title }: ProjectWorker): string {
  const workerName = title ? `${title} (${taskId}/${id})` : `${taskId}'s worker ${id}`;
  return `DROIDEX stopped while ${workerName} was starting, so it cannot tell whether the worker began. Its worktree and brief are kept, and it will not be resumed or started again until you check it.`;
}

export function unsettledStartText(taskId: string, workerId: string, title?: string): string {
  const workerName = title ? `${title} (${taskId}/${workerId})` : `${taskId}'s worker ${workerId}`;
  return `${workerName} did not confirm its start, or could not be stopped after its start failed, so DROIDEX cannot tell whether it is running. Its worktree and brief are kept, and it will not be resumed or started again until you check it.`;
}

export function startItemId(task: ProjectWorker): string {
  return `start-${task.assignmentId ?? task.id}`;
}

export function buildUnsettledWorkerStart(
  record: ProjectRecord,
  taskId: string,
  worker: ProjectWorker,
  text: string,
  createdAt: number,
) {
  const id = startItemId(worker);
  if (record.waiting.some((item) => item.id === id)) return;
  const item: Failure = {
    id,
    kind: 'failure',
    taskId,
    workerId: worker.id,
    text,
    options: [],
    createdAt,
  };
  return { ...record, waiting: [...record.waiting, item] };
}

export function holdsSlot(task: ProjectWorker): boolean {
  return (task.resumeState ?? task.state) === 'working';
}

export function queuedWorkers(tasks: readonly ProjectTask[], settledOnly = false) {
  const order = new Map(
    tasks.flatMap((task) =>
      task.workers.map((worker) => [worker.id, task.order ?? Infinity] as const),
    ),
  );
  return workersOf(tasks)
    .filter(
      (worker) =>
        worker.state === 'queued' && worker.queuedLaunch && (!settledOnly || !worker.pendingStart),
    )
    .sort(
      (a, b) =>
        (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) ||
        (a.queuedAt ?? 0) - (b.queuedAt ?? 0),
    )
    .map((worker) => worker.id);
}

export function readyQueuedWorkerIds(record: Readonly<ProjectRecord> | undefined): string[] {
  if (!record || record.archivedAt !== undefined) return [];
  return queuedWorkers(
    record.tasks.filter(
      (task) => !task.pendingQuestion && !isBlocked(record.tasks, task, record.conditions),
    ),
    true,
  );
}

/**
 * The tasks this one still waits for. A design counts by the user's approval
 * alone, and holds back everything built on it, however far down the chain.
 */
function unfinishedDependencies(
  tasks: readonly ProjectTask[],
  spec: { dependsOn?: string[] },
  conditions?: readonly AcceptanceCondition[],
) {
  const unfinished =
    spec.dependsOn?.filter(
      (id) =>
        !tasks.some(
          (task) =>
            task.id === id &&
            !task.cancelled &&
            (task.design
              ? task.design.approval !== undefined
              : task.state === 'done' &&
                task.verificationStatus !== 'stale-revision' &&
                task.verificationStatus !== 'new-commits-after-verification') &&
            areTaskBoundConditionsSatisfied(conditions, id),
        ),
    ) ?? [];
  const unapproved = designsUnder(tasks, spec.dependsOn)
    .filter((task) => !task.design.approval && !unfinished.includes(task.id))
    .map((task) => task.id);
  return [...unfinished, ...unapproved];
}

export const isBlocked = (...args: Parameters<typeof unfinishedDependencies>) =>
  unfinishedDependencies(...args).length > 0;

export function reconcileTasks(record: ProjectRecord, plan: ProjectPlan): ProjectTask[] {
  for (const task of record.tasks) {
    if (plan.tasks.some((entry) => entry.id === task.id)) continue;
    if (task.state === 'waiting on you' || record.waiting.some((item) => item.taskId === task.id))
      throw new Error(`${task.id} is waiting on you, so it stays in the plan.`);
    if (task.workers.some(holdsSlot))
      throw new Error(`${task.id} still has a worker, so it stays in the plan.`);
    if (protectsTask(task))
      throw new Error(`${task.id} has a worker or is done, so it stays in the plan.`);
  }
  return plan.tasks.map((spec) => {
    const { id, title, order, dependsOn, doneWhen, assumptions } = spec;
    const task = record.tasks.find((entry) => entry.id === id);
    const dependencies = dependsOn?.length ? dependsOn : undefined;
    if (!task)
      return {
        id,
        title,
        order,
        ...(dependencies && { dependsOn: dependencies }),
        state: 'planned',
        workers: [],
        taskRevision: 1,
        doneWhenSnapshot: doneWhen,
        ...(assumptions.length ? { assumptionsSnapshot: [...assumptions] } : {}),
      };
    const specChanged = isTaskRevisionSpecChanged(task, spec);
    const nextRevision = specChanged ? (task.taskRevision ?? 1) + 1 : task.taskRevision;
    const sameSnapshots =
      task.doneWhenSnapshot === doneWhen &&
      (task.assumptionsSnapshot?.join('\n') ?? '') === assumptions.join('\n');
    if (
      task.title === title &&
      task.order === order &&
      task.dependsOn?.join() === dependencies?.join() &&
      !specChanged &&
      sameSnapshots
    )
      return task;
    return {
      ...task,
      title,
      order,
      dependsOn: dependencies,
      ...(nextRevision !== undefined ? { taskRevision: nextRevision } : {}),
      doneWhenSnapshot: doneWhen,
      ...(assumptions.length ? { assumptionsSnapshot: [...assumptions] } : {}),
      ...(specChanged && task.verifiedAtTaskRevision !== undefined
        ? { verificationStatus: 'stale-revision' as const }
        : {}),
    };
  });
}

function protectsTask(task: ProjectTask) {
  return task.workers.length > 0 || task.state === 'done';
}

export function checkReview(...args: Parameters<typeof reviewConflict>) {
  const conflict = reviewConflict(...args);
  if (conflict) throw new Error(conflict);
}

export function reviewConflict(
  tasks: readonly ProjectTask[],
  plan: ProjectPlan,
  spec: ProjectPlan['tasks'][number],
  candidate: Pick<ProjectWorker, 'label' | 'harness'> & {
    id?: string;
    actorId?: string;
    modelId?: string;
  },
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
    const taskRecord = tasks.find((t) => t.id === other.id);
    const workers = taskRecord?.workers ?? [];
    const authorChain = taskRecord?.authorChain ?? [];
    if (other.id === spec.id) {
      if (
        workers.some(
          (w) =>
            w.harness === candidate.harness &&
            ((reviewer && isBuilder(w, spec)) || (builder && isReviewer(w, spec))),
        )
      )
        return `${spec.id} needs different harnesses for builder and reviewer. Choose another harness.`;
      if (reviewer) {
        const familyConflict = checkWorkerModelFamilyConflict(
          workers.filter((w) => isBuilder(w, spec)),
          {
            id: candidate.id ?? '',
            actorId: candidate.actorId,
            harness: candidate.harness,
            modelId: candidate.modelId,
          },
          authorChain,
        );
        if (familyConflict) return familyConflict;
      } else if (builder) {
        const reverseConflict = checkBuilderAgainstReviewers(
          workers.filter((w) => isReviewer(w, spec)),
          {
            id: candidate.id ?? '',
            actorId: candidate.actorId,
            harness: candidate.harness,
            modelId: candidate.modelId,
          },
        );
        if (reverseConflict) return reverseConflict;
      }
    } else if ((reviewer && other.id === spec.reviews) || (builder && other.reviews === spec.id)) {
      if (
        workers.some(
          (w) =>
            w.harness === candidate.harness &&
            (reviewer ? isBuilder(w, other) : isReviewer(w, other)),
        )
      )
        return `${spec.id} and ${other.id} need different harnesses for review. Choose another harness.`;
      if (reviewer) {
        const familyConflict = checkWorkerModelFamilyConflict(
          workers.filter((w) => isBuilder(w, other)),
          {
            id: candidate.id ?? '',
            actorId: candidate.actorId,
            harness: candidate.harness,
            modelId: candidate.modelId,
          },
          authorChain,
        );
        if (familyConflict) return familyConflict;
      } else if (builder) {
        const reverseConflict = checkBuilderAgainstReviewers(
          workers.filter((w) => isReviewer(w, other)),
          {
            id: candidate.id ?? '',
            actorId: candidate.actorId,
            harness: candidate.harness,
            modelId: candidate.modelId,
          },
        );
        if (reverseConflict) return reverseConflict;
      }
    }
  }
}

export function checkPlanEdits(
  record: ProjectRecord,
  plan: ProjectPlan,
  previous: ProjectPlan | undefined,
) {
  for (const task of record.tasks) {
    if (!protectsTask(task)) continue;
    const next = plan.tasks.find((entry) => entry.id === task.id);
    if (!next) continue;
    const old = previous?.tasks.find((entry) => entry.id === task.id);
    for (const worker of task.workers) checkReview(record.tasks, plan, next, worker);
    const state = task.state;
    if (old && state === 'done' && next.doneWhen !== old.doneWhen)
      throw new Error(`${task.id} is done; its done-when stays as it was.`);
    if (
      ((state === 'done' && !task.cancelled) || task.workers.some(holdsSlot)) &&
      isBlocked(record.tasks, next, record.conditions)
    )
      throw new Error(`${task.id} has already started and cannot wait for unfinished work.`);
  }
}

export interface ProjectProjectionContext {
  ruleRevision: number;
  activeRestrictions: readonly ProjectRestriction[];
  allRestrictions?: readonly ProjectRestriction[];
  decisions?: readonly UserDecision[];
  actionOutcomes?: readonly TrackedActionOutcome[];
  unsavedRestrictionHold?: string;
  leadDelivery?: LeadDeliveryState;
  leadDeliveryConfirmed?: boolean;
  quarantinedCount: number;
  cleanupPreviews?: readonly WorktreeCleanupPreviewResult[];
}

export function conditionRevisionHighWater(record: Readonly<ProjectRecord>): number {
  const maxItemRev = (record.conditions ?? []).reduce(
    (max, c) => Math.max(max, c.conditionRevision),
    0,
  );
  return Math.max(record.conditionRevision ?? 0, maxItemRev);
}

export function isConditionEffectivelySatisfied(cond: Readonly<AcceptanceCondition>): boolean {
  if (cond.status !== 'satisfied') return false;
  if (cond.evidence.some((ev) => ev.readPermissionRevoked === true)) return false;
  return (
    cond.evidence.length > 0 &&
    cond.evidence.some(
      (ev) => ev.verified && !ev.readPermissionRevoked && ev.kind !== 'self-report',
    )
  );
}

function isConditionList(
  value: Pick<ProjectRecord, 'conditions'> | readonly AcceptanceCondition[],
): value is readonly AcceptanceCondition[] {
  return Array.isArray(value);
}

/**
 * Shared gate predicate used by both `resolveTask` and `isBlocked`:
 * returns true when a task has zero bound conditions (D0 baseline) or when
 * EVERY condition bound to `taskId` is effectively satisfied with valid evidence.
 */
export function areTaskBoundConditionsSatisfied(
  recordOrConditions:
    | Pick<ProjectRecord, 'conditions'>
    | readonly AcceptanceCondition[]
    | undefined,
  taskId: string,
): boolean {
  const list: readonly AcceptanceCondition[] | undefined =
    recordOrConditions === undefined
      ? undefined
      : isConditionList(recordOrConditions)
        ? recordOrConditions
        : recordOrConditions.conditions;
  if (!list || list.length === 0) return true;
  const bound = list.filter((cond) => cond.boundTaskId === taskId);
  if (bound.length === 0) return true;
  return bound.every((cond) => isConditionEffectivelySatisfied(cond));
}

export function buildProjectOverview(
  record: Readonly<ProjectRecord>,
  ctx: Pick<
    ProjectProjectionContext,
    | 'ruleRevision'
    | 'activeRestrictions'
    | 'unsavedRestrictionHold'
    | 'quarantinedCount'
    | 'cleanupPreviews'
  >,
): ProjectOverviewView {
  const conditions = record.conditions ?? [];
  const satisfiedConditions = conditions.filter(isConditionEffectivelySatisfied);
  const latestEvidenceEntry = satisfiedConditions
    .flatMap((c) =>
      c.evidence
        .filter((ev) => ev.verified && !ev.readPermissionRevoked)
        .map((ev) => ({ conditionId: c.id, ev })),
    )
    .sort((a, b) => b.ev.recordedAt - a.ev.recordedAt)
    .at(0);

  const needsClarification = ctx.activeRestrictions.some(
    (r) => r.status === 'pending-clarification',
  );
  const needsUserDecision = record.waiting.length > 0 || needsClarification;

  let nextWaitTarget: ProjectOverviewView['nextWaitTarget'];
  if (record.waiting.length > 0) {
    nextWaitTarget = {
      kind: 'user',
      // Its first line only: a gate's command is for the user's card, and the Bot reads this.
      label: record.waiting[0].text.split('\n', 1)[0].slice(0, 120),
      etaMs: null,
      etaUnknown: true,
    };
  } else if (needsClarification) {
    nextWaitTarget = {
      kind: 'user',
      label: 'Awaiting user clarification on ambiguous restriction',
      etaMs: null,
      etaUnknown: true,
    };
  } else {
    const activeWorker = workersOf(record.tasks).find(
      (w) => w.state === 'working' || w.state === 'queued',
    );
    const timeWake = record.wakes
      .filter((w): w is Extract<ProjectWake, { kind: 'time' }> => w.kind === 'time')
      .sort((a, b) => a.at - b.at)
      .at(0);
    if (activeWorker) {
      nextWaitTarget = {
        kind: activeWorker.label.toLowerCase() === 'reviewer' ? 'reviewer' : 'worker',
        label: activeWorker.title ?? activeWorker.id,
        etaMs: null,
        etaUnknown: true,
      };
    } else if (timeWake) {
      nextWaitTarget = {
        kind: 'wake',
        label: timeWake.note || 'Scheduled wake',
        etaMs: timeWake.at,
        etaUnknown: false,
      };
    } else {
      nextWaitTarget = {
        kind: 'none',
        label: 'No active wait',
        etaMs: null,
        etaUnknown: true,
      };
    }
  }

  const cleanupPreviewSummary = ctx.cleanupPreviews
    ? {
        eligibleCount: ctx.cleanupPreviews.filter((p) => p.verdict === 'eligible-candidate').length,
        retainCount: ctx.cleanupPreviews.filter((p) => p.verdict === 'retain').length,
        unverifiableCount: ctx.cleanupPreviews.filter((p) => p.verdict === 'unverifiable-retain')
          .length,
      }
    : undefined;

  const projectLevelConditions = conditions.filter((c) => !c.boundTaskId);
  const projectLevelConditionsSatisfied = projectLevelConditions.filter(
    isConditionEffectivelySatisfied,
  ).length;

  return {
    protocolVersion: PROJECT_PROTOCOL_VERSION,
    conditionsSatisfied: satisfiedConditions.length,
    conditionsTotal: conditions.length,
    projectLevelConditionsCount: projectLevelConditions.length,
    projectLevelConditionsSatisfied,
    ...(latestEvidenceEntry
      ? {
          latestVerifiedEvidence: {
            conditionId: latestEvidenceEntry.conditionId,
            kind: latestEvidenceEntry.ev.kind,
            summary:
              latestEvidenceEntry.ev.note ??
              latestEvidenceEntry.ev.sourceCommit ??
              latestEvidenceEntry.ev.libraryObjectId ??
              latestEvidenceEntry.ev.kind,
            ...(latestEvidenceEntry.ev.libraryObjectId
              ? { openRef: `library:${latestEvidenceEntry.ev.libraryObjectId}` }
              : latestEvidenceEntry.ev.sourceCommit
                ? { openRef: `commit:${latestEvidenceEntry.ev.sourceCommit}` }
                : {}),
            recordedAt: latestEvidenceEntry.ev.recordedAt,
          },
        }
      : {}),
    nextWaitTarget,
    needsUserDecision,
    activeRestrictionCount: ctx.activeRestrictions.length,
    ruleRevision: ctx.ruleRevision,
    ...(ctx.unsavedRestrictionHold ? { unsavedRestrictionHold: ctx.unsavedRestrictionHold } : {}),
    hasNewCommitsAfterVerification: record.tasks.some(
      (t) => t.newCommitsAfterVerification === true,
    ),
    ...(cleanupPreviewSummary ? { cleanupPreviewSummary } : {}),
    quarantinedCount: ctx.quarantinedCount,
    downgradeProtected: effectiveDowngradeProtection(record) !== undefined,
  };
}

export function toProtocolCleanupPreviewEntry(
  entry: WorktreeCleanupPreviewResult,
): ProjectCleanupPreviewEntry {
  return {
    ...(entry.resourceKind && { resourceKind: entry.resourceKind }),
    canonicalPath: entry.canonicalPath,
    branch: entry.branch,
    verdict: entry.verdict,
    allowedToDeleteInBatch1: false,
    missingPermission: entry.missingPermission,
    retainReasons: [...entry.retainReasons],
    evidenceLocations: [...entry.evidenceLocations],
    estimatedLogicalBytes: entry.estimatedLogicalBytes,
    actualReclaimedBytesReported: null,
    recheckTrigger: entry.recheckTrigger,
    fingerprintsUnchanged: entry.fingerprintsUnchanged,
    errorCode: entry.errorCode,
  };
}

export function buildProjectDetail(
  record: Readonly<ProjectRecord>,
  ctx: ProjectProjectionContext,
): ProjectDetailView {
  const conditions = (record.conditions ?? []).map((cond) => {
    const validEvidence = cond.evidence.filter((ev) => !ev.readPermissionRevoked);
    const revokedEvidencePending = cond.evidence.some((ev) => ev.readPermissionRevoked === true);
    const latest = validEvidence.at(-1);
    return {
      id: cond.id,
      title: cond.title,
      kind: cond.kind,
      conditionRevision: cond.conditionRevision,
      status: revokedEvidencePending ? ('needs-check' as const) : cond.status,
      scope: cond.boundTaskId ? ('task' as const) : ('project' as const),
      ...(!cond.boundTaskId
        ? {
            scopeNote:
              'Project-level delivery condition (applies to overall project delivery; does not block individual subtasks).',
          }
        : {}),
      ...(cond.boundTaskId ? { boundTaskId: cond.boundTaskId } : {}),
      ...(cond.boundTaskRevision !== undefined
        ? { boundTaskRevision: cond.boundTaskRevision }
        : {}),
      ...(cond.invalidatedReason ? { invalidatedReason: cond.invalidatedReason } : {}),
      evidenceCount: validEvidence.length,
      staleHistoryCount: cond.staleHistory?.length ?? 0,
      revokedEvidencePending,
      ...(latest
        ? {
            latestEvidence: {
              id: latest.id,
              kind: latest.kind,
              forTaskRevision: latest.forTaskRevision,
              forConditionRevision: latest.forConditionRevision,
              ...(latest.sourceCommit ? { sourceCommit: latest.sourceCommit } : {}),
              ...(latest.libraryObjectId ? { libraryObjectId: latest.libraryObjectId } : {}),
              ...(latest.libraryObjectVersion !== undefined
                ? { libraryObjectVersion: latest.libraryObjectVersion }
                : {}),
              ...(latest.note ? { note: latest.note } : {}),
              recordedAt: latest.recordedAt,
            },
          }
        : {}),
      updatedAt: cond.updatedAt,
    };
  });

  const stages = record.deliveryStages;
  const lastRoutedAt = Object.values(record.dispatch?.routes ?? {})
    .flatMap((route) => route?.at ?? [])
    .sort((a, b) => b - a)
    .at(0);
  return {
    projectId: record.id,
    protocolVersion: PROJECT_PROTOCOL_VERSION,
    ruleRevision: ctx.ruleRevision,
    conditionRevision: conditionRevisionHighWater(record),
    hasGit: record.hasGit !== false,
    conditions,
    deliveryStages: {
      check: stages?.check
        ? {
            status: stages.check.status,
            ...(stages.check.summary ? { summary: stages.check.summary } : {}),
            ...(stages.check.commit ? { commit: stages.check.commit } : {}),
            updatedAt: stages.check.updatedAt,
          }
        : null,
      merge: stages?.merge
        ? {
            status: stages.merge.status,
            ...(stages.merge.summary ? { summary: stages.merge.summary } : {}),
            ...(stages.merge.commit ? { commit: stages.merge.commit } : {}),
            ...(stages.merge.targetRef ? { targetRef: stages.merge.targetRef } : {}),
            updatedAt: stages.merge.updatedAt,
          }
        : null,
      package: stages?.package
        ? {
            status: stages.package.status,
            ...(stages.package.summary ? { summary: stages.package.summary } : {}),
            updatedAt: stages.package.updatedAt,
          }
        : null,
      release: stages?.release
        ? {
            status: stages.release.status,
            ...(stages.release.summary ? { summary: stages.release.summary } : {}),
            updatedAt: stages.release.updatedAt,
          }
        : null,
    },
    decisions: (ctx.decisions ?? record.userDecisions ?? []).map((d) => ({
      id: d.id,
      verbatim: d.verbatim,
      messageId: d.messageId,
      source: d.source,
      scope: d.scope,
      kind: d.kind,
      ruleRevision: d.ruleRevision,
      status: d.status,
      ...(d.supersedesId ? { supersedesId: d.supersedesId } : {}),
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    })),
    restrictions: (ctx.allRestrictions ?? record.restrictions ?? []).map((r) => ({
      id: r.id,
      verbatim: r.verbatim,
      messageId: r.messageId,
      source: r.source,
      scope: r.scope,
      kind: r.kind,
      ruleRevision: r.ruleRevision,
      status: r.status,
      ...(r.supersedesId ? { supersedesId: r.supersedesId } : {}),
      ...(r.clarificationPrompt ? { clarificationPrompt: r.clarificationPrompt } : {}),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })),
    actionOutcomes: (ctx.actionOutcomes ?? record.actionOutcomes ?? []).map((o) => ({
      id: o.id,
      action: o.action,
      ...(o.taskId ? { taskId: o.taskId } : {}),
      ...(o.workerId ? { workerId: o.workerId } : {}),
      ruleRevision: o.ruleRevision,
      outcome: o.outcome,
      reason: o.reason,
      at: o.at,
    })),
    leadDelivery: ctx.leadDelivery
      ? {
          confirmed: ctx.leadDeliveryConfirmed === true,
          leadGeneration: ctx.leadDelivery.leadGeneration,
          compactionSeq: ctx.leadDelivery.compactionSeq,
          eventSeqHighWater: ctx.leadDelivery.eventSeqHighWater,
          ...(ctx.leadDelivery.invalidatedReason
            ? { invalidatedReason: ctx.leadDelivery.invalidatedReason }
            : {}),
          ...(ctx.leadDelivery.signalReliability
            ? { signalReliability: ctx.leadDelivery.signalReliability }
            : {}),
          updatedAt: ctx.leadDelivery.updatedAt,
        }
      : null,
    routingRationale: {
      summary: 'Each worker gets a model by how hard its work is and what your plans have left.',
      limitReadAt: lastRoutedAt ?? null,
      limitState: lastRoutedAt === undefined ? 'unknown' : 'known',
    },
    diagnostics: {
      quarantinedCount: ctx.quarantinedCount,
      downgradeProtected: effectiveDowngradeProtection(record) !== undefined,
      ...(ctx.unsavedRestrictionHold ? { unsavedRestrictionHold: ctx.unsavedRestrictionHold } : {}),
    },
  };
}

export function projectView(
  record: ProjectRecord,
  folder: string,
  overview?: ProjectOverviewView,
): ProjectView {
  const stoppedStarts = stopViews(record);
  return {
    id: record.id,
    name: record.name,
    goal: record.goal,
    cwd: record.cwd,
    folder,
    ...(record.integrationBranch && { integrationBranch: record.integrationBranch }),
    ...(record.paused && { paused: true }),
    ...(record.autoCleanup === false && { autoCleanup: false }),
    ...(record.cleanupAuthorization && { cleanupAuthorized: true }),
    ...(record.cleanupAuthorization?.remote && { cleanupRemoteAuthorized: true }),
    ...(record.autoApprove === false && { autoApprove: false }),
    ...(record.unattended && { unattended: record.unattended }),
    ...(record.models && { models: record.models }),
    ...(record.notify && { notify: record.notify }),
    ...(record.access && { access: record.access }),
    ...(record.pinned && { pinned: true }),
    ...(record.mark && { mark: record.mark }),
    lead: record.lead,
    ...(record.earlierLeads && { earlierLeads: record.earlierLeads }),
    tasks: record.tasks.map(
      ({
        id,
        title: planTitle,
        state,
        workers,
        resolvedSummary,
        resolvedAt,
        dependsOn,
        basis,
        design,
        cancelled,
        unaccepted,
      }) => {
        const title = planTitle ?? id;
        const waitsFor =
          state === 'done'
            ? []
            : unfinishedDependencies(record.tasks, { dependsOn }, record.conditions);
        return {
          id,
          title,
          state,
          ...(resolvedSummary && { resolvedSummary }),
          ...(resolvedAt && { resolvedAt }),
          ...(cancelled && { cancelled }),
          ...(unaccepted && { unaccepted }),
          ...(dependsOn?.length && { dependsOn }),
          ...(basis?.length && { basis }),
          ...(design && {
            design: {
              workerId: design.workerId,
              ...(design.canvasId && { canvasId: design.canvasId }),
              ...(design.approval && { approvedAt: design.approval.at }),
            },
          }),
          ...(waitsFor.length > 0 && { waitsFor }),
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
              assignmentId,
              pauseReason,
              queuedLaunch,
              reportedAt,
              changedFiles,
              worktree,
              baseCommit,
              changeCommits,
              cleanup,
              remoteCleanup,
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
              ...(record.reportFollowUps?.[id]?.state === 'failed' &&
                record.reportFollowUps[id].assignmentId === assignmentId && {
                  missingReport: record.reportFollowUps[id].note,
                }),
              ...(state === 'paused' && pauseReason && { pauseReason }),
              ...(state === 'paused' &&
                (queuedLaunch !== undefined ||
                  (worktree !== undefined && modelId !== undefined)) && {
                  canContinue: true as const,
                }),
              ...(reportedAt !== undefined && { reportedAt }),
              ...(changedFiles !== undefined && { changedFiles }),
              ...(worktree &&
                baseCommit &&
                (cleanup?.state !== 'removed' || changeCommits) && { baseCommit }),
              // Turned off, nothing rechecks it, so the reason would go stale.
              ...(cleanup?.state === 'kept' && record.autoCleanup !== false && { cleanup }),
              ...(remoteCleanup && { remoteCleanup }),
              ...(record.dispatch?.routes[id] && { route: record.dispatch.routes[id] }),
              ...(cleanup?.state === 'removed' && {
                cleanup: { state: cleanup.state, bytes: cleanup.bytes },
              }),
            }),
          ),
        };
      },
    ),
    ...(stoppedStarts.length > 0 && { stoppedStarts }),
    waiting: record.waiting.map((item) => ({
      id: item.id,
      kind: item.kind,
      ...(item.taskId ? { taskId: item.taskId } : {}),
      ...(item.workerId ? { workerId: item.workerId } : {}),
      text: item.text,
      options: item.options,
      ...(item.kind === 'failure' && { choices: choiceViews(record, item) }),
      ...(item.kind === 'gate' && 'requestId' in item.step ? { request: item.step } : {}),
      ...(item.kind === 'gate' && 'command' in item.step && item.step.command
        ? { command: item.step.command }
        : {}),
      createdAt: item.createdAt,
    })),
    ...(overview ? { overview } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.archivedAt === undefined ? {} : { archivedAt: record.archivedAt }),
  };
}

export function gateControlledAction(gate: Gate): ControlledActionRequest {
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

export async function inspectProjectStorage(
  store: ProjectStore,
  folder: ProjectFolder,
): Promise<ProjectServiceInspection> {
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
  return { ...inspection, hasPendingHandoffUndo, planStates };
}

export function buildStorageDiagnostics(
  inspection: ProjectStoreInspection,
): ProjectStorageDiagnostics {
  return {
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
}

/** Saves what 1.8.4 and earlier set each task's worker to run as, before its release drops that. */
function withEarlierRuns(record: ProjectRecord, plan: ProjectPlan): ProjectRecord['dispatch'] {
  const { routes, stops, earlier } = record.dispatch ?? { routes: {}, stops: [] };
  const found = plan.tasks.flatMap(({ id, harness }): [string, EarlierRun][] => {
    const worker = record.tasks
      .find((task) => task.id === id)
      ?.workers.findLast((w) => w.harness === harness && !routes[w.id]);
    if (!worker || earlier?.[id]) return [];
    const { model = worker.modelId, effort, ultracode, profile } = worker.queuedLaunch ?? {};
    // A Droid launch without a profile was one on the main login.
    const login = worker.queuedLaunch && worker.harness === 'droid' ? (profile ?? 'main') : profile;
    return [
      [
        id,
        {
          harness: worker.harness,
          ...(model && { model }),
          ...(login && { profile: login }),
          ...(effort && { effort }),
          ...(ultracode && { ultracode }),
        },
      ],
    ];
  });
  if (!found.length) return record.dispatch;
  return { routes, stops, earlier: { ...earlier, ...Object.fromEntries(found) } };
}

export async function reconcileRecordsOnOpen(
  records: ProjectRecord[],
  folder: ProjectFolder,
  now: () => number,
): Promise<boolean> {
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
    // Cold start: invalidate any previously tracked lead delivery cursor, AND initialize + invalidate
    // whenever a bound lead has active restrictions/decisions even if leadDelivery was not yet created.
    const hasActiveRules = (record.restrictions ?? []).some(
      (entry) => entry.status === 'active' || entry.status === 'pending-clarification',
    );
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
    } else if (!record.leadDelivery && record.lead.appSessionId && hasActiveRules) {
      record.leadDelivery = {
        leadGeneration: record.earlierLeads?.length ?? 0,
        compactionSeq: 0,
        eventSeqHighWater: 0,
        taskRevision: 0,
        invalidatedReason: 'cold-start',
        signalReliability: record.lead.provider === 'droid' ? 'reliable' : 'unreliable',
        deliveredUserMessageIds: [],
        recentEvents: [],
        updatedAt: now(),
      };
      changed = true;
    }
    // PLAN.md may have committed just before a crash, ahead of records.json.
    try {
      const planFile = await folder.readIfPresent(record.id, 'PLAN.md');
      const parsed = planFile ? parsePlan(planFile.content) : undefined;
      const plan = parsed?.ok ? parsed.value : undefined;
      if (plan) {
        const tasks = reconcileTasks(record, plan);
        changed ||=
          tasks.length !== record.tasks.length || tasks.some((task, i) => task !== record.tasks[i]);
        record.tasks = tasks;
        const dispatch = withEarlierRuns(record, plan);
        changed ||= dispatch !== record.dispatch;
        record.dispatch = dispatch;
      }
      const lead = renderLead(record, plan);
      if ((await folder.readIfPresent(record.id, 'LEAD.md'))?.content !== lead)
        await folder.put(record.id, 'LEAD.md', lead);
    } catch (error) {
      console.warn('Could not refresh Project from PLAN.md:', error);
    }
  }
  return changed;
}

export function validateAndBuildWorkerAdmission(params: {
  record: ProjectRecord;
  plan: ProjectPlan;
  tasks: ProjectTask[];
  taskId: string;
  launch: WorkerLaunchInput;
  autoFixSlots: ReadonlyMap<string, string>;
  now: number;
  assertWorkerSettled: (worker: ProjectWorker) => void;
}): { admission: WorkerAdmission; bound: ProjectWorker; next: ProjectRecord } {
  const { record, plan, tasks, taskId, launch, autoFixSlots, now, assertWorkerSettled } = params;
  const task = tasks.find((t) => t.id === taskId);
  const spec = plan.tasks.find((t) => t.id === taskId);
  if (!task || !spec || task.state === 'done' || task.pendingQuestion)
    throw new Error(`${taskId} is not ready to start.`);
  const { workerId, label, harness, model, worktree, branch, baseCommit, appSessionId, ports } =
    launch;
  const previous = task.workers.find((w) => w.id === workerId);
  const redoOf = launch.route?.redo?.of;
  if (
    !previous &&
    redoOf &&
    Object.entries(record.dispatch?.routes ?? {}).some(
      ([id, route]) => id !== redoOf && route?.redo?.of === redoOf,
    )
  )
    throw new Error(`${redoOf} already has a stronger replacement.`);
  if (previous) assertWorkerSettled(previous);
  const others = tasks.map((t) =>
    t === task ? { ...t, workers: t.workers.filter((w) => w !== previous) } : t,
  );
  checkReview(others, plan, spec, { id: workerId, label, harness, modelId: model });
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
      previous.state === 'queued' && !previous.worktree && previous.queuedLaunch?.restart === false;
    if (
      (previous.harness !== harness && !launch.moved) ||
      (!firstCheckout && (previous.worktree !== worktree || previous.branch !== branch))
    )
      throw new Error(`${workerId} must restart on the same harness in its own worktree.`);
    if (previous.appSessionId && autoFixSlots.has(previous.appSessionId))
      throw new Error(`${workerId} is fixing its pull request. Restart it once that is done.`);
  }
  if (
    appSessionId &&
    (appSessionId === record.lead.appSessionId ||
      workers.some((w) => w !== previous && w.appSessionId === appSessionId))
  )
    throw new Error(`${taskId} needs a worker session of its own.`);
  const other = workers.find(
    (w) =>
      w !== previous &&
      worktree !== undefined &&
      w.worktree === worktree &&
      (w.pendingStart !== undefined ||
        (w.state !== 'done' && w.state !== 'paused' && w.state !== 'stopped') ||
        (w.appSessionId !== undefined && autoFixSlots.has(w.appSessionId))),
  );
  if (other)
    throw new Error(
      `${other.id} is still working in this checkout. Start ${workerId} once it is done.`,
    );
  const admission: WorkerAdmission = launch.queuedLaunch
    ? { state: 'queued', position: queuedWorkers(tasks).length + 1 }
    : { state: 'working' };
  if (
    launch.queuedLaunch
      ? appSessionId !== undefined
      : !appSessionId || !worktree || !branch || isBlocked(tasks, spec, record.conditions)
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
      now,
    );
  }
  const updated = {
    ...task,
    workers: previous
      ? task.workers.map((w) => (w === previous ? bound : w))
      : [...task.workers, bound],
  };
  return {
    admission,
    bound,
    next: { ...record, tasks: tasks.map((t) => (t === task ? updated : t)) },
  };
}

function taskBasisKey(entry: ProjectTaskBasis): string {
  return entry.kind === 'artifact' ? `artifact:${entry.artifactId}` : `canvas:${entry.canvasId}`;
}

/** Merges explicit basis entries into a task; returns undefined when nothing new was added. */
export function mergeTaskBasis(
  existing: readonly ProjectTaskBasis[] | undefined,
  incoming: readonly ProjectTaskBasis[] | undefined,
): ProjectTaskBasis[] | undefined {
  if (!incoming?.length) return undefined;
  const seen = new Set((existing ?? []).map(taskBasisKey));
  const added = incoming.filter((entry) => {
    const key = taskBasisKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!added.length) return undefined;
  return [...(existing ?? []), ...added];
}

export function buildPendingWorkerStart(params: {
  previous: ProjectWorker | undefined;
  bound: ProjectWorker;
  oldBriefContent: string | undefined;
  latestCanonicalContent: string | undefined;
  previousBriefFrom: string | undefined;
  previousBasis?: ProjectTaskBasis[];
  briefVersion: string;
}): NonNullable<ProjectWorker['pendingStart']> {
  const {
    previous,
    bound,
    oldBriefContent,
    latestCanonicalContent,
    previousBriefFrom,
    previousBasis,
    briefVersion,
  } = params;
  return {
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
    previousBrief: oldBriefContent,
    previousCanonical: latestCanonicalContent,
    previousBriefFrom,
    ...(previousBasis !== undefined && { previousBasis }),
    briefVersion,
  };
}

export function applyGateAnswerToRecord(
  record: ProjectRecord,
  gate: Gate,
  decision: 'Approve' | 'Deny',
  worktree: string | undefined,
  now: number,
): {
  next: ProjectRecord;
  approved: ProjectCommandGrant | undefined;
  oldest: ProjectCommandGrant | undefined;
} {
  const waiting = record.waiting.filter((item) => item !== gate);
  const command = 'command' in gate.step ? gate.step.command : undefined;
  let approved: ProjectCommandGrant | undefined;
  if (command && decision === 'Approve') {
    if (!worktree) throw new Error('This Project worker has no worktree.');
    approved = {
      command,
      assignmentId: gate.assignmentId,
      worktree,
      expiresAt: now + 30 * 60_000,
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
  return { next: { ...record, tasks, waiting }, approved, oldest };
}

export function rollbackGateAnswerToRecord(
  record: ProjectRecord,
  gate: Gate,
  grant: ProjectCommandGrant | undefined,
  evicted: ProjectCommandGrant | undefined,
): ProjectRecord {
  const tasks = mapWorkers(record.tasks, (worker) => {
    if (!grant || worker.id !== gate.workerId) return worker;
    const commandGrants = (worker.commandGrants ?? []).filter((entry) => entry !== grant);
    if (evicted) commandGrants.unshift(evicted);
    return { ...worker, commandGrants };
  });
  const replaced = record.waiting.some(
    (item) => item.kind === 'gate' && item.workerId === gate.workerId,
  );
  const waiting = replaced ? record.waiting : [...record.waiting, gate];
  return { ...record, tasks, waiting };
}

export function validateTaskResolution(params: {
  record: ProjectRecord;
  tasks: readonly ProjectTask[];
  taskId: string;
  conditions?: readonly AcceptanceCondition[];
  leadSelfDeliverable?: boolean;
  hasVerifiedEvidence?: boolean;
  /** Closing a task that will not be done asks only that nothing still runs on it. */
  cancelled?: boolean;
}): ProjectTask {
  const { record, tasks, taskId, leadSelfDeliverable, hasVerifiedEvidence } = params;
  const effectiveConditions = params.conditions ?? record.conditions;
  const task = tasks.find((t) => t.id === taskId);
  if (!task) throw new Error(`${taskId} is not in PLAN.md. Add it with update_plan first.`);
  if (task.state === 'done')
    throw new Error(`${taskId} is already done. Add a new task with update_plan to do more.`);
  if (record.waiting.some((item) => item.taskId === taskId))
    throw new Error(`${taskId} is waiting on you. Wait for the open item to be answered first.`);
  const active = task.workers.find(
    (w) => w.state === 'working' || w.state === 'queued' || w.state === 'waiting on you',
  );
  if (active)
    throw new Error(
      `${taskId} still has active worker ${active.id} (${active.state}). Wait for it to report or end it with interrupt_agent first.`,
    );
  if (params.cancelled) return task;
  if (isBlocked(tasks, task, effectiveConditions))
    throw new Error(`${taskId} still has unresolved dependencies.`);
  if (task.design && !task.design.approval)
    throw new Error(
      `${taskId} is a design the user has not approved. Only they can, from the task; ask them to look.`,
    );
  if (!areTaskBoundConditionsSatisfied(effectiveConditions, taskId)) {
    const unsatisfied = (effectiveConditions ?? [])
      .filter((c) => c.boundTaskId === taskId && !isConditionEffectivelySatisfied(c))
      .map((c) => `${c.id} (${c.status})`);
    throw new Error(
      `CONDITIONS_UNSATISFIED: ${taskId} cannot be resolved while bound acceptance conditions remain unsatisfied: ${unsatisfied.join(', ')}.`,
    );
  }
  const hasWorker = task.workers.some((worker) => worker.started);
  if (!hasWorker && !(leadSelfDeliverable && hasVerifiedEvidence))
    throw new Error(`No worker has worked on ${taskId} yet. Delegate it with start_agent first.`);
  return task;
}

export function buildFinishedWorkerStartRecord(
  record: ProjectRecord,
  {
    taskId,
    worker,
    admitted,
    briefFromRestored,
    now,
    registration,
  }: {
    taskId: string;
    worker: ProjectWorker;
    admitted: boolean;
    briefFromRestored: boolean;
    now?: number;
    registration?: WorktreeRegistration;
  },
): ProjectRecord {
  const { pendingStart, ...settled } = worker;
  if (!pendingStart) return record;
  const { previous, previousBriefFrom, previousBasis, previousRoute } = pendingStart;
  if (admitted) {
    delete settled.pauseReason;
    if (settled.failure?.recovery === 'stronger') delete settled.crashRetried;
    delete settled.failure;
    if (pendingStart.rework) settled.reworks = (settled.reworks ?? 0) + 1;
    if (holdsSlot(worker)) settled.started = true;
  }
  if (!admitted && previous) {
    if (pendingStart.clearCheckout) {
      delete settled.worktree;
      delete settled.branch;
      delete settled.baseCommit;
      delete settled.changeCommits;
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
  const removed = !admitted && !previous;
  const isAuthorRole =
    settled.label.toLowerCase() !== 'reviewer' &&
    settled.label.toLowerCase() !== 'tester' &&
    settled.label.toLowerCase() !== 'qa';
  const tasks = record.tasks.map((t) => {
    if (t.id !== taskId) return t;
    const { briefFrom, basis: currentBasis, ...rest } = t;
    const workers = t.workers.flatMap((w) => (w === worker ? (removed ? [] : [settled]) : [w]));
    const rolledBack = briefFrom === worker.id && (briefFromRestored || removed);
    const owner = rolledBack ? previousBriefFrom : briefFrom;
    const basis =
      !admitted && previousBasis !== undefined
        ? previousBasis.length
          ? previousBasis
          : undefined
        : currentBasis;
    let authorChain = t.authorChain;
    if (admitted && settled.started && isAuthorRole) {
      const existingChain = t.authorChain ?? [];
      const actorId = settled.appSessionId ?? settled.id;
      const alreadyRecorded = existingChain.some(
        (entry) =>
          entry.actorId === actorId &&
          entry.tool === settled.harness &&
          entry.model === settled.modelId,
      );
      if (!alreadyRecorded) {
        authorChain = [
          ...existingChain,
          {
            step: existingChain.length + 1,
            role:
              existingChain.length === 0
                ? 'initial-author'
                : previous
                  ? 'handoff-continuation'
                  : 'author',
            actorId,
            tool: settled.harness,
            ...(settled.modelId ? { model: settled.modelId } : {}),
            modelFamily: normalizeModelFamily({
              model: settled.modelId,
              tool: settled.harness,
            }),
            ...(settled.baseCommit ? { commit: settled.baseCommit } : {}),
            ...(now !== undefined ? { recordedAt: now } : {}),
          },
        ];
      }
    }
    return {
      ...rest,
      ...(basis?.length && { basis }),
      ...(owner && workers.some((w) => w.id === owner) && { briefFrom: owner }),
      ...(authorChain?.length ? { authorChain } : {}),
      workers,
    };
  });
  const worktreeRegistrations = registration
    ? [
        ...(record.worktreeRegistrations ?? []).filter(
          (item) => item.canonicalPath !== registration.canonicalPath,
        ),
        { ...registration, assignmentId: worker.assignmentId },
      ]
    : record.worktreeRegistrations;
  let dispatch = record.dispatch;
  if (!admitted && previousRoute !== undefined && dispatch) {
    const routes = previousRoute
      ? { ...dispatch.routes, [worker.id]: previousRoute }
      : Object.fromEntries(Object.entries(dispatch.routes).filter(([id]) => id !== worker.id));
    dispatch = { ...dispatch, routes };
  }
  return { ...record, dispatch, tasks, ...(worktreeRegistrations && { worktreeRegistrations }) };
}

export function buildUpdatedConditionsWithRevision(
  record: Readonly<ProjectRecord>,
  expectedRevision: number,
  inputs: readonly ProjectConditionInput[],
  now: number,
): { conditions: AcceptanceCondition[]; conditionRevision: number } {
  const currentRev = conditionRevisionHighWater(record);
  if (expectedRevision !== currentRev) {
    throw new Error(
      `REVISION_CONFLICT: Expected condition revision ${String(expectedRevision)}, but current revision is ${String(currentRev)}.`,
    );
  }
  const existing = record.conditions ?? [];
  const existingById = new Map(existing.map((c) => [c.id, c]));
  const nextIds = new Set(inputs.map((item) => item.id));
  const anyRemoved = existing.some((c) => !nextIds.has(c.id));
  const nextRev = currentRev + 1;
  let anyChanged = anyRemoved;

  const conditions = inputs.map((item): AcceptanceCondition => {
    const prior = existingById.get(item.id);
    const nextBoundTaskId =
      item.boundTaskId === null || item.boundTaskId === undefined || item.boundTaskId === ''
        ? undefined
        : item.boundTaskId;
    const nextIndepFix = item.independentOfFixSource ? true : undefined;
    const nextIndepDoneWhen = item.independentOfDoneWhenChange ? true : undefined;
    if (!prior) {
      anyChanged = true;
      return {
        id: item.id,
        title: item.title,
        kind: item.kind,
        conditionRevision: nextRev,
        status: 'pending',
        ...(nextBoundTaskId ? { boundTaskId: nextBoundTaskId } : {}),
        ...(nextIndepFix ? { independentOfFixSource: true } : {}),
        ...(nextIndepDoneWhen ? { independentOfDoneWhenChange: true } : {}),
        evidence: [],
        updatedAt: now,
      };
    }
    const changed =
      prior.title !== item.title ||
      prior.kind !== item.kind ||
      prior.boundTaskId !== nextBoundTaskId ||
      Boolean(prior.independentOfFixSource) !== Boolean(nextIndepFix) ||
      Boolean(prior.independentOfDoneWhenChange) !== Boolean(nextIndepDoneWhen);
    if (!changed) return prior;
    anyChanged = true;
    const keepBoundRevision =
      nextBoundTaskId !== undefined && nextBoundTaskId === prior.boundTaskId
        ? prior.boundTaskRevision
        : undefined;
    const updated: AcceptanceCondition = {
      ...prior,
      title: item.title,
      kind: item.kind,
      conditionRevision: nextRev,
      status: prior.status === 'satisfied' ? 'stale' : prior.status,
      ...(prior.status === 'satisfied'
        ? {
            invalidatedReason: 'Acceptance condition specification updated',
            staleHistory: [
              ...(prior.staleHistory ?? []),
              {
                conditionRevision: prior.conditionRevision,
                taskRevision: prior.boundTaskRevision ?? 1,
                invalidatedAt: now,
                reason: 'Acceptance condition specification updated',
                evidence: prior.evidence,
              },
            ],
          }
        : {}),
      updatedAt: now,
    };
    if (nextBoundTaskId) updated.boundTaskId = nextBoundTaskId;
    else delete updated.boundTaskId;
    if (keepBoundRevision !== undefined) updated.boundTaskRevision = keepBoundRevision;
    else delete updated.boundTaskRevision;
    if (nextIndepFix) updated.independentOfFixSource = true;
    else delete updated.independentOfFixSource;
    if (nextIndepDoneWhen) updated.independentOfDoneWhenChange = true;
    else delete updated.independentOfDoneWhenChange;
    return updated;
  });

  return {
    conditions,
    conditionRevision: anyChanged ? nextRev : currentRev,
  };
}

export function buildNextWakesList(params: {
  record: Readonly<ProjectRecord>;
  wake: WakeRequest & { id?: string };
  now: number;
  maxWakeMinutes: number;
  wakeTooLate: string;
  storedWakeLimit: number;
  newId: string;
}): { wakes: ProjectWake[]; stored: ProjectWake } {
  const { record, wake, now, maxWakeMinutes, wakeTooLate, storedWakeLimit, newId } = params;
  if (wake.kind === 'time' && wake.at > now + maxWakeMinutes * 60_000) throw new Error(wakeTooLate);
  const replaces = (known: ProjectWake) =>
    known.id === wake.id ||
    (wake.kind === 'pull-request' && known.kind === 'pull-request' && known.url === wake.url);
  const prior = record.wakes.find(replaces);
  const kept = record.wakes.filter((known) => !replaces(known));
  const leadWakes = kept.filter((known) => known.kind !== 'time' || !known.resumes);
  if (!(wake.kind === 'time' && wake.resumes) && leadWakes.length >= storedWakeLimit)
    throw new Error('This Project already has 5 wakes set. They clear when they fire.');
  const stored: ProjectWake = { ...wake, id: wake.id ?? prior?.id ?? newId };
  if (
    stored.kind === 'pull-request' &&
    prior?.kind === 'pull-request' &&
    prior.url === stored.url &&
    prior.seen
  )
    stored.seen ??= prior.seen;
  return { wakes: [...kept, stored], stored };
}

export function buildFailureOffer(
  record: Readonly<ProjectRecord>,
  offer: Omit<Extract<ProjectWaiting, { kind: 'failure' }>, 'id' | 'kind' | 'createdAt'>,
  id: string,
  now: number,
  clearWorkerRecovery = false,
): ProjectRecord {
  const prior = record.waiting.find(
    (item) =>
      item.kind === 'failure' && item.taskId === offer.taskId && item.workerId === offer.workerId,
  );
  const item = {
    ...offer,
    id,
    kind: 'failure' as const,
    createdAt: prior?.createdAt ?? now,
  };
  const waiting = record.waiting.filter((entry) => entry !== prior);
  // The card can be tapped as soon as this save publishes it.
  const tasks = clearWorkerRecovery
    ? mapWorkers(record.tasks, (worker) =>
        worker.id === offer.workerId &&
        worker.appSessionId === offer.workerAppSessionId &&
        worker.assignmentId === offer.workerAssignmentId
          ? { ...worker, failure: undefined }
          : worker,
      )
    : record.tasks;
  const wake = isUnattended(record) ? waitForReset(record, item, now) : undefined;
  if (!wake) return { ...record, tasks, waiting: [...waiting, item] };
  const wakes = record.wakes.filter(
    (known) => known.kind !== 'time' || known.resumes !== wake.resumes,
  );
  return { ...record, tasks, waiting, wakes: [...wakes, wake] };
}
