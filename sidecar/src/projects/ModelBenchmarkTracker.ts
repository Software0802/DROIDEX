import { createHash } from 'node:crypto';
import {
  PROVIDER_KINDS,
  type ProviderKind,
  type ReasoningEffort,
  type ServerEvent,
  type SessionSummary,
  type TranscriptEvent,
} from '@droidex/protocol';
import { reasoningEffortSchema } from '@droidex/protocol/wire';
import { z } from 'zod';

import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { LibraryService } from '../library/LibraryService.js';
import { classifyHarnessFailure } from './harnessFailures.js';
import {
  deriveWorkerDifficulty,
  EMPTY_DIFFICULTY,
  mergeMistakes,
  MODEL_BENCHMARK_DEFAULT_TITLE,
  MODEL_BENCHMARK_TAG,
  modelBenchmarkArtifactId,
  modelBenchmarkInflightMetaKey,
  modelBenchmarkLedgerMetaKey,
  parseModelBenchmarkLedger,
  renderModelBenchmarkMarkdown,
  sanitizeBenchmarkText,
  sanitizeBenchmarkTitle,
  upsertBenchmarkEntry,
  type ModelBenchmarkEntry,
  type ModelBenchmarkLedger,
  type ModelBenchmarkOutcome,
  type ModelBenchmarkRole,
  type WorkerDifficultyContext,
  type WorkerLaunchBenchmarkMeta,
} from './modelBenchmark.js';
import type { ProjectService } from './ProjectService.js';
import { errorMessage } from './projectTools.js';
import type { ProjectSessions } from './sessions.js';
import type { LeadWake, ProjectRecord, ProjectTask, ProjectWorker } from './types.js';

type BenchmarkLibrary = Pick<
  LibraryService,
  'closed' | 'metaValue' | 'setMetaKey' | 'saveArtifact' | 'readArtifact'
>;

interface InflightRun {
  projectId: string;
  runKey: string;
  role: ModelBenchmarkRole;
  taskId: string | null;
  workerId: string | null;
  assignmentId: string | null;
  appSessionId: string | null;
  taskTitle: string | null;
  workKind: string | null;
  difficultyContext: WorkerDifficultyContext | null;
  agent: ProviderKind | null;
  model: string | null;
  effort: ReasoningEffort | null;
  startedAt: number | null;
  waitMs: number | null;
  activeMs: number | null;
  segmentKind: 'active' | 'waiting' | null;
  segmentSince: number | null;
  lastSeenAt: number | null;
  reworkCount: number;
  qualityReworkCount?: number;
  mistakes: string[];
  pendingOutcome?: ModelBenchmarkOutcome;
  awaitingAutoRetry?: boolean;
  wakeIds?: string[];
  notedFollowUpRequested?: boolean;
  notedFollowUpFailed?: boolean;
}

interface PendingWorkerLaunch extends WorkerLaunchBenchmarkMeta {
  taskId: string;
  workerId: string;
  harness: ProviderKind;
  model: string;
  effort?: ReasoningEffort;
  restart: boolean;
  moved?: true;
  at: number;
  appSessionId?: string;
  streamingSince?: number;
  endedStreamingAt?: number;
  preActiveMs: number;
  preWaitMs: number;
  preMistakes: string[];
  hadGate?: boolean;
}

interface PendingLeadDelivery {
  wakes?: readonly LeadWake[];
  autoFix: boolean;
  queuedAt?: number;
  deliverAt: number;
  taskTitle: string;
  workKind: string;
  wakeIds?: string[];
}

interface FailedLeadWakeBatch {
  appSessionId: string;
  runKey: string;
  wakeIds: string[];
}

const inflightRunSchema = z.object({
  projectId: z.string().min(1),
  runKey: z.string().min(1),
  role: z.enum(['worker', 'lead']),
  taskId: z.string().nullable(),
  workerId: z.string().nullable(),
  assignmentId: z.string().nullable(),
  appSessionId: z.string().nullable(),
  taskTitle: z.string().nullable(),
  workKind: z.string().nullable(),
  difficultyContext: z
    .object({
      explicit: z
        .object({
          scope: z.number().int().min(0).max(3).optional(),
          cross_process: z.number().int().min(0).max(3).optional(),
          unknown: z.number().int().min(0).max(3).optional(),
          risk: z.number().int().min(0).max(3).optional(),
        })
        .optional(),
      mayTouch: z.array(z.string()).optional(),
      changedFiles: z.number().int().nonnegative().optional(),
      dependsOn: z.array(z.string()).optional(),
      assumptions: z.array(z.string()).optional(),
      kind: z
        .enum([
          'plan',
          'research',
          'reproduce',
          'review',
          'implement',
          'fix',
          'chore',
          'operation',
          'retrieval',
        ])
        .optional(),
      basis: z.string().optional(),
      isRedo: z.boolean().optional(),
      hadGate: z.boolean().optional(),
      hasActiveRestrictions: z.boolean().optional(),
      hasBoundConditions: z.boolean().optional(),
    })
    .nullable(),
  agent: z.enum(PROVIDER_KINDS).nullable(),
  model: z.string().nullable(),
  effort: reasoningEffortSchema.nullable(),
  startedAt: z.number().int().nonnegative().nullable(),
  waitMs: z.number().int().nonnegative().nullable(),
  activeMs: z.number().int().nonnegative().nullable(),
  segmentKind: z.enum(['active', 'waiting']).nullable(),
  segmentSince: z.number().int().nonnegative().nullable(),
  lastSeenAt: z.number().int().nonnegative().nullable(),
  reworkCount: z.number().int().nonnegative(),
  qualityReworkCount: z.number().int().nonnegative().optional(),
  mistakes: z.array(z.string()),
  pendingOutcome: z.enum(['success', 'failed', 'interrupted']).optional(),
  awaitingAutoRetry: z.boolean().optional(),
  wakeIds: z.array(z.string()).optional(),
  notedFollowUpRequested: z.boolean().optional(),
  notedFollowUpFailed: z.boolean().optional(),
});

const inflightStoreSchema = z.object({
  version: z.literal(1),
  runs: z.array(inflightRunSchema),
  leadTurnSeq: z.record(z.string(), z.number().int().nonnegative()),
  failedLeadWakes: z
    .object({
      appSessionId: z.string().min(1),
      runKey: z.string().min(1),
      wakeIds: z.array(z.string()),
    })
    .optional(),
});

function isActiveWorkerState(state: ProjectWorker['state']): boolean {
  return state === 'working' || state === 'queued' || state === 'waiting on you';
}

function workerKey(projectId: string, workerId: string): string {
  return `${projectId}\0${workerId}`;
}

