import type { WorkerRoute } from '@droidex/protocol';

import { harnessNames as names } from '../providers/harnessNames.js';
import type { DispatchDesk } from './DispatchDesk.js';
import { levelEffort } from './dispatchRouting.js';
import {
  failureOffer,
  keepsWorkerModel,
  moveChoices,
  moveTargets,
  recoveryRoute,
} from './failureOffers.js';
import { parsePlan } from './formats.js';
import type { HarnessFailure } from './harnessFailures.js';
import { staleReason } from './leadTools.js';
import type { ModelBenchmarkTracker } from './ModelBenchmarkTracker.js';
import type { ProjectService } from './ProjectService.js';
import { readWorktreeChanges } from './threadWorkspace.js';
import type { ProjectWorker, QueuedWorkerLaunch, WorkerFailure } from './types.js';
import { unattendedReset } from './unattended.js';

type Launch = Omit<QueuedWorkerLaunch, 'restart'>;

interface RecoveryPort {
  active(projectId: string): boolean;
  ending(appSessionId: string): boolean;
  generation(appSessionId: string): object | undefined;
  markInterrupted(appSessionId: string): void;
  close(appSessionId: string): Promise<void>;
  relaunch(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    launch: Launch,
    route?: WorkerRoute,
  ): Promise<string | undefined>;
  sameLaunch(worker: ProjectWorker, appSessionId: string, model: string): Launch;
  hasTranscript(appSessionId: string): Promise<boolean>;
  rescue(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    failure: WorkerFailure,
    isCurrent: () => boolean,
  ): Promise<unknown>;
}

/** Settles a failed worker assignment before its checkout can pass to a new run. */
export class WorkerRecovery {
  constructor(
    private readonly projects: ProjectService,
    private readonly desk: Pick<DispatchDesk, 'offerings'>,
    private readonly benchmarks: Pick<
      ModelBenchmarkTracker,
      'noteWorkerWaitingOnLimit' | 'noteWorkerFailure'
    >,
    private readonly port: RecoveryPort,
  ) {}

  async failed(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    failure: HarnessFailure,
  ): Promise<void> {
    const { appSessionId } = worker;
    if (worker.failure || !appSessionId || this.port.ending(appSessionId)) return;
    const recovery =
      failure.kind === 'usage-limit'
        ? 'allowance'
        : failure.kind === 'crash'
          ? worker.crashRetried
            ? 'stronger'
            : 'retry'
          : undefined;
    const stopped: WorkerFailure = {
      harness: failure.harness,
      summary: failure.summary,
      resetsAt: failure.resetsAt,
      wakeAt: failure.wakeAt,
      recovery,
    };
    const current = () =>
      !this.port.ending(appSessionId) &&
      this.workerRun(projectId, taskId, worker) !== undefined &&
      this.port.generation(appSessionId) === generation;
    const generation = this.port.generation(appSessionId);
    const marked = await this.projects.setWorkerFailure(
      projectId,
      taskId,
      worker,
      stopped,
      current,
    );
    if (!marked || !this.pendingFailure(projectId, taskId, marked, stopped)) return;
    this.port.markInterrupted(appSessionId);
    if (recovery === 'allowance')
      this.benchmarks.noteWorkerWaitingOnLimit(
        projectId,
        taskId,
        worker.id,
        worker.assignmentId,
        failure.summary,
      );
    else
      this.benchmarks.noteWorkerFailure(
        projectId,
        taskId,
        worker.id,
        worker.assignmentId,
        failure.summary,
        recovery === 'retry' && Boolean(worker.modelId),
      );
    await this.recover(projectId, taskId, marked, stopped);
  }

  private pendingFailure(
    projectId: string,
    taskId: string,
    run: ProjectWorker,
    failure: WorkerFailure,
  ) {
    if (run.appSessionId && this.port.ending(run.appSessionId)) return;
    const worker = this.workerRun(projectId, taskId, run);
    return worker?.failure === failure && !worker.pendingStart ? worker : undefined;
  }

