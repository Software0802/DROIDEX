import { git } from '../gitWorktrees.js';
import type { LibraryService } from '../library/LibraryService.js';
import type { PrWatchPort } from '../pullRequests/prWatchTools.js';
import type { ProjectService } from './ProjectService.js';
import { errorMessage } from './projectTools.js';
import type { ProjectSessions } from './sessions.js';
import type { ProjectTask, ProjectWorker, WorkerReportFollowUp } from './types.js';

interface WorkerRun {
  projectId: string;
  taskId: string;
  taskTitle?: string;
  worker: ProjectWorker;
  reportFollowUp?: WorkerReportFollowUp;
}

export function reportFollowUpOf(task: ProjectTask | undefined, worker: ProjectWorker) {
  const followUp = task?.reportFollowUps?.[worker.id];
  return followUp?.assignmentId === worker.assignmentId ? followUp : undefined;
}

export class WorkerReportRecovery {
  constructor(
    private readonly projects: ProjectService,
    private readonly sessions: ProjectSessions,
    private readonly library?: LibraryService,
  ) {}

  async run(
    run: WorkerRun,
    isCurrent: (delivering?: true) => boolean,
    prWatch?: PrWatchPort,
    interrupted?: string,
  ): Promise<void> {
    const { projectId, taskId, worker } = run;
    const { appSessionId, assignmentId } = worker;
    if (!appSessionId) return;
    const target = { taskId, workerId: worker.id };
    let followUp = run.reportFollowUp;
    if (followUp?.state === 'failed' || (interrupted && followUp?.state === 'reported')) return;
    const ready = (delivering?: true) => {
      const record = this.projects.find(projectId);
      const task = record?.tasks.find(({ id }) => id === taskId);
      const current = task?.workers.find(({ id }) => id === worker.id);
      return (
        isCurrent(delivering) &&
        record !== undefined &&
        record.archivedAt === undefined &&
        !task?.cancelled &&
        task?.state !== 'done' &&
        current?.appSessionId === appSessionId &&
        current.assignmentId === assignmentId &&
        current.state === 'working' &&
        !current.pendingStart &&
        reportFollowUpOf(task, current) === followUp &&
        !current.pendingQuestion &&
        !record.waiting.some((item) => item.workerId === worker.id) &&
        !record.wakes.some((wake) => wake.kind === 'time' && wake.resumes === appSessionId) &&
        !prWatch?.awaitingProject?.(appSessionId) &&
        !prWatch?.status(appSessionId).some(({ checks }) => (checks?.pending ?? 0) > 0)
      );
    };
    const backgroundWork = () => this.sessions.hasBackgroundWork(appSessionId).catch(() => true);
    if (!ready() || (await backgroundWork()) || !ready()) return;

    let reason =
      interrupted ??
      (followUp?.state === 'requested'
        ? 'The worker ended the follow-up without reporting.'
        : undefined);
    if (!reason) {
      const requested = { state: 'requested', assignmentId } as const;
      // Persist the request before delivery. A crash can make the receipt ambiguous.
      if (!(await this.projects.updateReportFollowUp(projectId, target, requested, ready))) return;
      followUp = requested;
      if (!ready()) return;
      reason = await this.request(run, appSessionId, ready, backgroundWork);
      if (!reason || !ready()) return;
    }
    const note = await this.evidence(run, reason);
    if (!ready() || (await backgroundWork()) || !ready()) return;
    const failed: WorkerReportFollowUp = { state: 'failed', assignmentId, note };
    await this.projects.updateReportFollowUp(
      projectId,
      target,
      failed,
      ready,
      `${run.taskTitle ?? worker.title ?? 'Project task'}\n${note}`,
    );
  }

  private async request(
    { projectId, taskId, taskTitle, worker }: WorkerRun,
    appSessionId: string,
    ready: (delivering?: true) => boolean,
    backgroundWork: () => Promise<boolean>,
  ): Promise<string | undefined> {
    const prompt = `Your previous turn on ${taskTitle ?? worker.title ?? 'this task'} ended without a report. Use report now to update HANDOFF.md with the actual status, what changed, what you verified, and anything still pending. For done, blocked, needs input or stopped, include a short message to the lead. Only report done if the task's requested checks and delivery are complete. This turn is for the report.`;
    let prepared = false;
    let deferred = false;
    try {
      this.projects.assertActionAllowed(
        projectId,
        { kind: 'message_worker', taskId, workerId: worker.id, text: prompt },
        { skipLeadConfirmation: true },
      );
      const receipt = await this.sessions.deliver(
        appSessionId,
        prompt,
        () => ready(prepared ? true : undefined),
        {
          prepare: async () => {
            deferred = (await backgroundWork()) || !ready();
            if (deferred) return 'The worker is no longer idle.';
            // Scheduled delivery now owns its new turn. Its streaming update replaces the old one.
            prepared = true;
          },
        },
      );
      if (deferred) return;
      switch (receipt.status) {
        case 'accepted':
          return;
        case 'cancelled':
          return 'The follow-up ended before the worker could take it.';
        case 'busy':
          return receipt.retryOn === 'capacity'
            ? 'No session capacity was available for the follow-up.'
            : 'The worker could not accept the follow-up.';
        default:
          return receipt.error;
      }
    } catch (error) {
      return errorMessage(error);
    }
  }

  private async evidence(
    { projectId, taskId, worker }: WorkerRun,
    reason: string,
  ): Promise<string> {
    const [handoff, head] = await Promise.all([
      this.projects.readHandoff(projectId, taskId, worker.id).catch(() => undefined),
      worker.worktree &&
        git(worker.worktree, ['--git-dir=.git', 'rev-parse', '--verify', 'HEAD'], 1_000).catch(
          () => '',
        ),
    ]);
    const artifacts = this.library
      ?.searchArtifacts({ projectId })
      .filter(({ appSessionId }) => appSessionId === worker.appSessionId)
      .slice(0, 5);
    return [
      `Report still needed. ${reason}`,
      handoff && `Existing handoff ${handoff.path} (version ${handoff.version}).`,
      head &&
        (head === worker.baseCommit
          ? `Checkout is still at its starting commit ${head}.`
          : `Checkout HEAD is ${head}.`),
      worker.pullRequestUrl && `Pull request ${worker.pullRequestUrl}`,
      ...(artifacts?.map(({ title, id }) => `Library artifact ${title} (${id})`) ?? []),
    ]
      .filter(Boolean)
      .join('\n');
  }
}