function runMapKey(projectId: string, runKey: string): string {
  return `${projectId}\0${runKey}`;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function leadLabel(
  wakes: readonly LeadWake[] | undefined,
  autoFix: boolean,
): {
  taskTitle: string;
  workKind: string;
} {
  if (autoFix) return { taskTitle: 'Lead · auto-fix', workKind: 'auto-fix' };
  if (!wakes?.length) return { taskTitle: 'Lead · wake', workKind: 'wake' };
  const kinds = [...new Set(wakes.map((wake) => wake.kind))];
  const summary = kinds.join('+');
  return { taskTitle: `Lead · wake (${summary})`, workKind: summary };
}

function nonEmptyModel(model: string | null | undefined): string | null {
  const clean = sanitizeBenchmarkText(model, 120);
  return clean && clean.length > 0 ? clean : null;
}

/**
 * Tracks Project worker dispatches and lead turns in memory and persists a
 * single local-only benchmark artifact per Project inside DROIDEX Library.
 * All Library writes happen asynchronously off the dispatch/settlement path
 * and failures are isolated so dispatch never blocks or fails.
 */
export class ModelBenchmarkTracker {
  private readonly ledgers = new Map<string, ModelBenchmarkLedger>();
  private readonly loadedProjects = new Set<string>();
  private readonly inflight = new Map<string, InflightRun>();
  private readonly pendingWorkerLaunches = new Map<string, PendingWorkerLaunch>();
  private readonly pendingLeadDeliveries = new Map<string, PendingLeadDelivery>();
  private readonly failedLeadWakes = new Map<string, FailedLeadWakeBatch>();
  private readonly leadTurnSeq = new Map<string, number>();
  private readonly pendingPrompts = new Map<string, Set<string>>();
  private readonly turnErrors = new Map<
    string,
    Pick<TranscriptEvent, 'text' | 'errorKind' | 'resetsAt'>
  >();
  private readonly seenWorkerStates = new Map<string, ProjectWorker['state']>();
  private readonly dirtyArtifacts = new Set<string>();
  private readonly dirtyInflight = new Set<string>();
  private readonly lastRenderedMarkdown = new Map<string, string>();
  private readonly flushChains = new Map<string, Promise<void>>();
  private readonly lastErrors = new Map<string, string>();
  private readonly unsubscribe: () => void;
  private closed = false;

  constructor(
    private readonly projects: ProjectService,
    private readonly getSessions: () => ProjectSessions,
    private readonly library?: BenchmarkLibrary,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.seedInitialStates();
    this.unsubscribe = projects.onChange((projectId) => {
      if (this.closed) return;
      this.syncProject(projectId);
    });
  }

  /** Restores in-flight runs across sidecar restarts and reconciles current state. */
  start(): void {
    if (this.closed) return;
    for (const { id } of this.projects.list()) {
      this.ensureProjectLoaded(id, true);
      this.syncProject(id);
    }
  }

  /**
   * Banks active segments as waiting and best-effort checkpoints in-flight
   * state so a sidecar restart preserves accurate timing and rework counts.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    const at = this.now();
    const affectedProjects = new Set<string>([...this.dirtyArtifacts, ...this.dirtyInflight]);
    for (const run of this.inflight.values()) {
      this.transitionSegment(run, 'waiting', at);
      this.dirtyInflight.add(run.projectId);
      affectedProjects.add(run.projectId);
    }
    for (const projectId of affectedProjects) {
      this.persistProject(projectId);
    }
  }

  /** Waits for all queued background Library flushes to finish (never rejects). */
  async flush(): Promise<void> {
    while (this.flushChains.size > 0) {
      await Promise.all([...this.flushChains.values()]);
    }
  }

  noteWorkerLaunch(
    projectId: string,
    input: {
      taskId: string;
      workerId: string;
      harness: ProviderKind;
      model: string;
      effort?: ReasoningEffort;
      restart: boolean;
      moved?: true | 'automatic';
      benchmark?: WorkerLaunchBenchmarkMeta;
    },
  ): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const key = workerKey(projectId, input.workerId);
    this.pendingWorkerLaunches.set(key, {
      ...input.benchmark,
      taskId: input.taskId,
      workerId: input.workerId,
      harness: input.harness,
      model: input.model,
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
      restart: input.restart,
      ...(input.moved ? { moved: true } : {}),
      at: this.now(),
      preActiveMs: 0,
      preWaitMs: 0,
      preMistakes: [],
    });
  }

  noteWorkerLaunchAborted(projectId: string, workerId: string): void {
    this.pendingWorkerLaunches.delete(workerKey(projectId, workerId));
  }

  noteWorkerFailure(
    projectId: string,
    taskId: string,
    workerId: string,
    assignmentId: string | undefined,
    summary: string,
    willAutoRetry = false,
  ): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const at = this.now();
    const run = this.findWorkerInflight(projectId, workerId, assignmentId);
    const clean = sanitizeBenchmarkText(summary);
    if (run) {
      if (clean) run.mistakes = mergeMistakes(run.mistakes, [clean]);
      this.transitionSegment(run, 'waiting', at);
      run.pendingOutcome = 'failed';
      run.awaitingAutoRetry = willAutoRetry ? true : undefined;
      if (!willAutoRetry) {
        const record = this.projects.find(projectId);
        const task = record?.tasks.find((entry) => entry.id === taskId);
        const worker = task?.workers.find((entry) => entry.id === workerId);
        if (record && task && worker && !isActiveWorkerState(worker.state)) {
          this.settleWorkerRun(record, task, worker, run, 'failed', at);
          return;
        }
      }
      this.markInflightDirty(projectId);
    } else if (!willAutoRetry) {
      const pending = this.pendingWorkerLaunches.get(workerKey(projectId, workerId));
      if (pending && clean) pending.preMistakes = mergeMistakes(pending.preMistakes, [clean]);
    }
  }

  noteWorkerWaitingOnLimit(
    projectId: string,
    _taskId: string,
    workerId: string,
    assignmentId: string | undefined,
    summary: string,
  ): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const run = this.findWorkerInflight(projectId, workerId, assignmentId);
    if (!run) return;
    const clean = sanitizeBenchmarkText(summary);
    if (clean) run.mistakes = mergeMistakes(run.mistakes, [clean]);
    this.transitionSegment(run, 'waiting', this.now());
    this.markInflightDirty(projectId);
  }

  noteWorkerInterrupted(appSessionId: string): void {
    if (this.closed) return;
    const found = this.findWorkerBySession(appSessionId);
    if (!found) return;
    this.ensureProjectLoaded(found.projectId);
    const run = this.findWorkerInflight(
      found.projectId,
      found.worker.id,
      found.worker.assignmentId,
    );
    if (!run) return;
    run.pendingOutcome = 'interrupted';
    run.awaitingAutoRetry = undefined;
    this.transitionSegment(run, 'waiting', this.now());
    this.markInflightDirty(found.projectId);
  }

  noteWorkerCancelled(projectId: string, taskId: string, worker: ProjectWorker): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const run = this.findWorkerInflight(projectId, worker.id, worker.assignmentId);
    if (run) {
      run.pendingOutcome = 'interrupted';
      run.awaitingAutoRetry = undefined;
      this.transitionSegment(run, 'waiting', this.now());
      this.markInflightDirty(projectId);
      return;
    }
    const pending = this.pendingWorkerLaunches.get(workerKey(projectId, worker.id));
    const record = this.projects.find(projectId);
    const task = record?.tasks.find((entry) => entry.id === taskId);
    if (record && task && (pending || worker.queuedAt !== undefined)) {
      const at = this.now();
      const startedAt = worker.queuedAt ?? pending?.at ?? null;
      const synthetic = this.createWorkerInflight(record, task, worker, pending, startedAt, at);
      synthetic.pendingOutcome = 'interrupted';
      this.inflight.set(runMapKey(projectId, synthetic.runKey), synthetic);
      this.pendingWorkerLaunches.delete(workerKey(projectId, worker.id));
      this.markInflightDirty(projectId);
    }
  }

  noteLeadDeliver(
    projectId: string,
    wakes: readonly LeadWake[] | undefined,
    autoFix: boolean,
  ): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const deliverAt = this.now();
    const queuedAt = wakes?.length
      ? wakes.reduce((earliest, wake) => Math.min(earliest, wake.at), Number.POSITIVE_INFINITY)
      : undefined;
    const wakeIds = wakes?.length ? [...wakes.map((wake) => wake.id)].sort() : undefined;
    const { taskTitle, workKind } = leadLabel(wakes, autoFix);
    this.pendingLeadDeliveries.set(projectId, {
      wakes,
      autoFix,
      ...(queuedAt !== undefined && Number.isFinite(queuedAt) ? { queuedAt } : {}),
      deliverAt,
      taskTitle,
      workKind,
      ...(wakeIds ? { wakeIds } : {}),
    });
  }

  noteLeadDeliverResult(projectId: string, receipt: AutomationDeliveryReceipt): void {
    if (this.closed) return;
    if (receipt.status !== 'accepted' && receipt.status !== 'unknown') {
      this.pendingLeadDeliveries.delete(projectId);
    }
  }

  noteLeadReplaced(projectId: string, previousAppSessionId: string): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const run = this.findLeadInflight(projectId, previousAppSessionId);
    if (!run) return;
    this.settleLeadRun(run, 'interrupted', this.now());
  }

  noteProjectArchived(projectId: string): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const at = this.now();
    for (const run of [...this.inflight.values()]) {
      if (run.projectId !== projectId) continue;
      if (run.role === 'lead') {
        this.settleLeadRun(run, 'interrupted', at);
      } else {
        const record = this.projects.find(projectId);
        const task = record?.tasks.find((entry) => entry.id === run.taskId);
        const worker = task?.workers.find((entry) => entry.id === run.workerId);
        if (record && task && worker) {
          this.settleWorkerRun(record, task, worker, run, 'interrupted', at);
        } else {
          this.settleDetachedRun(run, 'interrupted', at);
        }
      }
    }
  }

  observe(event: ServerEvent): void {
    if (this.closed) return;
    switch (event.type) {
      case 'error': {
        const { appSessionId, message } = event;
        if (appSessionId && this.turnErrors.get(appSessionId)?.text !== message) {
          this.turnErrors.set(appSessionId, { text: message });
        }
        return;
      }
      case 'event.appended': {
        const row = event.event;
        if (row.role !== 'primary' || row.sourceSessionId !== row.appSessionId) return;
        if (row.kind === 'error') this.turnErrors.set(row.appSessionId, row);
        return;
      }
      case 'approval.requested': {
        this.addPendingPrompt(event.request.appSessionId, event.request.requestId, true);
        return;
      }
      case 'question.requested': {
        this.addPendingPrompt(event.question.appSessionId, event.question.requestId, false);
        return;
      }
      case 'question.answered':
      case 'interaction.cancelled': {
        this.removePendingPrompt(event.appSessionId, event.requestId);
        return;
      }
      case 'session.closed': {
        this.pendingPrompts.delete(event.appSessionId);
        const turnError = this.turnErrors.get(event.appSessionId);
        this.turnErrors.delete(event.appSessionId);
        this.handleSessionClosed(event.appSessionId, turnError);
        return;
      }
      case 'session.updated': {
        this.handleSessionUpdated(event.session);
        return;
      }
      default:
        return;
    }
  }

  /**
   * Records a pre-built settled entry idempotently (replays of an identical
   * `runKey` + `lastSettlementKey` are strict no-ops).
   */
  recordEntry(projectId: string, entry: ModelBenchmarkEntry): void {
    if (this.closed) return;
    this.ensureProjectLoaded(projectId);
    const ledger = this.ensureLedger(projectId);
    const result = upsertBenchmarkEntry(ledger, entry, this.now());
    if (!result.changed) return;
    this.ledgers.set(projectId, result.ledger);
    this.markArtifactDirty(projectId);
  }

  entries(projectId: string): readonly ModelBenchmarkEntry[] {
    this.ensureProjectLoaded(projectId);
    return this.ensureLedger(projectId).entries;
  }

  private seedInitialStates(): void {
    for (const { id } of this.projects.list()) {
      const record = this.projects.find(id);
      if (!record) continue;
      for (const task of record.tasks) {
        for (const worker of task.workers) {
          this.seenWorkerStates.set(workerKey(id, worker.id), worker.state);
        }
      }
    }
  }

  private ensureProjectLoaded(projectId: string, markRestarted = false): void {
    if (this.loadedProjects.has(projectId)) return;
    this.loadedProjects.add(projectId);
    if (!this.library || this.library.closed) return;
    try {
      const savedLedger = parseModelBenchmarkLedger(
        this.library.metaValue(modelBenchmarkLedgerMetaKey(projectId)),
      );
      if (savedLedger) {
        this.ledgers.set(projectId, savedLedger);
      }
      const rawInflight = this.library.metaValue(modelBenchmarkInflightMetaKey(projectId));
      if (!rawInflight) return;
      const parsed = inflightStoreSchema.safeParse(JSON.parse(rawInflight));
      if (!parsed.success) return;
      for (const [sessionId, seq] of Object.entries(parsed.data.leadTurnSeq)) {
        const current = this.leadTurnSeq.get(sessionId) ?? 0;
        if (seq > current) this.leadTurnSeq.set(sessionId, seq);
      }
      if (parsed.data.failedLeadWakes) {
        this.failedLeadWakes.set(projectId, parsed.data.failedLeadWakes);
      }
      for (const savedRun of parsed.data.runs) {
        const key = runMapKey(projectId, savedRun.runKey);
        if (this.inflight.has(key)) continue;
        const run: InflightRun = { ...savedRun };
        // If a previous process crashed without calling close(), bank active time
        // up to lastSeenAt so crash downtime accrues to waitMs rather than activeMs.
        if (markRestarted && run.segmentKind === 'active' && run.segmentSince !== null) {
          const cutoff = Math.max(run.segmentSince, run.lastSeenAt ?? run.segmentSince);
          this.transitionSegment(run, 'waiting', cutoff);
        }
        this.inflight.set(key, run);
      }
    } catch {
      // Never block or throw if Library metadata is unreadable.
    }
  }

  private ensureLedger(projectId: string): ModelBenchmarkLedger {
    const existing = this.ledgers.get(projectId);
    const title = this.projects.find(projectId)?.name ?? existing?.projectTitle ?? '';
    if (existing) {
      if (title && existing.projectTitle !== title) {
        const updated = { ...existing, projectTitle: title };
        this.ledgers.set(projectId, updated);
        return updated;
      }
      return existing;
    }
    const created: ModelBenchmarkLedger = {
      version: 1,
      projectId,
      projectTitle: title,
      updatedAt: this.now(),
      entries: [],
    };
    this.ledgers.set(projectId, created);
    return created;
  }

  private addPendingPrompt(appSessionId: string, requestId: string, isGate: boolean): void {
    const prompts = this.pendingPrompts.get(appSessionId) ?? new Set<string>();
    prompts.add(requestId);
    this.pendingPrompts.set(appSessionId, prompts);
    const at = this.now();
    const workerRun = this.findWorkerInflightBySession(appSessionId);
    if (workerRun) {
      if (isGate) {
        workerRun.difficultyContext = {
          ...(workerRun.difficultyContext ?? {}),
          hadGate: true,
        };
      }
      this.transitionSegment(workerRun, 'waiting', at);
      this.markInflightDirty(workerRun.projectId);
      return;
    }
    const leadRun = this.findLeadInflightBySession(appSessionId);
    if (leadRun) {
      this.transitionSegment(leadRun, 'waiting', at);
      this.markInflightDirty(leadRun.projectId);
      return;
    }
    const found = this.findWorkerBySession(appSessionId);
    if (found) {
      const pending = this.pendingWorkerLaunches.get(workerKey(found.projectId, found.worker.id));
      if (pending) {
        if (isGate) pending.hadGate = true;
        if (pending.streamingSince !== undefined) {
          pending.preActiveMs += Math.max(0, at - pending.streamingSince);
          pending.streamingSince = undefined;
          pending.endedStreamingAt = at;
        }
      }
    }
  }

  private removePendingPrompt(appSessionId: string, requestId: string): void {
    const prompts = this.pendingPrompts.get(appSessionId);
    prompts?.delete(requestId);
    if (prompts?.size === 0) this.pendingPrompts.delete(appSessionId);
    if (this.hasPendingPrompt(appSessionId)) return;
    const session = this.getSessions().get(appSessionId);
    if (!session?.streaming) return;
    const at = this.now();
    const workerRun = this.findWorkerInflightBySession(appSessionId);
    if (workerRun) {
      const found = this.findWorkerBySession(appSessionId);
      if (found && found.worker.state === 'working' && !found.worker.pendingQuestion) {
        this.transitionSegment(workerRun, 'active', at);
        this.markInflightDirty(workerRun.projectId);
      }
      return;
    }
    const leadRun = this.findLeadInflightBySession(appSessionId);
    if (leadRun) {
      this.transitionSegment(leadRun, 'active', at);
      this.markInflightDirty(leadRun.projectId);
    }
  }

  private hasPendingPrompt(appSessionId: string | null | undefined): boolean {
    if (!appSessionId) return false;
    return (this.pendingPrompts.get(appSessionId)?.size ?? 0) > 0;
  }

  private handleSessionUpdated(session: SessionSummary): void {
    const { appSessionId, streaming, phase } = session;
    const at = this.now();
    const workerMatch = this.findWorkerBySession(appSessionId);
    if (workerMatch) {
      this.handleWorkerSessionUpdated(workerMatch, session, at);
      return;
    }
    const leadProjectId = this.ledBy(appSessionId);
    if (leadProjectId) {
      this.handleLeadSessionUpdated(leadProjectId, session, at);
      return;
    }
    if (!streaming && phase === 'failed') {
      this.turnErrors.delete(appSessionId);
    }
  }

  private handleWorkerSessionUpdated(
    found: { projectId: string; task: ProjectTask; worker: ProjectWorker },
    session: SessionSummary,
    at: number,
  ): void {
    const { projectId, worker } = found;
    this.ensureProjectLoaded(projectId);
    const pending = this.pendingWorkerLaunches.get(workerKey(projectId, worker.id));
    if (worker.pendingStart && pending) {
      pending.appSessionId = session.appSessionId;
      if (session.modelId) pending.model = session.modelId;
      if (session.reasoningEffort) pending.effort = session.reasoningEffort;
      if (session.streaming) {
        if (!this.hasPendingPrompt(session.appSessionId) && pending.streamingSince === undefined) {
          if (pending.endedStreamingAt !== undefined) {
            pending.preWaitMs += Math.max(0, at - pending.endedStreamingAt);
          } else {
            pending.preWaitMs += Math.max(0, at - pending.at);
          }
          pending.streamingSince = at;
        }
      } else if (pending.streamingSince !== undefined) {
        pending.preActiveMs += Math.max(0, at - pending.streamingSince);
        pending.streamingSince = undefined;
        pending.endedStreamingAt = at;
      }
      return;
    }

    const run = this.findWorkerInflight(projectId, worker.id, worker.assignmentId);
    if (!run) return;
    run.appSessionId = session.appSessionId;
    run.agent = session.provider;
    if (session.modelId) run.model = nonEmptyModel(session.modelId);
    run.effort = session.reasoningEffort ?? null;

    if (session.streaming) {
      const blocked =
        worker.state !== 'working' ||
        worker.pendingQuestion !== undefined ||
        this.hasPendingPrompt(session.appSessionId);
      this.transitionSegment(run, blocked ? 'waiting' : 'active', at);
      this.markInflightDirty(projectId);
      return;
    }

    if (session.phase === 'failed') {
      const error = this.turnErrors.get(session.appSessionId);
      if (error) {
        this.turnErrors.delete(session.appSessionId);
        const classified = classifyHarnessFailure({
          harness: session.provider,
          message: error.text,
          errorKind: error.errorKind,
          resetsAt: error.resetsAt,
        });
        const mistake = classified?.summary ?? error.text;
        run.mistakes = mergeMistakes(run.mistakes, [mistake]);
      }
    }
    this.transitionSegment(run, 'waiting', at);
    this.markInflightDirty(projectId);
  }

  private handleLeadSessionUpdated(projectId: string, session: SessionSummary, at: number): void {
    this.ensureProjectLoaded(projectId);
    const { appSessionId, streaming, phase } = session;
    let run = this.findLeadInflight(projectId, appSessionId);

    if (streaming) {
      if (!run) {
        run = this.openLeadInflight(projectId, session, at);
      } else {
        run.agent = session.provider;
        if (session.modelId) run.model = nonEmptyModel(session.modelId);
        run.effort = session.reasoningEffort ?? null;
        const waiting = this.hasPendingPrompt(appSessionId);
        this.transitionSegment(run, waiting ? 'waiting' : 'active', at);
      }
      this.markInflightDirty(projectId);
      return;
    }

    const turnError = phase === 'failed' ? this.turnErrors.get(appSessionId) : undefined;
    if (turnError) this.turnErrors.delete(appSessionId);
    if (!run) return;
    if (this.hasPendingPrompt(appSessionId)) {
      this.transitionSegment(run, 'waiting', at);
      this.markInflightDirty(projectId);
      return;
    }

    run.agent = session.provider;
    if (session.modelId) run.model = nonEmptyModel(session.modelId);
    run.effort = session.reasoningEffort ?? null;

    let outcome: ModelBenchmarkOutcome = 'success';
    if (phase === 'failed' || turnError) {
      outcome = 'failed';
      if (turnError) {
        const classified = classifyHarnessFailure({
          harness: session.provider,
          message: turnError.text,
          errorKind: turnError.errorKind,
          resetsAt: turnError.resetsAt,
        });
        run.mistakes = mergeMistakes(run.mistakes, [classified?.summary ?? turnError.text]);
      }
    } else if (
      phase === 'paused' ||
      Boolean(session.interruptReason) ||
      run.pendingOutcome === 'interrupted'
    ) {
      outcome = 'interrupted';
    }
    this.settleLeadRun(run, outcome, at);
  }

  private openLeadInflight(projectId: string, session: SessionSummary, at: number): InflightRun {
    const pending = this.pendingLeadDeliveries.get(projectId);
    this.pendingLeadDeliveries.delete(projectId);
    const record = this.projects.find(projectId);
    const appSessionId = session.appSessionId;
    const wakeIds = pending?.wakeIds;

    // Detect retry of a previously failed wake batch by the same lead session.
    const priorFailure = this.failedLeadWakes.get(projectId);
    if (
      priorFailure &&
      priorFailure.appSessionId === appSessionId &&
      wakeIds?.length &&
      wakeIds.some((id) => priorFailure.wakeIds.includes(id))
    ) {
      const ledger = this.ensureLedger(projectId);
      const existing = ledger.entries.find((entry) => entry.runKey === priorFailure.runKey);
      if (existing) {
        const queueWait =
          pending?.queuedAt !== undefined
            ? Math.max(0, at - Math.max(existing.endedAt ?? pending.queuedAt, pending.queuedAt))
            : 0;
        const reopened: InflightRun = {
          projectId,
          runKey: existing.runKey,
          role: 'lead',
          taskId: null,
          workerId: null,
          assignmentId: null,
          appSessionId,
          taskTitle: existing.taskTitle ?? pending?.taskTitle ?? 'Lead · wake',
          workKind: existing.workKind ?? pending?.workKind ?? 'wake',
          difficultyContext: null,
          agent: session.provider,
          model: nonEmptyModel(session.modelId ?? record?.lead.modelId) ?? existing.model,
          effort: session.reasoningEffort ?? existing.effort,
          startedAt: existing.startedAt ?? at,
          waitMs: (existing.waitMs ?? 0) + queueWait,
          activeMs: existing.activeMs ?? 0,
          segmentKind: this.hasPendingPrompt(appSessionId) ? 'waiting' : 'active',
          segmentSince: at,
          lastSeenAt: at,
          reworkCount: existing.reworkCount + 1,
          mistakes: [...existing.mistakes],
          wakeIds,
        };
        this.inflight.set(runMapKey(projectId, reopened.runKey), reopened);
        return reopened;
      }
    }

    const runKey = wakeIds?.length
      ? `lead:${appSessionId}:wake:${shortHash(wakeIds.join(','))}`
      : `lead:${appSessionId}:turn-${String(this.nextLeadSeq(appSessionId))}`;
    const startedAt =
      pending?.queuedAt !== undefined
        ? Math.min(pending.queuedAt, at)
        : pending
          ? Math.min(pending.deliverAt, at)
          : at;
    const waitMs = Math.max(0, at - startedAt);
    const run: InflightRun = {
      projectId,
      runKey,
      role: 'lead',
      taskId: null,
      workerId: null,
      assignmentId: null,
      appSessionId,
      taskTitle: pending?.taskTitle ?? 'Lead · direct',
      workKind: pending?.workKind ?? 'direct',
      difficultyContext: null,
      agent: session.provider,
      model: nonEmptyModel(session.modelId ?? record?.lead.modelId),
      effort: session.reasoningEffort ?? null,
      startedAt,
      waitMs,
      activeMs: 0,
      segmentKind: this.hasPendingPrompt(appSessionId) ? 'waiting' : 'active',
      segmentSince: at,
      lastSeenAt: at,
      reworkCount: 0,
      mistakes: [],
      ...(wakeIds ? { wakeIds } : {}),
    };
    this.inflight.set(runMapKey(projectId, run.runKey), run);
    return run;
  }

  private handleSessionClosed(
    appSessionId: string,
    turnError: Pick<TranscriptEvent, 'text' | 'errorKind' | 'resetsAt'> | undefined,
  ): void {
    const at = this.now();
    const leadRun = this.findLeadInflightBySession(appSessionId);
    if (leadRun) {
      if (turnError) {
        leadRun.mistakes = mergeMistakes(leadRun.mistakes, [turnError.text]);
        this.settleLeadRun(leadRun, 'failed', at);
      } else {
        this.settleLeadRun(leadRun, 'interrupted', at);
      }
      return;
    }
    const workerRun = this.findWorkerInflightBySession(appSessionId);
    if (workerRun) {
      this.transitionSegment(workerRun, 'waiting', at);
      this.markInflightDirty(workerRun.projectId);
    }
  }

  private syncProject(projectId: string): void {
    this.ensureProjectLoaded(projectId);
    const record = this.projects.find(projectId);
    const at = this.now();

    if (!record || record.archivedAt !== undefined) {
      this.noteProjectArchived(projectId);
      return;
    }

    for (const task of record.tasks) {
      for (const worker of task.workers) {
        this.syncWorker(record, task, worker, at);
      }
    }
  }

  private syncWorker(
    record: Readonly<ProjectRecord>,
    task: ProjectTask,
    worker: ProjectWorker,
    at: number,
  ): void {
    const projectId = record.id;
    const key = workerKey(projectId, worker.id);
    const previousState = this.seenWorkerStates.get(key);
    this.seenWorkerStates.set(key, worker.state);

    // Do not open or settle a worker while its start confirmation is still pending.
    if (worker.pendingStart !== undefined) return;

    const existingRun = this.findWorkerInflight(projectId, worker.id);

    if (isActiveWorkerState(worker.state)) {
      const pending = this.pendingWorkerLaunches.get(key);
      if (pending) this.pendingWorkerLaunches.delete(key);

      if (!existingRun) {
        const opened = this.openOrReopenWorkerInflight(record, task, worker, pending, at);
        this.inflight.set(runMapKey(projectId, opened.runKey), opened);
        this.applyWorkerFollowUpSignals(record, worker, opened);
        this.markInflightDirty(projectId);
        return;
      }

      // Existing in-flight run: check promotion, crash auto-retry, or state change.
      const assignmentChanged =
        worker.assignmentId !== undefined &&
        existingRun.assignmentId !== null &&
        worker.assignmentId !== existingRun.assignmentId;

      if (existingRun.awaitingAutoRetry && assignmentChanged) {
        existingRun.awaitingAutoRetry = undefined;
        existingRun.pendingOutcome = undefined;
        this.refreshWorkerRunMetadata(record, task, worker, pending, existingRun);
        const targetSegment = this.workerSegmentForState(worker);
        this.transitionSegment(existingRun, targetSegment, at);
      } else if (assignmentChanged) {
        const wasQueuedPromotion =
          (previousState === 'queued' || existingRun.appSessionId === null) &&
          worker.state === 'working';
        if (!wasQueuedPromotion) {
          existingRun.reworkCount += 1;
          if (existingRun.qualityReworkCount !== undefined) existingRun.qualityReworkCount += 1;
        }
        this.refreshWorkerRunMetadata(record, task, worker, pending, existingRun);
        const targetSegment = this.workerSegmentForState(worker);
        this.transitionSegment(existingRun, targetSegment, at);
      } else {
        this.refreshWorkerRunMetadata(record, task, worker, pending, existingRun);
        if (worker.state === 'waiting on you') {
          existingRun.difficultyContext = {
            ...(existingRun.difficultyContext ?? {}),
            hadGate: true,
          };
          this.transitionSegment(existingRun, 'waiting', at);
        } else if (
          worker.state === 'queued' ||
          worker.pendingQuestion !== undefined ||
          this.hasPendingPrompt(worker.appSessionId)
        ) {
          this.transitionSegment(existingRun, 'waiting', at);
        } else if (
          worker.state === 'working' &&
          worker.appSessionId &&
          this.getSessions().get(worker.appSessionId)?.streaming === true
        ) {
          this.transitionSegment(existingRun, 'active', at);
        }
      }
      this.applyWorkerFollowUpSignals(record, worker, existingRun);
      this.markInflightDirty(projectId);
      return;
    }

    // Worker is in a settled state: done | stopped | paused.
    this.pendingWorkerLaunches.delete(key);

    if (existingRun) {
      if (worker.state === 'paused' && existingRun.awaitingAutoRetry) {
        this.transitionSegment(existingRun, 'waiting', at);
        this.markInflightDirty(projectId);
        return;
      }
      const outcome = this.resolveWorkerOutcome(worker, existingRun);
      if (outcome === 'failed' && worker.pauseReason) {
        existingRun.mistakes = mergeMistakes(existingRun.mistakes, [worker.pauseReason]);
      }
      this.settleWorkerRun(record, task, worker, existingRun, outcome, at);
      return;
    }

    // Worker transitioned directly from an active state without an in-flight entry
    // (for example, a pre-D1 legacy worker finishing after upgrade).
    if (previousState !== undefined && isActiveWorkerState(previousState)) {
      const legacy = this.createWorkerInflight(record, task, worker, undefined, null, at);
      const outcome = this.resolveWorkerOutcome(worker, legacy);
      if (outcome === 'failed' && worker.pauseReason) {
        legacy.mistakes = mergeMistakes(legacy.mistakes, [worker.pauseReason]);
      }
      this.settleWorkerRun(record, task, worker, legacy, outcome, at);
    }
  }

  private openOrReopenWorkerInflight(
    record: Readonly<ProjectRecord>,
    task: ProjectTask,
    worker: ProjectWorker,
    pending: PendingWorkerLaunch | undefined,
    at: number,
  ): InflightRun {
    const ledger = this.ensureLedger(record.id);
    const priorForWorker = ledger.entries.findLast(
      (entry) =>
        entry.role === 'worker' && entry.taskId === task.id && entry.workerId === worker.id,
    );
    const session = worker.appSessionId ? this.getSessions().get(worker.appSessionId) : undefined;
    const nextAgent: ProviderKind = session?.provider ?? worker.harness;
    const nextModel = nonEmptyModel(session?.modelId ?? worker.modelId ?? pending?.model);

    if (priorForWorker) {
      const movedHarnessOrModel =
        pending?.moved === true ||
        (priorForWorker.agent !== null && priorForWorker.agent !== nextAgent) ||
        (priorForWorker.model !== null && nextModel !== null && priorForWorker.model !== nextModel);

      if (movedHarnessOrModel) {
        const moveCount = ledger.entries.filter(
          (entry) =>
            entry.role === 'worker' && entry.taskId === task.id && entry.workerId === worker.id,
        ).length;
        const startedAt =
          worker.state === 'queued' ? (worker.queuedAt ?? pending?.at ?? at) : (pending?.at ?? at);
        return this.createWorkerInflight(
          record,
          task,
          worker,
          pending,
          startedAt,
          at,
          `worker:${task.id}:${worker.id}:move-${String(moveCount)}`,
          0,
        );
      }

      // Same worker restarting in place on the same agent & model -> rework!
      const difficultyContext = this.buildWorkerDifficultyContext(record, task, worker, pending);
      const initialSegment =
        pending?.streamingSince !== undefined
          ? 'active'
          : pending?.endedStreamingAt !== undefined
            ? 'waiting'
            : this.workerSegmentForState(worker);
      const startedHere = pending?.at ?? at;
      const preActive = pending?.preActiveMs ?? 0;
      const preWait = pending?.preWaitMs ?? 0;
      const reopened: InflightRun = {
        projectId: record.id,
        runKey: priorForWorker.runKey,
        role: 'worker',
        taskId: task.id,
        workerId: worker.id,
        assignmentId: worker.assignmentId ?? null,
        appSessionId: worker.appSessionId ?? null,
        taskTitle:
          sanitizeBenchmarkTitle(pending?.taskTitle ?? task.title ?? worker.title) ??
          priorForWorker.taskTitle,
        workKind:
          pending?.workKind ?? record.dispatch?.routes[worker.id]?.kind ?? priorForWorker.workKind,
        difficultyContext,
        agent: nextAgent,
        model: nextModel ?? priorForWorker.model,
        effort: session
          ? (session.reasoningEffort ?? null)
          : (pending?.effort ?? worker.queuedLaunch?.effort ?? priorForWorker.effort),
        startedAt: priorForWorker.startedAt,
        waitMs: priorForWorker.waitMs !== null ? priorForWorker.waitMs + preWait : null,
        activeMs: priorForWorker.activeMs !== null ? priorForWorker.activeMs + preActive : null,
        segmentKind: priorForWorker.startedAt !== null ? initialSegment : null,
        segmentSince:
          priorForWorker.startedAt !== null
            ? (pending?.streamingSince ?? pending?.endedStreamingAt ?? startedHere)
            : null,
        lastSeenAt: at,
        reworkCount: priorForWorker.reworkCount + 1,
        ...((priorForWorker.qualityReworkCount !== undefined ||
          priorForWorker.reworkCount === 0) && {
          qualityReworkCount: (priorForWorker.qualityReworkCount ?? 0) + 1,
        }),
        mistakes: mergeMistakes(priorForWorker.mistakes, pending?.preMistakes ?? []),
      };
      return reopened;
    }

    const startedAt =
      pending !== undefined
        ? worker.state === 'queued'
          ? (worker.queuedAt ?? pending.at)
          : pending.at
        : worker.state === 'queued' && worker.queuedAt !== undefined
          ? worker.queuedAt
          : null;
    const redoCount = pending?.redoCount ?? record.dispatch?.routes[worker.id]?.redo?.count ?? 0;
    return this.createWorkerInflight(
      record,
      task,
      worker,
      pending,
      startedAt,
      at,
      `worker:${task.id}:${worker.id}`,
      redoCount,
    );
  }

  private createWorkerInflight(
    record: Readonly<ProjectRecord>,
    task: ProjectTask,
    worker: ProjectWorker,
    pending: PendingWorkerLaunch | undefined,
    startedAt: number | null,
    at: number,
    runKey = `worker:${task.id}:${worker.id}`,
    reworkCount = 0,
  ): InflightRun {
    const session = worker.appSessionId ? this.getSessions().get(worker.appSessionId) : undefined;
    const route = record.dispatch?.routes[worker.id];
    const difficultyContext = this.buildWorkerDifficultyContext(record, task, worker, pending);
    const initialSegment =
      startedAt === null
        ? null
        : pending?.streamingSince !== undefined
          ? 'active'
          : pending?.endedStreamingAt !== undefined
            ? 'waiting'
            : this.workerSegmentForState(worker);
    const segmentSince =
      startedAt === null
        ? null
        : (pending?.streamingSince ?? pending?.endedStreamingAt ?? startedAt);

    return {
      projectId: record.id,
      runKey,
      role: 'worker',
      taskId: task.id,
      workerId: worker.id,
      assignmentId: worker.assignmentId ?? null,
      appSessionId: worker.appSessionId ?? null,
      taskTitle: sanitizeBenchmarkTitle(pending?.taskTitle ?? task.title ?? worker.title),
      workKind: pending?.workKind ?? route?.kind ?? null,
      difficultyContext,
      agent: session?.provider ?? worker.harness,
      model: nonEmptyModel(
        session?.modelId ?? worker.modelId ?? worker.queuedLaunch?.model ?? pending?.model,
      ),
      effort: session
        ? (session.reasoningEffort ?? null)
        : (pending?.effort ?? worker.queuedLaunch?.effort ?? null),
      startedAt,
      waitMs: startedAt !== null ? (pending?.preWaitMs ?? 0) : null,
      activeMs: startedAt !== null ? (pending?.preActiveMs ?? 0) : null,
      segmentKind: initialSegment,
      segmentSince,
      lastSeenAt: at,
      reworkCount,
      qualityReworkCount: reworkCount,
      mistakes: mergeMistakes([], pending?.preMistakes ?? []),
    };
  }

  private buildWorkerDifficultyContext(
    record: Readonly<ProjectRecord>,
    task: ProjectTask,
    worker: ProjectWorker,
    pending?: PendingWorkerLaunch,
    previous?: WorkerDifficultyContext | null,
  ): WorkerDifficultyContext | null {
    const route = record.dispatch?.routes[worker.id];
    const explicit = pending?.explicitDifficulty ?? previous?.explicit;
    const mayTouch = pending?.mayTouch ?? previous?.mayTouch;
    const changedFiles = worker.changedFiles ?? previous?.changedFiles;
    const dependsOn = pending?.dependsOn ?? task.dependsOn ?? previous?.dependsOn;
    const assumptions = pending?.assumptions ?? task.assumptionsSnapshot ?? previous?.assumptions;
    const kind = pending?.workKind ?? route?.kind ?? previous?.kind;
    const basis = pending?.basis ?? route?.basis ?? previous?.basis;
    const isRedo =
      (pending?.redoCount ?? route?.redo?.count ?? 0) > 0 || previous?.isRedo === true
        ? true
        : undefined;
    const hadGate =
      worker.state === 'waiting on you' || pending?.hadGate === true || previous?.hadGate === true
        ? true
        : undefined;
    const hasActiveRestrictions =
      (record.restrictions ?? []).some(
        (rule) => rule.status === 'active' || rule.status === 'pending-clarification',
      ) || previous?.hasActiveRestrictions === true
        ? true
        : undefined;
    const hasBoundConditions =
      (record.conditions ?? []).some((cond) => cond.boundTaskId === task.id) ||
      previous?.hasBoundConditions === true
        ? true
        : undefined;

    if (
      !explicit &&
      (!mayTouch || mayTouch.length === 0) &&
      changedFiles === undefined &&
      (!dependsOn || dependsOn.length === 0) &&
      assumptions === undefined &&
      kind === undefined &&
      basis === undefined &&
      !isRedo &&
      !hadGate &&
      !hasActiveRestrictions &&
      !hasBoundConditions
    ) {
      return null;
    }

    return {
      ...(explicit ? { explicit } : {}),
      ...(mayTouch?.length ? { mayTouch: [...mayTouch] } : {}),
      ...(changedFiles !== undefined ? { changedFiles } : {}),
      ...(dependsOn?.length ? { dependsOn: [...dependsOn] } : {}),
      ...(assumptions !== undefined ? { assumptions: [...assumptions] } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(basis !== undefined ? { basis } : {}),
      ...(isRedo ? { isRedo: true } : {}),
      ...(hadGate ? { hadGate: true } : {}),
      ...(hasActiveRestrictions ? { hasActiveRestrictions: true } : {}),
      ...(hasBoundConditions ? { hasBoundConditions: true } : {}),
    };
  }

  private refreshWorkerRunMetadata(
    record: Readonly<ProjectRecord>,
    task: ProjectTask,
    worker: ProjectWorker,
    pending: PendingWorkerLaunch | undefined,
    run: InflightRun,
  ): void {
    const session = worker.appSessionId ? this.getSessions().get(worker.appSessionId) : undefined;
    run.assignmentId = worker.assignmentId ?? run.assignmentId;
    run.appSessionId = worker.appSessionId ?? run.appSessionId;
    run.agent = session?.provider ?? worker.harness;
    const model = nonEmptyModel(
      session?.modelId ?? worker.modelId ?? worker.queuedLaunch?.model ?? pending?.model,
    );
    if (model) run.model = model;
    if (session) {
      run.effort = session.reasoningEffort ?? null;
    } else {
      const effort = pending?.effort ?? worker.queuedLaunch?.effort;
      if (effort !== undefined) run.effort = effort;
    }
    const title = sanitizeBenchmarkTitle(pending?.taskTitle ?? task.title ?? worker.title);
    if (title) run.taskTitle = title;
    run.difficultyContext = this.buildWorkerDifficultyContext(
      record,
      task,
      worker,
      pending,
      run.difficultyContext,
    );
  }

  private applyWorkerFollowUpSignals(
    record: Readonly<ProjectRecord>,
    worker: ProjectWorker,
    run: InflightRun,
  ): void {
    const followUp = record.reportFollowUps?.[worker.id];
    if (!followUp || (worker.assignmentId && followUp.assignmentId !== worker.assignmentId)) return;
    if (followUp.state === 'requested' && !run.notedFollowUpRequested) {
      run.notedFollowUpRequested = true;
      run.mistakes = mergeMistakes(run.mistakes, ['Ended turn without calling report']);
    } else if (followUp.state === 'failed' && !run.notedFollowUpFailed) {
      run.notedFollowUpFailed = true;
      const firstLine = followUp.note.split(/\r\n?|\n/, 1)[0];
      run.mistakes = mergeMistakes(run.mistakes, [firstLine || 'Report follow-up failed']);
    }
  }

  private workerSegmentForState(worker: ProjectWorker): 'active' | 'waiting' {
    if (
      worker.state === 'queued' ||
      worker.state === 'waiting on you' ||
      worker.pendingQuestion !== undefined ||
      this.hasPendingPrompt(worker.appSessionId)
    ) {
      return 'waiting';
    }
    return 'active';
  }

  private resolveWorkerOutcome(worker: ProjectWorker, run: InflightRun): ModelBenchmarkOutcome {
    if (worker.state === 'done') return 'success';
    if (worker.state === 'stopped') return 'interrupted';
    if (run.pendingOutcome) return run.pendingOutcome;
    if (run.mistakes.length > 0) return 'failed';
    if (
      worker.pauseReason &&
      /(?:fail|error|crash|limit|unauthorized|unavailable|expired|could not|sign in)/i.test(
        worker.pauseReason,
      )
    ) {
      return 'failed';
    }
    return 'interrupted';
  }

  private transitionSegment(run: InflightRun, next: 'active' | 'waiting', at: number): void {
    if (run.startedAt === null || run.segmentKind === null || run.segmentSince === null) {
      run.lastSeenAt = at;
      return;
    }
    const clampedAt = Math.max(run.segmentSince, at);
    const elapsed = clampedAt - run.segmentSince;
    if (run.segmentKind === 'active') {
      run.activeMs = (run.activeMs ?? 0) + elapsed;
    } else {
      run.waitMs = (run.waitMs ?? 0) + elapsed;
    }
    run.segmentKind = next;
    run.segmentSince = clampedAt;
    run.lastSeenAt = clampedAt;
  }

  private finalizeTiming(
    run: InflightRun,
    at: number,
  ): {
    startedAt: number | null;
    endedAt: number;
    waitMs: number | null;
    activeMs: number | null;
  } {
    if (run.startedAt === null || run.segmentKind === null || run.segmentSince === null) {
      return { startedAt: null, endedAt: at, waitMs: null, activeMs: null };
    }
    const endedAt = Math.max(run.startedAt, run.segmentSince, at);
    const elapsed = endedAt - run.segmentSince;
    const waitMs = (run.waitMs ?? 0) + (run.segmentKind === 'waiting' ? elapsed : 0);
    const activeMs = (run.activeMs ?? 0) + (run.segmentKind === 'active' ? elapsed : 0);
    return { startedAt: run.startedAt, endedAt, waitMs, activeMs };
  }

  private settleWorkerRun(
    record: Readonly<ProjectRecord>,
    task: ProjectTask,
    worker: ProjectWorker,
    run: InflightRun,
    outcome: ModelBenchmarkOutcome,
    at: number,
  ): void {
    this.refreshWorkerRunMetadata(record, task, worker, undefined, run);
    const timing = this.finalizeTiming(run, at);
    const difficulty = run.difficultyContext
      ? deriveWorkerDifficulty(run.difficultyContext)
      : { ...EMPTY_DIFFICULTY };
    const settlementKey = `${worker.assignmentId ?? run.assignmentId ?? run.runKey}:${outcome}`;
    const entry: ModelBenchmarkEntry = {
      runKey: run.runKey,
      lastSettlementKey: settlementKey,
      role: 'worker',
      taskId: task.id,
      workerId: worker.id,
      taskTitle: run.taskTitle,
      workKind: run.workKind,
      difficulty,
      agent: run.agent,
      model: run.model,
      effort: run.effort,
      startedAt: timing.startedAt,
      endedAt: timing.endedAt,
      waitMs: timing.waitMs,
      activeMs: timing.activeMs,
      outcome,
      reworkCount: run.reworkCount,
      ...(run.qualityReworkCount !== undefined && { qualityReworkCount: run.qualityReworkCount }),
      mistakes: mergeMistakes([], run.mistakes),
    };
    this.inflight.delete(runMapKey(record.id, run.runKey));
    this.commitSettledEntry(record.id, entry, timing.endedAt);
  }

  private settleLeadRun(run: InflightRun, outcome: ModelBenchmarkOutcome, at: number): void {
    const timing = this.finalizeTiming(run, at);
    const settlementKey = `${run.runKey}:attempt-${String(run.reworkCount)}:${outcome}`;
    const entry: ModelBenchmarkEntry = {
      runKey: run.runKey,
      lastSettlementKey: settlementKey,
      role: 'lead',
      taskId: null,
      workerId: null,
      taskTitle: run.taskTitle,
      workKind: run.workKind,
      difficulty: { ...EMPTY_DIFFICULTY },
      agent: run.agent,
      model: run.model,
      effort: run.effort,
      startedAt: timing.startedAt,
      endedAt: timing.endedAt,
      waitMs: timing.waitMs,
      activeMs: timing.activeMs,
      outcome,
      reworkCount: run.reworkCount,
      mistakes: mergeMistakes([], run.mistakes),
    };
    this.inflight.delete(runMapKey(run.projectId, run.runKey));
    if (outcome === 'failed' && run.appSessionId && run.wakeIds?.length) {
      this.failedLeadWakes.set(run.projectId, {
        appSessionId: run.appSessionId,
        runKey: run.runKey,
        wakeIds: [...run.wakeIds],
      });
    } else if (outcome === 'success') {
      const prior = this.failedLeadWakes.get(run.projectId);
      if (prior && prior.runKey === run.runKey) {
        this.failedLeadWakes.delete(run.projectId);
      }
    }
    this.commitSettledEntry(run.projectId, entry, timing.endedAt);
  }

  private settleDetachedRun(run: InflightRun, outcome: ModelBenchmarkOutcome, at: number): void {
    const timing = this.finalizeTiming(run, at);
    const difficulty =
      run.role === 'worker' && run.difficultyContext
        ? deriveWorkerDifficulty(run.difficultyContext)
        : { ...EMPTY_DIFFICULTY };
    const settlementKey = `${run.assignmentId ?? run.runKey}:attempt-${String(run.reworkCount)}:${outcome}`;
    const entry: ModelBenchmarkEntry = {
      runKey: run.runKey,
      lastSettlementKey: settlementKey,
      role: run.role,
      taskId: run.taskId,
      workerId: run.workerId,
      taskTitle: run.taskTitle,
      workKind: run.workKind,
      difficulty,
      agent: run.agent,
      model: run.model,
      effort: run.effort,
      startedAt: timing.startedAt,
      endedAt: timing.endedAt,
      waitMs: timing.waitMs,
      activeMs: timing.activeMs,
      outcome,
      reworkCount: run.reworkCount,
      mistakes: mergeMistakes([], run.mistakes),
    };
    this.inflight.delete(runMapKey(run.projectId, run.runKey));
    this.commitSettledEntry(run.projectId, entry, timing.endedAt);
  }

  private commitSettledEntry(projectId: string, entry: ModelBenchmarkEntry, at: number): void {
    const ledger = this.ensureLedger(projectId);
    const result = upsertBenchmarkEntry(ledger, entry, at);
    this.dirtyInflight.add(projectId);
    if (result.changed) {
      this.ledgers.set(projectId, result.ledger);
      this.dirtyArtifacts.add(projectId);
    }
    this.scheduleFlush(projectId);
  }

  private markArtifactDirty(projectId: string): void {
    this.dirtyArtifacts.add(projectId);
    this.scheduleFlush(projectId);
  }

  private markInflightDirty(projectId: string): void {
    this.dirtyInflight.add(projectId);
    this.scheduleFlush(projectId);
  }

  private scheduleFlush(projectId: string): void {
    if (!this.library || this.library.closed) return;
    const prev = this.flushChains.get(projectId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(
        () =>
          new Promise<void>((resolve) => {
            setImmediate(() => {
              this.persistProject(projectId);
              resolve();
            });
          }),
      );
    this.flushChains.set(projectId, next);
    void next.finally(() => {
      if (this.flushChains.get(projectId) === next) {
        this.flushChains.delete(projectId);
      }
    });
  }

  private persistProject(projectId: string): void {
    const library = this.library;
    if (!library || library.closed) return;
    const needsArtifact = this.dirtyArtifacts.has(projectId);
    const needsInflight = this.dirtyInflight.has(projectId);
    if (!needsArtifact && !needsInflight) return;

    try {
      if (needsArtifact) {
        const ledger = this.ledgers.get(projectId);
        if (ledger && ledger.entries.length > 0) {
          const markdown = renderModelBenchmarkMarkdown(ledger);
          if (this.lastRenderedMarkdown.get(projectId) !== markdown) {
            const artifactId = modelBenchmarkArtifactId(projectId);
            let title = MODEL_BENCHMARK_DEFAULT_TITLE;
            try {
              title = library.readArtifact(artifactId).artifact.title || title;
            } catch {
              // Artifact not created yet.
            }
            const projectTitle =
              sanitizeBenchmarkTitle(this.projects.find(projectId)?.name ?? ledger.projectTitle) ??
              undefined;
            library.saveArtifact({
              id: artifactId,
              title,
              kind: 'doc',
              ext: '.md',
              mimeType: 'text/markdown',
              content: markdown,
              authorKind: 'agent',
              projectId,
              ...(projectTitle ? { projectTitle } : {}),
              tags: [MODEL_BENCHMARK_TAG],
              note: `Updated model performance benchmark (${String(ledger.entries.length)} runs)`,
            });
            this.lastRenderedMarkdown.set(projectId, markdown);
          }
          library.setMetaKey(modelBenchmarkLedgerMetaKey(projectId), JSON.stringify(ledger));
        }
        this.dirtyArtifacts.delete(projectId);
      }

      if (needsInflight) {
        this.writeInflightMeta(library, projectId);
        this.dirtyInflight.delete(projectId);
      }
      this.lastErrors.delete(projectId);
    } catch (error) {
      const msg = sanitizeBenchmarkText(errorMessage(error)) ?? 'Library write failed';
      if (this.lastErrors.get(projectId) !== msg) {
        this.lastErrors.set(projectId, msg);
        console.warn(`Could not update model benchmark for project ${projectId}: ${msg}`);
      }
    }
  }

  private writeInflightMeta(library: BenchmarkLibrary, projectId: string): void {
    const runs = [...this.inflight.values()].filter((run) => run.projectId === projectId);
    const seqEntries: Record<string, number> = {};
    const record = this.projects.find(projectId);
    const leadIds = new Set(
      [
        record?.lead.appSessionId,
        ...(record?.earlierLeads ?? []).map((l) => l.appSessionId),
      ].filter((id): id is string => Boolean(id)),
    );
    for (const [sessionId, seq] of this.leadTurnSeq) {
      if (leadIds.has(sessionId)) seqEntries[sessionId] = seq;
    }
    const failed = this.failedLeadWakes.get(projectId);
    const payload = {
      version: 1 as const,
      runs,
      leadTurnSeq: seqEntries,
      ...(failed ? { failedLeadWakes: failed } : {}),
    };
    library.setMetaKey(modelBenchmarkInflightMetaKey(projectId), JSON.stringify(payload));
  }

  private findWorkerInflight(
    projectId: string,
    workerId: string,
    assignmentId?: string,
  ): InflightRun | undefined {
    let fallback: InflightRun | undefined;
    for (const run of this.inflight.values()) {
      if (run.projectId !== projectId || run.role !== 'worker' || run.workerId !== workerId) {
        continue;
      }
      if (assignmentId !== undefined && run.assignmentId === assignmentId) return run;
      fallback = run;
    }
    return fallback;
  }

  private findWorkerInflightBySession(appSessionId: string): InflightRun | undefined {
    for (const run of this.inflight.values()) {
      if (run.role === 'worker' && run.appSessionId === appSessionId) return run;
    }
    return undefined;
  }

  private findLeadInflight(projectId: string, appSessionId: string): InflightRun | undefined {
    for (const run of this.inflight.values()) {
      if (run.projectId === projectId && run.role === 'lead' && run.appSessionId === appSessionId) {
        return run;
      }
    }
    return undefined;
  }

  private findLeadInflightBySession(appSessionId: string): InflightRun | undefined {
    for (const run of this.inflight.values()) {
      if (run.role === 'lead' && run.appSessionId === appSessionId) return run;
    }
    return undefined;
  }

  private findWorkerBySession(
    appSessionId: string,
  ): { projectId: string; task: ProjectTask; worker: ProjectWorker } | undefined {
    for (const { id: projectId } of this.projects.list()) {
      const record = this.projects.find(projectId);
      if (!record || record.archivedAt !== undefined) continue;
      for (const task of record.tasks) {
        const worker = task.workers.find((entry) => entry.appSessionId === appSessionId);
        if (worker) return { projectId, task, worker };
      }
    }
    return undefined;
  }

  private ledBy(appSessionId: string): string | undefined {
    return this.projects
      .list()
      .find(({ id }) => this.projects.find(id)?.lead.appSessionId === appSessionId)?.id;
  }

  private nextLeadSeq(appSessionId: string): number {
    const next = (this.leadTurnSeq.get(appSessionId) ?? 0) + 1;
    this.leadTurnSeq.set(appSessionId, next);
    return next;
  }
}