  async recover(
    projectId: string,
    taskId: string,
    run: ProjectWorker,
    failure: WorkerFailure,
  ): Promise<void> {
    const appSessionId = run.appSessionId;
    if (!appSessionId) return;
    const current = () => this.pendingFailure(projectId, taskId, run, failure);
    let worker = current();
    if (!worker) return;
    if (worker.state !== 'paused') {
      this.projects.interruptGateRequests(appSessionId);
      await this.port.close(appSessionId);
      if (!current()) return;
      await this.projects.releaseWorker(projectId, run.id, 'paused', worker, {
        pauseReason: failure.summary,
        preserveFailure: true,
        checkCurrent: () => {
          if (!current()) throw new Error('The worker changed while stopping.');
        },
      });
      worker = current();
      if (!worker || worker.state !== 'paused') return;
    }
    if (failure.recovery === 'retry' && worker.modelId) {
      try {
        if (
          await this.port.relaunch(
            projectId,
            taskId,
            worker,
            this.port.sameLaunch(worker, appSessionId, worker.modelId),
          )
        )
          return;
      } catch (error) {
        if (!current()) return;
        console.warn(`Could not restart ${taskId} after it crashed:`, error);
      }
      if (!current()) return;
      this.benchmarks.noteWorkerFailure(
        projectId,
        taskId,
        run.id,
        run.assignmentId,
        failure.summary,
      );
    }
    const stale = await this.handoffStale(projectId, taskId, worker);
    if (!current()) return;
    if (stale && (await this.port.hasTranscript(appSessionId))) {
      if (!current()) return;
      try {
        await this.port.rescue(projectId, taskId, worker, failure, () => Boolean(current()));
        return;
      } catch (error) {
        if (!current()) return;
        console.warn(`Could not start a rescue for ${taskId}:`, error);
      }
    }
    if (current()) await this.offerMove(projectId, taskId, run, failure, !stale);
  }

  /** Resolves only the same member assignment, even if its session id was reused. */
  private workerRun(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId' | 'assignmentId'>,
  ) {
    if (!this.port.active(projectId)) return;
    const task = this.projects.find(projectId)?.tasks.find((entry) => entry.id === taskId);
    if (task?.state === 'done') return;
    const worker = task?.workers.find(({ id }) => id === run.id);
    if (
      worker &&
      worker.appSessionId === run.appSessionId &&
      (run.assignmentId === undefined || worker.assignmentId === run.assignmentId)
    )
      return worker;
  }

  stoppedRun(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId' | 'assignmentId'>,
  ) {
    const worker = this.workerRun(projectId, taskId, run);
    return worker?.state === 'paused' && !worker.pendingStart ? worker : undefined;
  }

  async handoffStale(projectId: string, taskId: string, worker: ProjectWorker) {
    const updatedAt = await this.projects.handoffTime(projectId, taskId, worker.id);
    const changes =
      updatedAt !== undefined && worker.worktree
        ? await readWorktreeChanges(worker.worktree)
        : undefined;
    return staleReason(updatedAt, changes) !== null;
  }

