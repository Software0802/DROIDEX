import type {
  ProjectLead,
  ProjectPlan,
  ProjectTaskState,
  ProjectView,
  ProviderKind,
} from '@droidex/protocol';

import { harnessNames } from '../providers/harnessNames.js';
import { parsePlan, renderLead, type Brief } from './formats.js';
import type { ProjectFolder } from './projectFolder.js';
import { checkWorkerModelFamilyConflict, isTaskRevisionSpecChanged } from './projectProofs.js';
import type { ControlledActionRequest } from './projectRestrictions.js';
import type {
  ProjectReconciliationRow,
  ProjectStore,
  ProjectStoreInspection,
  QuarantinedProject,
} from './projectStore.js';
import type {
  LeadDeliveryState,
  ProjectCommandGrant,
  ProjectRecord,
  ProjectTask,
  ProjectWaiting,
  ProjectWorker,
} from './types.js';

export const COMMAND_GRANT_LIMIT = 8;

export type Gate = Extract<ProjectWaiting, { kind: 'gate' }>;
export type Failure = Extract<ProjectWaiting, { kind: 'failure' }>;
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
  removeUnstartedWorktree?: () => Promise<void>;
  queuedLaunch?: ProjectWorker['queuedLaunch'];
  brief: Brief;
  baseVersion?: string;
  planVersion: string;
  expectedWorker?: ProjectWorker;
  moved?: boolean;
  checkCurrent: () => void;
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
      ...workersOf(record.tasks),
      ...record.tasks.flatMap(({ rescue }) => rescue ?? []),
    ])
      if (appSessionId && !owners.has(appSessionId)) owners.set(appSessionId, record);
  return owners;
}

export function workersOf(tasks: readonly ProjectTask[]) {
  return tasks.flatMap((task) => task.workers);
}

export function mapWorkers(tasks: ProjectTask[], edit: (worker: ProjectWorker) => ProjectWorker) {
  return tasks.map((task) => {
    const workers = task.workers.map(edit);
    return workers.some((worker, i) => worker !== task.workers[i]) ? { ...task, workers } : task;
  });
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
  if (!task.workers.length) return 'planned';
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

export function holdsSlot(task: ProjectWorker): boolean {
  return (task.resumeState ?? task.state) === 'working';
}

export function queuedWorkers(tasks: readonly ProjectTask[], settledOnly = false) {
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
    spec.dependsOn?.some(
      (id) =>
        !tasks.some(
          (task) =>
            task.id === id &&
            task.state === 'done' &&
            task.verificationStatus !== 'stale-revision',
        ),
    ) ?? false
  );
}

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
    const { id, title, dependsOn, doneWhen, assumptions } = spec;
    const task = record.tasks.find((entry) => entry.id === id);
    const dependencies = dependsOn?.length ? dependsOn : undefined;
    if (!task)
      return {
        id,
        title,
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
      task.dependsOn?.join() === dependencies?.join() &&
      !specChanged &&
      sameSnapshots
    )
      return task;
    return {
      ...task,
      title,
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
  candidate: Pick<ProjectWorker, 'label' | 'harness'> & { id?: string; modelId?: string },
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
      if (reviewer && candidate.modelId) {
        const familyConflict = checkWorkerModelFamilyConflict(
          workers.filter((w) => isBuilder(w, spec)),
          { id: candidate.id ?? '', harness: candidate.harness, modelId: candidate.modelId },
        );
        if (familyConflict) return familyConflict;
      }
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
      if (reviewer && candidate.modelId) {
        const familyConflict = checkWorkerModelFamilyConflict(
          workers.filter((w) => isBuilder(w, other)),
          { id: candidate.id ?? '', harness: candidate.harness, modelId: candidate.modelId },
        );
        if (familyConflict) return familyConflict;
      }
    }
  }
}

export function checkPlanEdits(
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

export function projectView(record: ProjectRecord, folder: string): ProjectView {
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
      const planFile = await folder.readIfPresent(record.id, 'PLAN.md');
      const parsed = planFile ? parsePlan(planFile.content) : undefined;
      const plan = parsed?.ok ? parsed.value : undefined;
      if (plan) {
        const tasks = reconcileTasks(record, plan);
        changed ||=
          tasks.length !== record.tasks.length ||
          tasks.some((task, i) => task !== record.tasks[i]);
        record.tasks = tasks;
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

export function buildPendingWorkerStart(params: {
  previous: ProjectWorker | undefined;
  bound: ProjectWorker;
  oldBriefContent: string | undefined;
  latestCanonicalContent: string | undefined;
  previousBriefFrom: string | undefined;
  briefVersion: string;
}): NonNullable<ProjectWorker['pendingStart']> {
  const {
    previous,
    bound,
    oldBriefContent,
    latestCanonicalContent,
    previousBriefFrom,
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
  leadSelfDeliverable?: boolean;
  hasVerifiedEvidence?: boolean;
}): ProjectTask {
  const { record, tasks, taskId, leadSelfDeliverable, hasVerifiedEvidence } = params;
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
  if (isBlocked(tasks, task)) throw new Error(`${taskId} still has unresolved dependencies.`);
  const hasWorker = task.workers.some((worker) => worker.started);
  if (!hasWorker && !(leadSelfDeliverable && hasVerifiedEvidence))
    throw new Error(`No worker has worked on ${taskId} yet. Delegate it with start_agent first.`);
  return task;
}

export function buildFinishedWorkerStartTasks(params: {
  tasks: readonly ProjectTask[];
  taskId: string;
  worker: ProjectWorker;
  admitted: boolean;
  briefFromRestored: boolean;
}): { tasks: ProjectTask[]; removed: boolean } {
  const { tasks, taskId, worker, admitted, briefFromRestored } = params;
  const { pendingStart, ...settled } = worker;
  if (!pendingStart) return { tasks: [...tasks], removed: false };
  const { previous, previousBriefFrom } = pendingStart;
  if (admitted && holdsSlot(worker)) settled.started = true;
  if (!admitted && previous) {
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
  const removed = !admitted && !previous;
  const nextTasks = tasks.map((t) => {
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
  return { tasks: nextTasks, removed };
}