  /** Raises or refreshes the failure item for this stopped run, with the harnesses it can move to. */
  async offerMove(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId' | 'assignmentId'>,
    failure: WorkerFailure | undefined,
    handoffCurrent: boolean,
  ): Promise<void> {
    const record = this.projects.find(projectId);
    const task = record?.tasks.find((t) => t.id === taskId);
    const worker = this.stoppedRun(projectId, taskId, run);
    const prior = record?.waiting.find(
      (item) => item.kind === 'failure' && item.taskId === taskId && item.workerId === run.id,
    );
    if (
      !record ||
      !task ||
      !worker ||
      task.rescue ||
      (!failure && !prior) ||
      (failure?.recovery && !worker.failure)
    )
      return;
    const isCurrent = () => {
      const latest = this.stoppedRun(projectId, taskId, worker);
      return (
        latest && latest.failure === worker.failure && !this.port.ending(worker.appSessionId ?? '')
      );
    };
    const [plan, offerings] = await Promise.all([
      this.projects.readPlan(projectId),
      this.desk.offerings(),
    ]);
    if (!isCurrent()) return;
    const settings = await this.projects.dispatch.read(offerings);
    if (!isCurrent()) return;
    const parsed = plan && parsePlan(plan.content);
    const spec = parsed?.ok ? parsed.value.tasks.find((t) => t.id === taskId) : undefined;
    const from = failure?.harness ?? worker.harness;
    const recovery = failure?.recovery;
    const pinned = keepsWorkerModel(record.dispatch?.routes[run.id]);
    if (
      handoffCurrent &&
      parsed?.ok &&
      spec &&
      (recovery === 'allowance' || recovery === 'stronger')
    ) {
      const placed = recoveryRoute(
        record,
        { plan: parsed.value, spec, worker, settings, offerings },
        recovery,
        this.projects.modelsLastUsed(),
      );
      if (placed) {
        const { chosen, route, level } = placed;
        const launch = {
          harness: chosen.harness,
          profile: chosen.profile,
          model: chosen.model.id,
          effort: levelEffort(level, chosen.model),
          moved: 'automatic' as const,
        };
        try {
          if (await this.port.relaunch(projectId, taskId, worker, launch, route)) return;
        } catch (error) {
          if (!isCurrent()) return;
          console.warn(`Could not continue ${taskId} on ${names[chosen.harness]}:`, error);
        }
      }
    }
    if (!isCurrent()) return;
    const moves =
      parsed?.ok && spec && recovery !== 'stronger' && (recovery !== 'allowance' || pinned)
        ? moveChoices(
            moveTargets(record, { plan: parsed.value, spec, worker, from, settings, offerings }),
          )
        : [];
    const reset =
      failure?.resetsAt ??
      offerings.find(
        ({ harness, model, allowance }) =>
          harness === from && model.id === worker.modelId && allowance.spent,
      )?.allowance.resetsAt;
    const offer = failureOffer(
      moves,
      reset === undefined ? undefined : { harness: from, at: reset },
    );
    const title = spec?.title ?? task.title;
    const taskName = title ? `${title} (${taskId})` : taskId;
    const wakeAt =
      recovery === 'allowance' && !pinned
        ? unattendedReset(record, { resetsAt: reset, wakeAt: failure?.wakeAt })
        : undefined;
    const checkCurrent = () => {
      if (!isCurrent()) throw new Error(`${taskId} is no longer paused.`);
    };
    if (wakeAt !== undefined && worker.appSessionId && failure) {
      await this.projects.setWake(
        projectId,
        {
          kind: 'time',
          at: wakeAt,
          note: `${taskName}: ${failure.summary}. DROIDEX will continue on ${names[from]} then.`,
          resumes: worker.appSessionId,
        },
        checkCurrent,
        true,
      );
      if (isCurrent())
        await this.projects.setWorkerFailure(projectId, taskId, worker, undefined, () =>
          Boolean(isCurrent()),
        );
      return;
    }
    const text = failure
      ? `${taskName} stopped on ${names[from]}: ${failure.summary}. ${
          handoffCurrent
            ? 'HANDOFF.md is current.'
            : 'HANDOFF.md may be behind its worktree, and no rescue could rewrite it.'
        }`
      : (prior?.text ?? '');
    await this.projects.offerFailure(
      projectId,
      {
        taskId,
        workerId: worker.id,
        workerAppSessionId: worker.appSessionId,
        workerAssignmentId: worker.assignmentId,
        ...(recovery === 'allowance' && pinned && { requiresChoice: true }),
        text,
        ...offer,
      },
      checkCurrent,
      worker.failure !== undefined,
    );
    if (recovery === 'stronger' && this.stoppedRun(projectId, taskId, worker))
      await this.projects.queueWake(projectId, {
        kind: 'report',
        text: `${taskName} crashed twice and could not move to a stronger model. Review the stopped worker and decide how to continue. Its worktree is kept.`,
      });
  }
}
