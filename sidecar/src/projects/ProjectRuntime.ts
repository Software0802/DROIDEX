import { ProjectLeadContinuity } from './ProjectLeadContinuity.js';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  harnessDefinition,
  PROJECT_HARNESSES,
  catalogModel,
  type DroidProfile,
  type PermissionOutcome,
  type PermissionRequest,
  type ProjectLead,
  type ProjectToolSet,
  type ProjectView,
  type ProviderKind,
  type ProviderStatus,
  type ServerEvent,
  type SessionQuestion,
  type TranscriptEvent,
  type WorkerRoute,
} from '@droidex/protocol';

import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { enabledDroidProfiles } from '../droidProfiles.js';
import { isApprovalOutcome } from '../permissionOutcomes.js';
import { git } from '../gitWorktrees.js';
import type { LibraryService } from '../library/LibraryService.js';
import { ghRunner, type GhRunner } from '../pullRequests/prSnapshot.js';
import { projectPrContinuation } from './projectPrContinuation.js';
import type { PrWatchPort } from '../pullRequests/prWatchTools.js';
import type { PrWatchService } from '../pullRequests/PrWatchService.js';
import { sessionFilePath } from '../history.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import type { ProjectReview } from '../SessionInteractions.js';
import type { SessionManager } from '../SessionManager.js';
import { DispatchDesk } from './DispatchDesk.js';
import { limitReset } from './dispatchQuota.js';
import { levelEffort } from './dispatchRouting.js';
import { drawingCanvas, ProjectDesigns, type DesignStudio } from './designTasks.js';
import {
  failureOffer,
  keepsWorkerModel,
  recoveryRoute,
  moveChoices,
  movedWorkerRoute,
  moveTargets,
  queuedStopRecord,
} from './failureOffers.js';
import { parseBrief, parsePlan, PROJECT_PROSE_GUIDE } from './formats.js';
import { modelChoice } from './leadModel.js';
import {
  actionKindFromCategories,
  approvalMerges,
  approvalRestrictionCategories,
  classifyApproval,
  hostedMergeGate,
  memberGateContext,
  recordedPermissionPrompt,
  singleShellCommand,
  withoutOwnFolder,
  type MemberGate,
  type GateApproval,
} from './gateApproval.js';
import type { GateKind } from './gateNet.js';
import { heldGateKind, type ControlledActionKind } from './projectRestrictions.js';
import { MemberFolders, startingPoint } from './projectEnvironment.js';
import { isUnattended, unattendedReset } from './unattended.js';
import { reviewPermission, type LeadPermission } from './permissionReview.js';
import { classifyHarnessFailure, type HarnessFailure } from './harnessFailures.js';
import {
  launchWorker,
  staleReason,
  workerEffort,
  workerModel,
  type LeadToolPort,
} from './leadTools.js';
import { leadWords, questionSummary, readWorkerTranscript } from './leadWords.js';
import { workerLaunchBenchmark } from './modelBenchmark.js';
import { ModelBenchmarkTracker } from './ModelBenchmarkTracker.js';
import { mergesElsewhere } from './mergeBases.js';
import { parsePortRange, portRangeEnv, PortRanges, type PortRange } from './portRanges.js';
import { cleanupResourceEnv, registerProjectCheckout } from './projectCleanupResources.js';
import type { ProjectRole } from './projectMcpPolicy.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import {
  projectToolRole,
  projectToolSet,
  roleByMembership,
  type ProjectSessionRef,
  type ProjectSessionTools,
  type WorkerPortUse,
} from './projectSessionTools.js';
import { workerFolder } from './projectFolder.js';
import {
  workersOf,
  checkReview,
  isBlocked,
  NEW_LEAD,
  type NewProject,
  type ProjectService,
} from './ProjectService.js';
import { errorMessage } from './projectTools.js';
import { privateState, TIDY_HEADING, type LeadStatePacket } from './projectMessages.js';
import { readProjectStart } from './projectStartPack.js';
import { ProjectWakeQueue, type LeadPort } from './ProjectWakeQueue.js';
import type { PullRequestPort } from './pullRequests.js';
import type { RescueToolPort } from './rescueTools.js';
import { switchedEffort, type ProjectSessions } from './sessions.js';
import { configureMemberGit } from './memberGitIdentity.js';
import { createMemberWorkspace } from './memberWorkspace.js';
import { readWorktreeChanges } from './threadWorkspace.js';
import type {
  FailureChoice,
  LeadWake,
  ProjectRescue,
  ProjectWaiting,
  ProjectWorker,
  QueuedWorkerLaunch,
  WorkerFailure,
} from './types.js';
import type { WorkerToolPort } from './workerTools.js';
import { harnessNames as names } from '../providers/harnessNames.js';
import { MergedWorktreeCleanup, restrictsNetwork } from './worktreeReclaim.js';
import { reportFollowUpOf, WorkerReportRecovery } from './workerReportFollowUp.js';

const runsRescue = (harness: ProviderKind) => harnessDefinition(harness).projects?.rescue === true;

type Manager = Pick<
  SessionManager,
  | 'handle'
  | 'retireSession'
  | 'interruptProjectTurn'
  | 'chatGeneration'
  | 'answerQuestion'
  | 'whenSessionsKnown'
  | 'turnsContinuedAtStart'
  | 'harnessLimits'
  | 'readAltCatalog'
  | 'projectInteractions'
  | 'appendStoredStatus'
  | 'setChatModel'
  | 'removeProjectWorktree'
  | 'whenHarnessChecked'
> &
  Partial<Pick<SessionManager, 'askForLeadMaintenance' | 'resolveLeadAttachments'>> & {
    readonly chatLaunches: ProjectSessions;
  };

const RESUME_RETRY_MS = 60_000;

type Worker = NonNullable<ReturnType<LeadToolPort['worker']>>;
type Pending = Worker['pending'][number];
type StartInput = Parameters<LeadToolPort['startWorker']>[0];
type Bind = Parameters<LeadToolPort['startWorker']>[1];
type FoundWorker = NonNullable<ReturnType<ProjectRuntime['findWorker']>>;
type Answer = Parameters<LeadToolPort['answerWorker']>[2];

/** What one lead turn was woken with, and what it posted. */
interface Wake {
  messages: readonly { id: string; text: string }[];
  /** The user's own words began this turn, not a report or a timer. */
  fromUser: boolean;
  posted: number;
}

interface PromotionBatch {
  active: Set<string>;
  capacity: number;
  attempted: Set<string>;
}

interface WorkerTurn {
  generation: object;
  assignmentId: string;
  ended: false | string;
  pendingActions: number;
  reportedOrInterrupted: boolean;
  waitingForStart?: true;
}

/**
 * Runs every Project's chats: it starts and wakes the lead, gives each Project
 * chat its tools, and starts and steers workers for the lead.
 */
export class ProjectRuntime implements LeadPort, ProjectSessionTools {
  private readonly queue: ProjectWakeQueue;
  private readonly defaultBranches = new Map<string, string | undefined>();
  /** The workers' chats the last run left working, each until it takes a turn. */
  private readonly leftWorking = new Set<string>();
  private readonly startingWorkers = new Set<string>();
  private readonly endingWorkers = new Set<string>();
  private readonly updatingCheckouts = new Map<string, Promise<string | undefined>>();
  private readonly memberFolders: MemberFolders;
  private readonly mergedWorktrees: MergedWorktreeCleanup;
  private readonly desk: DispatchDesk;
  private readonly doneAutoFixes = new Map<
    string,
    { appSessionId: string; session?: ProjectSessionRef }
  >();
  private readonly portUsers = new Map<string, number>();
  private readonly promoting = new Map<string, PromotionBatch>();
  private unsubscribeProjects?: () => void;
  private closed = false;
  private readonly wakes = new Map<string, Wake>();
  private readonly questions = new Map<string, Map<string, SessionQuestion>>();
  private readonly reviews = new Map<string, LeadPermission>();
  private readonly answered = new Map<string, { by: 'user' | 'lead'; at: number }>();
  /** Each Project's lead chat as last seen, so a replaced one can be stopped. */
  private readonly leads = new Map<string, { lead: ProjectLead; generation: number }>();
  private readonly unsubscribeLeads: () => void;
  /** Each chat's last error in its own turn, read once that turn has failed. */
  private readonly turnErrors = new Map<
    string,
    Pick<TranscriptEvent, 'text' | 'errorKind' | 'resetsAt'>
  >();
  /** Chats whose failure is being handled, so a second failure meanwhile is not handled twice. */
  private readonly failing = new Set<string>();
  /** Failure items whose tap is being carried out. */
  private readonly tapping = new Set<string>();
  /** Projects whose next lead chat replaces a failed one and opens with its files. */
  private readonly restartedLeads = new Set<string>();
  /** Retain an idle turn until its tools and any resulting lead wake settle. */
  readonly leadContinuity: ProjectLeadContinuity;
  private readonly workerTurns = new Map<string, WorkerTurn>();
  private readonly reportRecovery: WorkerReportRecovery;
  /** In-flight trusted restriction persistence writes, tracked for deterministic flush/reconcile. */
  private readonly pendingRestrictionSaves = new Set<Promise<void>>();
  /** Last observed providerSessionId for each Project lead, used to detect missed compaction notifications. */
  private readonly observedLeadProviderSessions = new Map<
    string,
    { appSessionId: string; providerSessionId?: string }
  >();
  private readonly gh: GhRunner = ghRunner();
  readonly designs: ProjectDesigns;
  readonly benchmarks: ModelBenchmarkTracker;

  constructor(
    private readonly projects: ProjectService,
    private readonly manager: Manager,
    private readonly pullRequests: PullRequestPort,
    private readonly failed: (projectId: string, message: string) => void,
    private readonly portRanges = new PortRanges(),
    private readonly library?: LibraryService,
    private readonly prWatch?: PrWatchPort & Pick<PrWatchService, 'watching' | 'remove'>,
    studio?: DesignStudio,
  ) {
    if (library) projects.useLibrary(library);
    this.reportRecovery = new WorkerReportRecovery(projects, this.sessions, library);
    const continuation = projectPrContinuation(projects, () => this.closed);
    prWatch?.setProjectCurrent?.(continuation.current);
    prWatch?.setProjectHead?.(continuation.head);
    this.designs = new ProjectDesigns(projects, studio, library);
    this.benchmarks = new ModelBenchmarkTracker(projects, () => this.sessions, library);
    this.mergedWorktrees = new MergedWorktreeCleanup({
      projects,
      removeProjectWorktree: (cwd, root, check) => manager.removeProjectWorktree(cwd, root, check),
      checkoutSettled: (cwd) =>
        this.updatingCheckouts.get(cwd)?.catch(() => undefined) ?? Promise.resolve(),
      claimWorker: (projectId, workerId) => this.claimWorker(projectId, workerId),
      isClosed: () => this.closed,
    });
    this.desk = new DispatchDesk({
      projects,
      limits: () => manager.harnessLimits,
      catalog: () => this.sessions.catalog(),
      whenChecked: (harness) => manager.whenHarnessChecked(harness),
      altCatalog: (profile) => manager.readAltCatalog(profile),
      failed,
    });
    this.leadContinuity = new ProjectLeadContinuity(projects, {
      ledBy: (session) => this.ledBy(session),
      leadGeneration: (id) => this.leadGeneration(id),
      session: (id) => this.sessions.get(id),
      closed: () => this.closed,
      flushRestrictionSaves: () => this.flushRestrictionSaves(),
      bound: (projectId, appSessionId, providerSessionId) =>
        this.observedLeadProviderSessions.set(projectId, { appSessionId, providerSessionId }),
      ask: manager.askForLeadMaintenance?.bind(manager),
      transcript: (id) => this.transcript(id),
      status: (id, text) => manager.appendStoredStatus(id, text),
    });
    this.queue = new ProjectWakeQueue(
      projects,
      this,
      pullRequests,
      failed,
      (url) => this.prWatch?.watching(url) ?? false,
    );
    manager.projectInteractions.consumeProjectGrant = this.consumeGrant;
    this.memberFolders = new MemberFolders(projects);
    manager.projectInteractions.projectGate = this.projectGate;
    manager.projectInteractions.onPermissionAnswered = this.permissionAnswered;
    this.sessions.onWorkerStop = this.stopWorkerGates;
    for (const { id, lead } of projects.list()) this.leads.set(id, { lead, generation: 0 });
    this.unsubscribeLeads = projects.onChange((id) => {
      this.retireReviews();
      this.stopReplacedLead(id);
      for (const [chat, turn] of this.workerTurns)
        if (turn.waitingForStart && this.findWorker(chat)?.projectId === id)
          this.finishWorkerTurn(chat, turn);
    });
  }

  private get sessions(): ProjectSessions {
    return this.manager.chatLaunches;
  }

  /** Before any wake runs: finds the workers' worktrees and settles starts an earlier run left open. */
  async start(): Promise<void> {
    // Until history has loaded, a chat that ran looks like one that never existed.
    await this.manager.whenSessionsKnown();
    this.benchmarks.start();
    await this.projects.reconcileStarts((task) => this.startEvidence(task));
    for (const { id } of this.projects.list()) {
      for (const task of workersOf(this.projects.find(id)?.tasks ?? []))
        await this.pauseStaleWorker(id, task);
      await this.restorePorts(id);
      for (const task of this.projects.find(id)?.tasks ?? []) {
        if (task.rescue) {
          if (!this.sessions.isLive(task.rescue.appSessionId))
            await this.rescueEnded(id, task.id, task.rescue.appSessionId);
          continue;
        }
        for (const worker of task.workers)
          if (worker.appSessionId && worker.failure && !worker.pendingStart) {
            const { failure } = worker;
            this.handleFailure(id, worker.appSessionId, () =>
              this.recoverWorkerFailure(id, task.id, worker, failure),
            );
          }
      }
      this.noteLeftWorking(id);
    }
    this.unsubscribeProjects = this.projects.onChange((projectId) => {
      for (const appSessionId of this.endingWorkers) {
        const worker = this.findWorker(appSessionId)?.worker;
        if (!worker || (!holdsPorts(worker) && !worker.failure))
          this.endingWorkers.delete(appSessionId);
      }
      this.releaseUnusedPorts(projectId);
      this.promoteQueuedWorkers(projectId);
      this.reclaimWorktrees(projectId);
    });
    this.queue.start();
    this.desk.start();
    for (const { id } of this.projects.list()) {
      this.promoteQueuedWorkers(id);
      this.reclaimWorktrees(id, true);
    }
  }

  private claimWorker(projectId: string, workerId: string): (() => void) | undefined {
    const key = workspaceKey(projectId, workerId);
    if (this.startingWorkers.has(key) || this.doneAutoFixes.has(key)) return undefined;
    this.startingWorkers.add(key);
    return () => {
      this.startingWorkers.delete(key);
    };
  }

  reclaimWorktrees(projectId: string, again = false): void {
    this.mergedWorktrees.reclaim(projectId, again);
  }

  /** Resolves once the cleanup asked for so far has settled. */
  reclaimSettled(projectId: string): Promise<void> {
    return this.mergedWorktrees.settled(projectId);
  }

  /**
   * Tells the lead about each worker the last run left working that has had no
   * turn since. Boot adoption asks this runtime what may continue, so it runs
   * once start() has settled.
   */
  async reportStoppedWorkers(): Promise<void> {
    const continued = await this.manager.turnsContinuedAtStart();
    await Promise.all(
      [...this.leftWorking].map(async (appSessionId) => {
        // One that could not start its turn settles too.
        await continued.get(appSessionId);
        const found = this.findWorker(appSessionId);
        if (found)
          await this.recoverWorkerReport(
            found,
            () => this.leftWorking.has(appSessionId) && !this.hasPendingPrompt(appSessionId),
            'DROIDEX restarted before the worker reported.',
          );
      }),
    );
  }

  private noteLeftWorking(projectId: string): void {
    const record = this.projects.find(projectId);
    if (!record || record.archivedAt !== undefined) return;
    for (const { appSessionId, state, pendingStart, failure } of workersOf(record.tasks)) {
      if (!appSessionId || state !== 'working' || pendingStart || failure) continue;
      // Its limit reset continues it.
      if (record.wakes.some((wake) => wake.kind === 'time' && wake.resumes === appSessionId))
        continue;
      if (!this.sessions.get(appSessionId)?.streaming) this.leftWorking.add(appSessionId);
    }
  }

  close(): void {
    this.closed = true;
    this.retireReviews();
    this.workerTurns.clear();
    if (this.manager.projectInteractions.consumeProjectGrant === this.consumeGrant)
      delete this.manager.projectInteractions.consumeProjectGrant;
    if (this.manager.projectInteractions.projectGate === this.projectGate)
      delete this.manager.projectInteractions.projectGate;
    if (this.manager.projectInteractions.onPermissionAnswered === this.permissionAnswered)
      delete this.manager.projectInteractions.onPermissionAnswered;
    if (this.sessions.onWorkerStop === this.stopWorkerGates) delete this.sessions.onWorkerStop;
    this.unsubscribeProjects?.();
    this.unsubscribeLeads();
    this.queue.close();
    this.desk.close();
    this.benchmarks.close();
    for (const key of this.portRanges.keys()) this.releaseUnusedRange(key, false);
  }

  /**
   * Another model on the lead's harness carries on in the lead's chat, at an
   * effort that model offers, from the lead's next turn when its harness
   * changes model between turns (SessionModelSettings.update). Another harness
   * leads from a new chat, which takes over at once (ProjectService.setLead).
   */
  async setLead(projectId: string, lead: NewProject['lead']): Promise<ProjectView> {
    const { provider, modelId } = lead;
    const chat = this.projects.find(projectId)?.lead.appSessionId;
    const session = chat ? this.sessions.get(chat) : undefined;
    if (!chat || !modelId || session?.provider !== provider) {
      const view = await this.projects.setLead(projectId, lead);
      // A lead that could not start stalls its wakes; the new one gets its own try.
      this.queue.kick(projectId);
      return view;
    }
    const model = await this.sessions.modelRow({ provider, modelId });
    if (this.projects.find(projectId)?.lead.appSessionId !== chat)
      throw new Error("This Project's lead changed meanwhile. Pick the model again.");
    const reasoningEffort = switchedEffort(model, session.reasoningEffort);
    // The exact version, so a later release never moves the lead.
    const exactId = model?.id ?? modelId;
    const settings = {
      modelId: exactId,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    };
    if (!(await this.manager.setChatModel(chat, settings)))
      throw new Error("The lead's chat restarted or closed before its model changed. Try again.");
    const view = await this.projects.setLeadModel(projectId, chat, exactId);
    // A wake refused while the model changed waits for this.
    this.queue.kick(projectId);
    return view;
  }

  /** An archived Project's agents stop. Their chats stay. */
  async archive(projectId: string, archived: boolean): Promise<ProjectView> {
    const continues = this.projects.find(projectId)?.paused === true && !archived;
    const view = await this.projects.archive(projectId, archived);
    if (archived) this.stopAgents(projectId);
    if (continues) {
      // What a start does for every other Project.
      this.noteLeftWorking(projectId);
      void this.reportStoppedWorkers();
    }
    return view;
  }

  /** Archived first, so its agents stop and no other can join it meanwhile. Their chats stay. */
  async delete(projectId: string): Promise<void> {
    await this.archive(projectId, true);
    await this.projects.delete(projectId);
  }

  private stopAgents(projectId: string): void {
    const record = this.projects.find(projectId);
    if (!record) return;
    const chats = [
      record.lead,
      ...record.tasks.flatMap(({ workers, rescue }) => (rescue ? [...workers, rescue] : workers)),
    ];
    for (const { appSessionId } of chats)
      if (appSessionId && this.sessions.isLive(appSessionId))
        this.stopAgent(projectId, appSessionId);
  }

  private stopAgent(projectId: string, appSessionId: string): void {
    this.manager.handle({ type: 'session.interrupt', appSessionId }).catch((error: unknown) => {
      this.failed(projectId, `Could not stop the chat ${appSessionId}: ${errorMessage(error)}`);
    });
  }

  /**
   * A replaced lead's tools stop working, so its turn ends too, and with it
   * any request it waits on that the Project view no longer shows.
   */
  private stopReplacedLead(projectId: string): void {
    const previous = this.leads.get(projectId)?.lead;
    const record = this.projects.find(projectId);
    if (!record) {
      this.leads.delete(projectId);
      return;
    }
    const { lead } = record;
    // Binding the chat opened by this wake keeps the same selection, and a
    // chat that moved to another model stays the lead.
    const sameChat =
      previous?.appSessionId !== undefined && previous.appSessionId === lead.appSessionId;
    const replaced =
      !sameChat &&
      (previous?.provider !== lead.provider ||
        previous.modelId !== lead.modelId ||
        (previous.appSessionId !== undefined && lead.appSessionId === undefined));
    this.leads.set(projectId, {
      lead,
      generation: this.leadGeneration(projectId) + (replaced ? 1 : 0),
    });
    if (!previous?.appSessionId || previous.appSessionId === lead.appSessionId) return;
    this.benchmarks.noteLeadReplaced(projectId, previous.appSessionId);
    this.prWatch?.remove(previous.appSessionId);
    // The interrupt drops what the user typed and the old lead has not taken, so the new lead gets it.
    for (const text of this.sessions.pendingSteers(previous.appSessionId))
      this.projects.queueWake(projectId, { kind: 'message', text }).catch((error: unknown) => {
        this.failed(
          projectId,
          `A message still waiting for the previous lead could not reach the new one: ${errorMessage(error)}`,
        );
      });
    this.stopAgent(projectId, previous.appSessionId);
  }

  private releaseUnusedRange(key: string, assigned: boolean): void {
    if (
      !assigned &&
      !this.startingWorkers.has(key) &&
      !this.doneAutoFixes.has(key) &&
      !this.portUsers.has(key)
    )
      this.portRanges.release(key);
  }

  private releaseUnusedPorts(projectId: string): void {
    const tasks = this.closed ? [] : (this.projects.find(projectId)?.tasks ?? []);
    for (const key of this.portRanges.keys()) {
      if (!key.startsWith(`${projectId}/`)) continue;
      const task = workersOf(tasks).find(({ id }) => key === workspaceKey(projectId, id));
      this.releaseUnusedRange(key, task !== undefined && holdsPorts(task));
    }
  }

  /** Session events that free a lead for its next wake or change what a worker is asking. */
  observe(event: ServerEvent): void {
    if (this.closed) return;
    this.benchmarks.observe(event);
    switch (event.type) {
      case 'session.closed':
        this.retireReviews(event.appSessionId);
        this.turnErrors.delete(event.appSessionId);
        this.workerTurnEnded(event.appSessionId, 'closed');
        this.questions.delete(event.appSessionId);
        this.retireWorkerPrompts(event.appSessionId);
        this.closedRescue(event.appSessionId);
        this.capacityChanged();
        return;
      case 'error': {
        // The turn's own failure: an earlier error row its harness retried past must not stand for it.
        const { appSessionId, message } = event;
        if (appSessionId && this.turnErrors.get(appSessionId)?.text !== message)
          this.turnErrors.set(appSessionId, { text: message });
        return;
      }
      case 'event.appended': {
        const row = event.event;
        if (row.role !== 'primary' || row.sourceSessionId !== row.appSessionId) return;
        // A child's error, or one its harness retries past, ends nothing.
        if (row.kind === 'error') this.turnErrors.set(row.appSessionId, row);
        return;
      }
      case 'session.updated': {
        const { appSessionId, streaming, phase } = event.session;
        this.retireReviews(phase === 'failed' ? appSessionId : undefined);
        if (streaming) {
          this.workerTurnStarted(appSessionId);
          return;
        }
        this.workerTurnEnded(appSessionId, phase);
        const error = phase === 'failed' ? this.turnErrors.get(appSessionId) : undefined;
        if (error) {
          this.turnErrors.delete(appSessionId);
          this.sessionFailed(appSessionId, error);
        }
        // A rescue's run is one turn: ended without its report, it closes and the task waits for the user.
        if (phase !== 'intake' && this.rescueOf(appSessionId))
          this.closeSession(appSessionId).catch((error: unknown) => {
            console.warn('Could not close a rescue that stopped:', error);
          });
        const projectId = this.ledBy(appSessionId);
        if (!projectId) return;
        // A turn sets 'running'; ended still running, it answered.
        if (phase === 'running')
          this.projects.leadAnswered(projectId, appSessionId).catch((error: unknown) => {
            this.failed(projectId, `Could not release the lead: ${errorMessage(error)}`);
          });
        this.queue.kick(projectId);
        // The turn may have merged the work of a task resolved earlier.
        this.reclaimWorktrees(projectId, true);
        return;
      }
      case 'question.requested': {
        const { question } = event;
        if (!this.findWorker(question.appSessionId)) return;
        const asked =
          this.questions.get(question.appSessionId) ?? new Map<string, SessionQuestion>();
        asked.set(question.requestId, question);
        this.questions.set(question.appSessionId, asked);
        if (question.questions.length) {
          this.wakeForWorkerPrompt(
            question.appSessionId,
            question.requestId,
            `is asking a question (${question.requestId}): ${questionSummary(question)}\nCheck list_agents and reply with answer_agent.`,
          );
        }
        return;
      }
      case 'approval.requested': {
        this.routePermission(event.request.appSessionId, event.request.requestId);
        return;
      }
      case 'question.answered':
      case 'interaction.cancelled':
        this.settleWorkerPrompt(
          event.appSessionId,
          event.requestId,
          event.type === 'question.answered' || event.answeredByUser === true,
        );
        return;
      default:
        return;
    }
  }

  private workerTurnStarted(appSessionId: string): void {
    this.leftWorking.delete(appSessionId);
    const generation = this.manager.chatGeneration(appSessionId);
    if (!generation) return;
    const previous = this.workerTurns.get(appSessionId);
    if (previous?.generation === generation && !previous.ended) return;
    const worker = this.findWorker(appSessionId)?.worker;
    if (worker?.assignmentId && (worker.resumeState ?? worker.state) === 'working')
      this.workerTurns.set(appSessionId, {
        generation,
        assignmentId: worker.assignmentId,
        ended: false,
        pendingActions: 0,
        reportedOrInterrupted: false,
      });
  }

  private hasPendingPrompt(appSessionId: string): boolean {
    return (
      !!this.questions.get(appSessionId)?.size ||
      [...this.reviews.values()].some((review) => review.appSessionId === appSessionId) ||
      this.manager.projectInteractions.pendingApprovals(appSessionId).length > 0
    );
  }

  private workerTurnEnded(appSessionId: string, phase: string): void {
    const turn = this.workerTurns.get(appSessionId);
    if (!turn) return;
    if (
      this.hasPendingPrompt(appSessionId) ||
      (phase !== 'running' && this.findWorker(appSessionId)?.reportFollowUp?.state !== 'requested')
    ) {
      this.workerTurns.delete(appSessionId);
      return;
    }
    if (turn.ended && phase !== 'closed') return;
    turn.ended = phase;
    this.finishWorkerTurn(appSessionId, turn);
  }

  private beginTurnAction(appSessionId: string, turn: WorkerTurn) {
    // The worker can go idle while a report is saving or a Stop is awaiting a receipt.
    turn.pendingActions++;
    return (succeeded: boolean) => {
      if (this.workerTurns.get(appSessionId) !== turn) return;
      turn.reportedOrInterrupted ||= succeeded;
      turn.pendingActions--;
      if (turn.ended) this.finishWorkerTurn(appSessionId, turn);
    };
  }

  private finishWorkerTurn(appSessionId: string, turn: WorkerTurn): void {
    if (turn.pendingActions || this.workerTurns.get(appSessionId) !== turn) return;
    const found = this.findWorker(appSessionId);
    if (!found || found.worker.assignmentId !== turn.assignmentId || turn.reportedOrInterrupted) {
      this.workerTurns.delete(appSessionId);
      return;
    }
    if (found.worker.pendingStart) {
      turn.waitingForStart = true;
      return;
    }
    delete turn.waitingForStart;
    const disconnected = turn.ended === 'closed' || turn.ended === 'failed';
    void this.sessions
      .holdOpen(appSessionId, () =>
        this.recoverWorkerReport(
          found,
          (delivering) => {
            const generation = this.manager.chatGeneration(appSessionId);
            return (
              (delivering ?? this.workerTurns.get(appSessionId) === turn) &&
              !turn.reportedOrInterrupted &&
              !turn.pendingActions &&
              (generation === turn.generation || (disconnected && generation === undefined)) &&
              !this.hasPendingPrompt(appSessionId)
            );
          },
          disconnected ? 'The worker disconnected before completing the follow-up.' : undefined,
        ),
      )
      .finally(() => {
        if (this.workerTurns.get(appSessionId) === turn) this.workerTurns.delete(appSessionId);
      });
  }

  private async recoverWorkerReport(
    run: FoundWorker,
    isCurrent: (delivering?: true) => boolean,
    reason?: string,
  ): Promise<void> {
    try {
      await this.reportRecovery.run(
        run,
        (delivering) => !this.closed && isCurrent(delivering),
        this.prWatch,
        reason,
      );
    } catch (error) {
      this.failed(
        run.projectId,
        `Could not recover ${run.worker.id}'s report: ${errorMessage(error)}`,
      );
    }
  }

  private findWorker(appSessionId: string) {
    for (const { id: projectId } of this.projects.list()) {
      const record = this.projects.find(projectId);
      if (!record || record.archivedAt !== undefined) continue;
      for (const task of record.tasks) {
        const worker = task.workers.find((w) => w.appSessionId === appSessionId);
        if (!worker) continue;
        const worktree = worker.worktree ?? this.sessions.get(appSessionId)?.cwd ?? record.cwd;
        return {
          projectId,
          taskId: task.id,
          taskTitle: task.title,
          worker,
          reportFollowUp: reportFollowUpOf(record, worker),
          cwd: record.cwd,
          worktree,
          branch: worker.branch,
        };
      }
    }
    return undefined;
  }

  currentAssignment(appSessionId: string, assignmentId: string, nativePrompt = false): boolean {
    const task = this.findWorker(appSessionId)?.worker;
    return (
      !this.closed &&
      task?.assignmentId === assignmentId &&
      (holdsPorts(task) || (nativePrompt && task.state === 'done'))
    );
  }

  private readonly stopWorkerGates = async (appSessionId: string) => {
    this.retireReviews(appSessionId);
    this.markWorkerInterrupted(appSessionId);
    if (this.projects.projectForSession(appSessionId))
      await this.projects.clearWorkerGates(appSessionId, 'stop');
  };

  private markWorkerInterrupted(appSessionId: string): void {
    // Stop can publish more streaming summaries before the provider settles this turn.
    const turn = this.workerTurns.get(appSessionId);
    if (turn) turn.reportedOrInterrupted = true;
  }

  private readonly consumeGrant = (appSessionId: string, approval: ProviderApprovalRequest) => {
    const worker = this.findWorker(appSessionId);
    if (!worker?.worker.commandGrants) return;
    if (this.evaluateWorkerApprovalRestriction(worker, approval).blocked) return;
    const provider = this.sessions.get(appSessionId)?.provider;
    if (!provider) return;
    const command = singleShellCommand(approval, { worktree: worker.worktree, provider });
    const grant = worker.worker.commandGrants.find(
      (entry) =>
        command === withoutOwnFolder(entry.command, worker.worktree) &&
        entry.expiresAt > Date.now() &&
        resolve(worker.worktree) === resolve(entry.worktree),
    );
    if (!grant) return;
    return this.projects
      .consumeCommandGrant(worker.projectId, worker.worker.id, grant)
      .then(
        (spent) =>
          spent &&
          !this.evaluateWorkerApprovalRestriction(worker, approval).blocked &&
          this.currentAssignment(appSessionId, grant.assignmentId),
      );
  };

  private readonly projectGate = {
    unattended: (appSessionId: string) => {
      const owner = this.projects.projectForSession(appSessionId);
      return !!owner && isUnattended(this.projects.find(owner.id));
    },
    restricted: (appSessionId: string) => {
      const worker = this.findWorker(appSessionId);
      return !!worker && this.bypasses(worker.projectId) && this.isRestricted(worker.projectId);
    },
    delegates: (appSessionId: string) => {
      const worker = this.findWorker(appSessionId);
      return !!worker && !this.bypasses(worker.projectId);
    },
    route: (appSessionId: string, approval: ProviderApprovalRequest) =>
      this.routeWorkerApproval(appSessionId, approval),
    holds: (appSessionId: string, approval: GateApproval) => {
      const worker = this.findWorker(appSessionId);
      // Claude Code is only made to ask about what it is known not to be allowed.
      return (
        worker &&
        (hostedMergeGate(approval, this.gateContext(worker)) !== undefined ||
          this.standingGate(worker, approval) !== 'none' ||
          this.evaluateWorkerApprovalRestriction(worker, approval).blocked)
      );
    },
  };

  /** Whether workers run their routine steps without the lead's yes. */
  private bypasses(projectId: string): boolean {
    return this.projects.find(projectId)?.autoApprove !== false;
  }

  private isRestricted(projectId: string): boolean {
    return (
      this.projects.activeRestrictions(projectId).length > 0 ||
      !!this.projects.unsavedRestrictionHold(projectId)
    );
  }

  private routeWorkerApproval(appSessionId: string, approval: ProviderApprovalRequest) {
    const worker = this.findWorker(appSessionId);
    if (!worker) return;
    const refusal = hostedMergeGate(approval, this.gateContext(worker));
    if (refusal) return refusal;
    const gate = this.gateOf(worker, approval);
    const record = this.projects.find(worker.projectId);
    if (isUnattended(record) && typeof gate === 'object' && gate.kind === 'outside-folders')
      return {
        kind: 'refuse' as const,
        detail: `Outside this Project's writable folders: ${gate.detail}. Use your worktree or an allowed folder.`,
      };
    if (!record || this.bypasses(record.id)) return gate;
    const merges =
      typeof gate === 'object' && gate.kind === 'merge-to-main'
        ? this.mergesOf(worker, approval)
        : undefined;
    if (gate !== 'none' && !merges?.length) return gate;
    // A step the user's own restriction forbids is never the lead's to allow.
    if (this.evaluateWorkerApprovalRestriction(worker, approval).blocked) return gate;
    const { lead } = record;
    const leadId = lead.appSessionId;
    if (!leadId)
      return {
        kind: 'refuse' as const,
        detail:
          'The Project lead is unavailable to review this step. Try again when the lead is back.',
      };
    const {
      projectId,
      taskId,
      worker: { assignmentId, id: workerId },
    } = worker;
    const generation = this.manager.chatGeneration(appSessionId);
    let owner = this.manager.chatGeneration(leadId);
    const model = this.sessions.get(leadId)?.modelId;
    const current = () => {
      const record = this.projects.find(projectId);
      const chat = this.sessions.get(leadId);
      const assigned = record?.tasks
        .find((task) => task.id === taskId)
        ?.workers.find((w) => w.id === workerId);
      // An idle lead can reopen for its wake. Once open, only that runtime can answer.
      owner ??= this.manager.chatGeneration(leadId);
      return (
        !this.closed &&
        record?.lead === lead &&
        record.archivedAt === undefined &&
        record.heldLead !== leadId &&
        chat?.appSessionId === leadId &&
        projectToolRole(chat) === 'lead' &&
        chat.modelId === model &&
        owner === this.manager.chatGeneration(leadId) &&
        leadId !== appSessionId &&
        approval.request.appSessionId === appSessionId &&
        !!assignmentId &&
        assigned?.assignmentId === assignmentId &&
        assigned.appSessionId === appSessionId &&
        (holdsPorts(assigned) || assigned.state === 'done') &&
        !!generation &&
        generation === this.manager.chatGeneration(appSessionId)
      );
    };
    const review: ProjectReview = (signal) =>
      reviewPermission({
        worker,
        leadId,
        approval,
        signal,
        ownsRequest: current,
        reviews: this.reviews,
        projects: this.projects,
        manager: this.manager,
        failed: this.failed,
        gate: () => this.gateOf(worker, approval),
        checkMerge: merges?.length ? () => this.mergesIntoOtherBranch(approval) : undefined,
        restrictionBlocked: () => this.evaluateWorkerApprovalRestriction(worker, approval).blocked,
        answered: (requestId) => {
          this.noteAnswer(appSessionId, requestId, 'lead');
        },
        kick: () => {
          this.queue.kick(projectId);
        },
      });
    return review;
  }

  private retireReviews(ended?: string) {
    for (const review of this.reviews.values())
      if (review.leadId === ended || review.appSessionId === ended || !review.current())
        review.cancel();
  }

  /** The gates every Project has, whatever the user has restricted. */
  private standingGate(worker: FoundWorker, approval: GateApproval): MemberGate {
    const gate = classifyApproval(approval, this.gateContext(worker));
    return gate === 'none' ? (this.memberFolders.gate(worker, approval) ?? 'none') : gate;
  }

  /** The one answer to whether a step a worker asks about runs by itself or is held, and by what. */
  private gateOf(worker: FoundWorker, approval: GateApproval): MemberGate {
    const gate = this.standingGate(worker, approval);
    if (gate !== 'none') return gate;
    const restriction = this.evaluateWorkerApprovalRestriction(worker, approval);
    return restriction.blocked ? restriction.gate : (restriction.hold ?? 'none');
  }

  private evaluateWorkerApprovalRestriction(
    worker: FoundWorker,
    approval: GateApproval,
  ):
    | { blocked: false; hold?: { kind: GateKind; detail: string } }
    | {
        blocked: true;
        gate: { kind: GateKind; detail: string };
        action: ControlledActionKind;
        reason: string;
      } {
    if (!this.isRestricted(worker.projectId)) return { blocked: false };
    const cats = approvalRestrictionCategories(approval, this.gateContext(worker));
    const { detail: asked, title } = approval.request;
    const detail = cats.detail ?? [asked, title].find(Boolean) ?? '';
    const action = actionKindFromCategories(cats);
    const unverified = cats.unverified === true;
    const evaluation = this.projects.evaluateAction(worker.projectId, {
      kind: action,
      taskId: worker.taskId,
      workerId: worker.worker.id,
      executionLocation: cats.touchesCloud ? 'cloud' : 'local',
      touchesNetwork: cats.touchesNetwork,
      touchesOutbound: cats.touchesOutbound,
      touchesDelete: cats.touchesDelete,
      touchesMerge: cats.touchesMerge,
      touchesPublish: cats.touchesPublish,
    });
    if (evaluation.allowed) {
      // "Don't merge yet" would otherwise stop every test run.
      return unverified && !this.bypasses(worker.projectId)
        ? {
            blocked: false,
            // The user decides: the command may reach past what was forbidden.
            hold: {
              kind: heldGateKind(this.projects.activeRestrictions(worker.projectId)),
              detail,
            },
          }
        : { blocked: false };
    }
    const gateKind: GateKind = cats.touchesPublish
      ? 'deploy'
      : cats.touchesMerge
        ? 'merge-to-main'
        : cats.touchesDelete
          ? 'delete'
          : 'send-outside';
    return {
      blocked: true,
      gate: { kind: gateKind, detail },
      action,
      reason: evaluation.reason ?? `Blocked worker command "${detail}" by active restriction.`,
    };
  }

  private gateContext({ worktree, branch, cwd }: FoundWorker) {
    return memberGateContext(worktree, branch, this.defaultBranches.get(cwd));
  }

  private readonly permissionAnswered = (
    request: PermissionRequest,
    outcome: PermissionOutcome,
  ) => {
    const worker = this.findWorker(request.appSessionId);
    if (!worker || outcome === 'cancel') return;
    // A gate answered in the worker's own chat reads as the gate it settles.
    const gate = this.projects
      .find(worker.projectId)
      ?.waiting.find(
        (item) =>
          item.kind === 'gate' &&
          'requestId' in item.step &&
          item.step.requestId === request.requestId,
      );
    const allow = gate ? 'Approve' : 'Allow once';
    const answer = isApprovalOutcome(outcome) ? allow : 'Deny';
    this.recordAnswer(worker.projectId, recordedPermissionPrompt(request, gate?.text), answer);
  };

  /**
   * Keeps the user's answer to a Project prompt in the lead's chat, where the
   * Project's conversation shows it. A lead that has not started yet has no
   * chat, so the answer goes into the chat of the lead it replaces.
   */
  recordAnswer(projectId: string, prompt: string, answer: string): void {
    // The Project chat reads this back (givenAnswers.ts); the two must stay in step.
    this.keepInLeadChat(projectId, `Asked: ${prompt}\nAnswered: ${answer}`);
  }

  /** A row the Project chat shows but the lead is not woken for. */
  keepInLeadChat(projectId: string, row: string): void {
    const record = this.projects.find(projectId);
    const lead = record?.lead.appSessionId ?? record?.earlierLeads?.at(-1)?.appSessionId;
    if (!lead) return;
    this.manager.appendStoredStatus(lead, row).catch((error: unknown) => {
      this.failed(
        projectId,
        `Could not keep your words in the lead's chat: ${errorMessage(error)}`,
      );
    });
  }

  private permissions(appSessionId: string) {
    const worker = this.findWorker(appSessionId);
    if (!worker || (!holdsPorts(worker.worker) && worker.worker.state !== 'done')) return [];
    const approvals = this.manager.projectInteractions.pendingApprovals(appSessionId);
    return approvals.map((approval) => {
      const { requestId, title, detail } = approval.request;
      const gate = this.gateOf(worker, approval);
      return {
        kind: 'permission' as const,
        requestId,
        summary: detail.trim() ? `${title}: ${detail.trim()}` : title,
        // A gate held this step when it asked. The worktree may be on another branch by now.
        gate: gate === 'none' ? ('unreadable' as const) : gate,
      };
    });
  }

  private routePermission(appSessionId: string, requested?: string): void {
    // A worker has one strip item. When it closes, surface the next live gate, not another lead wake.
    const permission = this.permissions(appSessionId).find(
      (item) => requested === undefined || item.requestId === requested,
    );
    if (!permission) return;
    const { gate, requestId } = permission;
    const worker = this.findWorker(appSessionId);
    if (!worker) return;
    const { projectId, taskId } = worker;
    void this.openPromptGate(projectId, taskId, worker.worker, requestId, gate);
  }

  private async openPromptGate(
    projectId: string,
    taskId: string,
    task: ProjectWorker,
    requestId: string,
    gate: Exclude<MemberGate, 'none'>,
  ): Promise<void> {
    const { appSessionId: appSessionId, assignmentId } = task;
    if (!appSessionId || !assignmentId) return;
    const interactions = this.manager.projectInteractions;
    const approval = interactions
      .pendingApprovals(appSessionId)
      .find(({ request }) => request.requestId === requestId);
    if (!approval) return;
    const pending = () =>
      this.currentAssignment(appSessionId, assignmentId, true) &&
      interactions.pendingApprovals(appSessionId).includes(approval);
    // Synchronous when nothing forbids the step, so a gate still opens at once.
    const forbidden = () => {
      const worker = this.findWorker(appSessionId);
      const restriction = worker && this.evaluateWorkerApprovalRestriction(worker, approval);
      return restriction?.blocked ? restriction : undefined;
    };
    const refuse = async (restriction: NonNullable<ReturnType<typeof forbidden>>) => {
      await this.projects.recordActionOutcome(projectId, {
        action: restriction.action,
        taskId,
        workerId: task.id,
        outcome: 'blocked',
        reason: restriction.reason,
      });
      if (pending()) await interactions.respondToApproval(appSessionId, requestId, 'refuse');
    };
    const early = forbidden();
    if (early) return refuse(early);
    const merge = gate !== 'unreadable' && gate.kind === 'merge-to-main';
    // A review that escalated to the user stays there even if the setting changes.
    const otherBranch =
      merge && !interactions.wasReviewed(appSessionId, requestId)
        ? this.mergesIntoOtherBranch(approval)
        : undefined;
    if (otherBranch) {
      const elsewhere = await otherBranch;
      // The user may have forbidden this while the pull request was being looked up.
      const late = forbidden();
      if (late) return refuse(late);
      if (elsewhere) {
        const worker = this.findWorker(appSessionId);
        const held = worker && this.evaluateWorkerApprovalRestriction(worker, approval);
        if (held && !held.blocked && !held.hold && pending()) {
          await interactions.respondToApproval(appSessionId, requestId, 'proceed_once');
          return;
        }
      }
    }
    for (let attempt = 0; pending(); attempt++) {
      try {
        await this.projects.openPromptGate(projectId, taskId, task, approval.request, gate);
        return;
      } catch (error) {
        if (!pending()) return;
        if (attempt === 2) {
          await interactions.respondToApproval(appSessionId, requestId, 'cancel');
          this.failed(projectId, `Could not open ${task.id}'s gate: ${String(error)}`);
          return;
        }
        await delay(25 * (attempt + 1));
      }
    }
  }

  /**
   * Whether a gate holds a step only for its merges into branches other than a
   * default one, such as the Project's integration branch, so it needs no user.
   * Undefined when there is nothing to look up, so every other gate opens at once.
   */
  private mergesIntoOtherBranch(approval: ProviderApprovalRequest): Promise<boolean> | undefined {
    const worker = this.findWorker(approval.request.appSessionId);
    const merges = worker && this.mergesOf(worker, approval);
    return merges?.length ? mergesElsewhere(this.gh, merges) : undefined;
  }

  /** The pull requests a step merges, when nothing else it does is held. */
  private mergesOf(worker: FoundWorker, approval: ProviderApprovalRequest) {
    if (this.memberFolders.gate(worker, approval)) return undefined;
    return approvalMerges(approval, this.gateContext(worker));
  }

  private wakeForWorkerPrompt(appSessionId: string, requestId: string, text: string): void {
    const worker = this.findWorker(appSessionId);
    if (!worker) return;
    const state = worker.worker.resumeState ?? worker.worker.state;
    if (state !== 'working' && state !== 'done') return;
    const { projectId, taskId } = worker;
    void this.projects
      .notifyWorkerPrompt(projectId, taskId, appSessionId, {
        requestId,
        text: `${taskId} (${worker.worker.id}) ${text}`,
        at: Date.now(),
      })
      .catch((error: unknown) => {
        console.error(
          `Could not wake the Project lead for ${taskId}'s request ${requestId}:`,
          error,
        );
      });
  }

  private settleWorkerPrompt(appSessionId: string, requestId: string, answered: boolean): void {
    if (this.reviews.get(requestId)?.appSessionId === appSessionId) return;
    const asked = this.questions.get(appSessionId);
    const wasQuestion = asked?.delete(requestId);
    if (asked?.size === 0) this.questions.delete(appSessionId);
    const worker = this.findWorker(appSessionId);
    if (answered && (worker || wasQuestion) && !this.answered.has(`${appSessionId}/${requestId}`))
      this.noteAnswer(appSessionId, requestId, 'user');
    this.retireWorkerPrompts(appSessionId, requestId);
    if (worker && !wasQuestion) this.routePermission(appSessionId);
  }

  private retireWorkerPrompts(appSessionId: string, requestId?: string): void {
    void Promise.all([
      this.projects.clearWorkerPromptWake(appSessionId, requestId),
      this.projects.clearWorkerGates(appSessionId, { requestId }),
    ]).catch((error: unknown) => {
      console.error(`Could not clear Project requests for ${appSessionId}:`, error);
    });
  }

  private async retainWorkerPorts(
    { projectId, taskId, workerId }: Extract<ProjectRole, { role: 'worker' }>,
    session: ProjectSessionRef,
  ): Promise<WorkerPortUse | undefined> {
    const activeProject = () => {
      const record = this.projects.find(projectId);
      return this.closed || record?.archivedAt !== undefined ? undefined : record;
    };
    const record = activeProject();
    if (!record) throw new Error('This Project is no longer active.');
    const key = workspaceKey(projectId, workerId);
    const fix = this.doneAutoFixes.get(key);
    if (fix?.appSessionId === session.id && this.portRanges.get(key)) {
      if (fix.session) throw new Error('This Auto-fix already has a worker session.');
      fix.session = session;
    } else if (!session.clientRef) {
      const task = record.tasks
        .find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.id === workerId);
      if (task?.appSessionId !== session.id)
        throw new Error('This Project worker is no longer active.');
      // Finished chats can open for history. Only a leased Auto-fix can take a turn.
      if (task.state === 'done' || task.state === 'stopped') return undefined;
      if ((task.resumeState ?? task.state) !== 'working')
        throw new Error('This Project worker is no longer active.');
      const saved = parsePortRange(task.ports);
      if (!saved) return undefined;
      if (!(await this.portRanges.reserve(key, saved)))
        throw new Error(`${taskId}'s saved port range is still leased by another worker.`);
      const current = activeProject()
        ?.tasks.find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.id === workerId);
      if (
        current?.appSessionId !== session.id ||
        current.assignmentId !== task.assignmentId ||
        (current.resumeState ?? current.state) !== 'working'
      ) {
        this.releaseUnusedPorts(projectId);
        throw new Error('This Project worker is no longer active.');
      }
    }
    const range = this.portRanges.get(key);
    if (!range) throw new Error(`${taskId} has no reserved port range.`);
    this.portUsers.set(key, (this.portUsers.get(key) ?? 0) + 1);
    let released = false;
    const launchRoot = this.sessions.launchCleanupRoot(session.clientRef);
    return {
      extraEnv: { ...portRangeEnv(range), ...cleanupResourceEnv(record, workerId, launchRoot) },
      release: () => {
        if (released) return;
        released = true;
        const count = this.portUsers.get(key);
        if (count && count > 1) this.portUsers.set(key, count - 1);
        else this.portUsers.delete(key);
        this.releaseUnusedPorts(projectId);
        this.promoteQueuedWorkers(projectId);
      },
    };
  }

  capacityChanged(): void {
    if (this.closed) return;
    for (const { id } of this.projects.list()) {
      this.queue.roomFreed(id);
      this.promoteQueuedWorkers(id, true);
    }
  }

  private promoteQueuedWorkers(projectId: string, capacityChanged = false): void {
    if (this.closed) return;
    const batch: PromotionBatch = this.promoting.get(projectId) ?? {
      active: new Set(),
      attempted: new Set(),
      capacity: 0,
    };
    if (capacityChanged) batch.capacity++;
    for (const workerId of this.projects.readyQueuedWorkers(projectId)) {
      if (batch.active.has(workerId)) continue;
      // Binding another worker also publishes a change. Do not retry a failed sibling on that write.
      if (!capacityChanged && batch.attempted.has(workerId)) continue;
      batch.attempted.add(workerId);
      batch.active.add(workerId);
      this.promoting.set(projectId, batch);
      void this.promoteWorker(projectId, workerId, batch).finally(() => {
        batch.active.delete(workerId);
        if (!batch.active.size) this.promoting.delete(projectId);
      });
    }
  }

  private async promoteWorker(
    projectId: string,
    workerId: string,
    batch: PromotionBatch,
  ): Promise<void> {
    let retryRefused = true;
    while (!this.closed && this.projects.readyQueuedWorkers(projectId).includes(workerId)) {
      const capacity = batch.capacity;
      const record = this.projects.leadRecord(projectId);
      const parent = record.tasks.find((t) => t.workers.some((w) => w.id === workerId));
      const task = parent?.workers.find((w) => w.id === workerId);
      if (!parent || !task?.queuedLaunch) return;
      const { id } = parent;
      const assignmentId = task.assignmentId;
      const { isCurrent, checkCurrent, start } = this.workerLaunchFence(projectId, id, task);
      let launch = task.queuedLaunch;
      try {
        const [plan, brief, offerings] = await Promise.all([
          this.projects.readPlan(projectId),
          this.projects.readBrief(projectId, id, workerId),
          this.desk.offerings(),
        ]);
        if (!isCurrent()) return;
        const parsedPlan = plan && parsePlan(plan.content);
        const spec = parsedPlan?.ok && parsedPlan.value.tasks.find((entry) => entry.id === id);
        const parsedBrief = brief && parseBrief(brief.content, id);
        if (!plan || !parsedPlan?.ok || !spec || !brief || !parsedBrief?.ok)
          throw new Error(`${id}'s queued brief or plan is missing or invalid.`);

        await this.projects.refreshAcceptance(projectId);
        if (!isCurrent()) return;
        await this.designs.revalidate(projectId);
        if (!isCurrent()) return;
        const latestRecord = this.projects.leadRecord(projectId);
        const tasks = latestRecord.tasks;
        if (isBlocked(tasks, spec, latestRecord.conditions)) return;
        this.projects.assertActionAllowed(projectId, {
          kind: 'start_agent',
          taskId: id,
          workerId,
          text: brief.content,
        });
        let info = await this.harness(launch.harness, launch.profile);
        if (!isCurrent()) return;
        const queued = offerings.find(
          ({ harness, model, profile }) =>
            harness === launch.harness && model.id === launch.model && profile === launch.profile,
        );
        let route: WorkerRoute | undefined;
        if (queued && queued.allowance.band !== 'unknown')
          info = { ...info, overLimit: queued.allowance.spent };
        if (info.overLimit) {
          const settings = await this.projects.dispatch.read(offerings);
          if (!isCurrent()) return;
          const placed = recoveryRoute(
            latestRecord,
            { plan: parsedPlan.value, spec, worker: task, settings, offerings },
            'allowance',
            this.projects.modelsLastUsed(),
          );
          if (!placed) {
            const resetsAt = queued?.allowance.resetsAt ?? info.resetAt;
            await this.projects.releaseWorker(projectId, workerId, 'stopped', task, {
              onRelease: (record) =>
                queuedStopRecord(record, {
                  taskId: id,
                  worker: task,
                  resetsAt,
                  settings,
                  offerings,
                  plan: parsedPlan.value,
                  spec,
                }),
              checkCurrent,
            });
            return;
          }
          const { chosen, level } = placed;
          route = placed.route;
          launch = {
            harness: chosen.harness,
            model: chosen.model.id,
            profile: chosen.profile,
            effort: levelEffort(level, chosen.model),
            moved: 'automatic',
            restart: launch.restart,
          };
          info = await this.harness(launch.harness, launch.profile);
          if (!isCurrent()) return;
          info = { ...info, overLimit: chosen.allowance.spent };
        }
        checkReview(tasks, parsedPlan.value, spec, {
          ...task,
          harness: launch.harness,
          modelId: launch.model,
        });
        workerModel(launch.harness, info, launch.model);
        workerEffort(info, launch.model, launch.effort, launch.ultracode);
        const launched = await launchWorker(this.projects, projectId, start, {
          settings: {
            ...launch,
            taskId: id,
            workerId,
            label: task.label,
            queue: false,
            actionText: brief.content,
            benchmark: workerLaunchBenchmark(
              spec.title,
              parsedBrief.value.fields['may touch'],
              spec.assumptions,
              spec.dependsOn,
            ),
          },
          route,
          previous: task,
          planVersion: plan.version,
          baseVersion: brief.version,
          brief: parsedBrief.value,
          checkCurrent,
        });
        if (launched || (!retryRefused && batch.capacity === capacity)) return;
        // Retry one refusal even if no capacity signal arrived during admission.
        retryRefused = false;
      } catch (error) {
        if (!isCurrent()) return;
        this.failed(projectId, `Could not start queued worker ${id}: ${String(error)}`);
        const reason = errorMessage(error);
        const failReason = `Could not start after waiting in the queue: ${reason}`;
        this.benchmarks.noteWorkerFailure(projectId, id, workerId, assignmentId, failReason);
        await this.projects.releaseWorker(projectId, workerId, 'paused', task, {
          pauseReason: failReason,
        });
        const paused = this.pausedWorker(projectId, id, workerId);
        if (!isCurrent() || paused?.assignmentId !== assignmentId) return;
        await this.projects.queueWake(projectId, {
          kind: 'report',
          text: `${id} (${workerId}, ${task.label}, ${names[task.harness]}) waited in the queue and could not start: ${reason}\nIt is paused. Start it again with start_agent once that is settled, or tell the user.`,
        });
        return;
      }
    }
  }

  private async pauseStaleWorker(projectId: string, task: ProjectWorker) {
    if (this.closed || !task.appSessionId || (task.resumeState ?? task.state) !== 'working') return;
    const summary = this.sessions.get(task.appSessionId);
    if (summary?.provider === 'codex' && summary.projectTools !== projectToolSet('worker'))
      await this.projects.releaseWorker(projectId, task.id, 'paused', task, {
        pauseReason: 'The previous Codex chat could not reopen as a Project worker.',
      });
  }

  async serve(session: ProjectSessionRef) {
    const caller =
      (session.clientRef ? this.sessions.launchRole(session.clientRef) : undefined) ??
      roleByMembership(
        this.projects.list().flatMap(({ id }) => this.projects.find(id) ?? []),
        session.id,
      );
    if (!caller) return;
    let server;
    switch (caller.role) {
      case 'lead':
        server = createProjectMcpServer(
          caller,
          this.projects,
          this.leadToolPort(caller.projectId, session),
          this.pullRequests,
        );
        break;
      case 'worker':
        if (!session.clientRef) {
          const worker = this.findWorker(session.id);
          if (worker) await this.pauseStaleWorker(worker.projectId, worker.worker);
        }
        server = createProjectMcpServer(
          caller,
          this.projects,
          this.workerToolPort(caller, session),
        );
        break;
      case 'rescue':
        server = createProjectMcpServer(
          caller,
          this.projects,
          this.rescueToolPort(caller, session),
        );
        break;
    }
    return {
      caller,
      server,
      ...(caller.role === 'worker'
        ? { retainWorkerPorts: () => this.retainWorkerPorts(caller, session) }
        : {}),
    };
  }

  private workerToolPort(
    { projectId, taskId, workerId }: Extract<ProjectRole, { role: 'worker' }>,
    session: ProjectSessionRef,
  ): WorkerToolPort {
    const readAttempt = () => {
      const appSessionId = session.id;
      const task = this.projects
        .find(projectId)
        ?.tasks.find((entry) => entry.id === taskId)
        ?.workers.find((w) => w.id === workerId);
      const harness = this.sessions.get(appSessionId)?.provider;
      if (task?.appSessionId === appSessionId && task.assignmentId && harness)
        return { appSessionId, assignmentId: task.assignmentId, harness };
      return undefined;
    };
    // A new chat gets its assignment before its first turn, after its server is built.
    const opening = !session.id;
    let attempt = opening ? undefined : readAttempt();
    return {
      library: this.library,
      prWatch: this.prWatch,
      hasActiveAutoFix: () => {
        const run = this.doneAutoFixes.get(workspaceKey(projectId, workerId));
        return run?.session === session && run.appSessionId === session.id && session.isCurrent();
      },
      currentAttempt: () => {
        if (!session.isCurrent()) return undefined;
        if (opening) attempt ??= readAttempt();
        if (!attempt) return undefined;
        const live = this.sessions.get(attempt.appSessionId);
        return { ...attempt, ...(live ? { modelId: live.modelId ?? null } : {}) };
      },
      finished: ({ appSessionId, assignmentId }) => {
        // Let the report handler return before closing its own MCP server.
        setImmediate(() => {
          const worker = this.findWorker(appSessionId)?.worker;
          if (this.closed || worker?.assignmentId !== assignmentId) return;
          const close =
            worker.state === 'done'
              ? this.manager.retireSession(appSessionId)
              : this.manager.handle({ type: 'session.close', appSessionId });
          void close.catch((error: unknown) => {
            this.failed(projectId, `Could not close ${workerId}: ${String(error)}`);
            this.promoteQueuedWorkers(projectId);
          });
        });
      },
      beginLeadContact: ({ appSessionId, assignmentId }) => {
        if (!appSessionId) return;
        const turn = this.workerTurns.get(appSessionId);
        if (!turn || turn.assignmentId !== assignmentId) return;
        return this.beginTurnAction(appSessionId, turn);
      },
    };
  }

  /**
   * Immediately freezes and persists any restriction from an open-chat user submission,
   * decoupled from chat delivery/wake queues so same-turn checks see it at once.
   */
  onUserMessageSubmitted(appSessionId: string, text: string, messageId?: string): void {
    const projectId = this.ledBy(appSessionId);
    if (!projectId || this.projects.find(projectId)?.archivedAt !== undefined) return;
    const beforeRev = this.projects.effectiveRuleRevision(projectId);
    const savePromise = this.projects
      .ingestTrustedUserMessage(projectId, {
        text,
        source: 'session.send',
        messageId,
      })
      .then(async (result) => {
        if (result.addedRestrictions.length > 0 && result.ruleRevision > beforeRev) {
          const record = this.projects.find(projectId);
          for (const task of record?.tasks ?? []) {
            for (const worker of task.workers) {
              if ((worker.resumeState ?? worker.state) === 'working' && worker.appSessionId) {
                await this.projects.recordActionOutcome(projectId, {
                  action: 'running_worker',
                  taskId: task.id,
                  workerId: worker.id,
                  outcome: 'unconfirmed-stop',
                  reason: `Worker ${worker.id} was already running when ruleRevision ${String(result.ruleRevision)} took effect; stop not yet confirmed.`,
                });
              }
            }
          }
        }
      })
      .catch((error: unknown) => {
        this.failed(projectId, errorMessage(error));
      });
    const tracked = savePromise.finally(() => {
      this.pendingRestrictionSaves.delete(tracked);
    });
    this.pendingRestrictionSaves.add(tracked);
  }

  /** Awaits all currently queued trusted-restriction persistence writes (useful for reconciliation & tests). */
  async flushRestrictionSaves(): Promise<void> {
    while (this.pendingRestrictionSaves.size > 0) {
      await Promise.all([...this.pendingRestrictionSaves]);
    }
  }

  notifyCompaction(appSessionId: string, completionId?: string) {
    return this.leadContinuity.notifyCompaction(appSessionId, completionId);
  }

  /**
   * Checks whether the bound lead's session disappeared, its transcript file vanished on disk,
   * or its providerSessionId rotated silently (lost compaction notification).
   */
  async checkLeadSessionHealth(
    projectId: string,
    options: { verifyDiskFile?: boolean } = {},
  ): Promise<'ok' | 'session-file-lost' | 'lost-notification'> {
    const record = this.projects.find(projectId);
    const appSessionId = record?.lead.appSessionId;
    if (!record || !appSessionId || record.archivedAt !== undefined) return 'ok';
    const summary = this.sessions.get(appSessionId);
    if (!summary) {
      if (record.leadDelivery || this.observedLeadProviderSessions.has(projectId)) {
        await this.projects.invalidateLeadDelivery(projectId, 'session-file-lost');
        this.observedLeadProviderSessions.delete(projectId);
        return 'session-file-lost';
      }
      return 'ok';
    }
    if (options.verifyDiskFile && summary.provider === 'droid' && summary.providerSessionId) {
      const file = sessionFilePath(summary.providerSessionId);
      const exists = file
        ? await stat(file).then(
            (info) => info.isFile(),
            () => false,
          )
        : false;
      if (!exists) {
        await this.projects.invalidateLeadDelivery(projectId, 'session-file-lost');
        return 'session-file-lost';
      }
    }
    const previous = this.observedLeadProviderSessions.get(projectId);
    this.observedLeadProviderSessions.set(projectId, {
      appSessionId,
      providerSessionId: summary.providerSessionId,
    });
    if (
      previous &&
      previous.appSessionId === appSessionId &&
      previous.providerSessionId &&
      summary.providerSessionId &&
      previous.providerSessionId !== summary.providerSessionId
    ) {
      await this.projects.invalidateLeadDelivery(projectId, 'lost-notification');
      return 'lost-notification';
    }
    return 'ok';
  }

  private noteLeadBinding(projectId: string, fallback?: string) {
    const appSessionId = this.projects.find(projectId)?.lead.appSessionId ?? fallback;
    if (appSessionId)
      this.observedLeadProviderSessions.set(projectId, {
        appSessionId,
        providerSessionId: this.sessions.get(appSessionId)?.providerSessionId,
      });
    return appSessionId;
  }

  /**
   * Explicitly builds and delivers the required recovery or incremental state packet to the lead.
   * When `autoConfirmOnAccept` is false, the caller must confirm the exact 6-tuple via `projects.confirmLeadDelivery`.
   */
  async deliverRecoveryState(
    projectId: string,
    options: {
      maxBytes?: number;
      autoConfirmOnAccept?: boolean;
      isCurrent?: () => boolean;
      pendingUserMessages?: readonly { id: string; text: string; at: number }[];
    } = {},
  ): Promise<{ packet: LeadStatePacket; receipt: AutomationDeliveryReceipt; confirmed: boolean }> {
    await this.checkLeadSessionHealth(projectId);
    const record = this.projects.leadRecord(projectId);
    const packet = await this.projects.prepareLeadDeliveryPacket(projectId, {
      recipientAppSessionId: record.lead.appSessionId,
      maxBytes: options.maxBytes,
      pendingUserMessages: options.pendingUserMessages,
    });
    if (!packet.fitsHardRestrictions || !packet.fitsRequiredState) {
      return {
        packet,
        receipt: {
          status: 'unavailable',
          error: packet.rejectionReason ?? 'Required project state exceeds packet budget.',
        },
        confirmed: false,
      };
    }
    const receipt = await this.wakeLead(
      projectId,
      record.lead,
      privateState(packet.text),
      options.isCurrent ?? (() => this.isActive(projectId)),
      false,
      false,
    );
    const boundId = this.noteLeadBinding(projectId);
    let confirmed = false;
    if (options.autoConfirmOnAccept !== false && receipt.status === 'accepted' && boundId) {
      const confirmation = await this.projects.confirmLeadDelivery(projectId, {
        ...packet.confirmationKey,
        recipientAppSessionId: boundId,
      });
      confirmed = confirmation.accepted;
    }
    return { packet, receipt, confirmed };
  }

  /**
   * Attaches the full required state packet to an open-chat user turn when the Project lead
   * is unconfirmed (e.g. after compaction or cold-start) or uses an unreliable compaction signal,
   * and confirms delivery once the turn actually reaches the lead chat.
   */
  prepareLeadUserTurn(appSessionId: string, text: string, messageId: string) {
    const projectId = this.ledBy(appSessionId);
    if (!projectId || this.projects.find(projectId)?.archivedAt !== undefined) return undefined;
    return this.prepareLeadRecovery(projectId, appSessionId, text, messageId);
  }

  private async prepareLeadRecovery(
    projectId: string,
    appSessionId: string,
    text: string,
    messageId: string,
  ) {
    await this.flushRestrictionSaves();
    await this.checkLeadSessionHealth(projectId);
    const check = this.projects.isLeadStateConfirmed(projectId, appSessionId);
    const deliveryState = this.projects.leadDeliveryState(projectId);
    const needsPacket =
      !check.confirmed ||
      deliveryState?.signalReliability === 'unreliable' ||
      (deliveryState === undefined && this.projects.activeRestrictions(projectId).length > 0);
    if (!needsPacket) return undefined;
    const packet = await this.projects.prepareLeadDeliveryPacket(projectId, {
      recipientAppSessionId: appSessionId,
      messageId,
      pendingUserMessages: [{ id: messageId, text, at: Date.now() }],
    });
    return {
      packetText: packet.text,
      confirmDelivery: async () => {
        if (!packet.fitsHardRestrictions || !packet.fitsRequiredState) return;
        const boundId = this.noteLeadBinding(projectId, appSessionId) ?? appSessionId;
        await this.projects.confirmLeadDelivery(projectId, {
          ...packet.confirmationKey,
          recipientAppSessionId: boundId,
        });
      },
    };
  }

  /** What the user types to the lead are their words too, as a wake's messages are. */
  heardUser(appSessionId: string, text: string, messageId?: string): void {
    const projectId = this.ledBy(appSessionId);
    if (!projectId || this.projects.find(projectId)?.archivedAt !== undefined) return;
    const id = messageId ?? randomUUID();
    this.onUserMessageSubmitted(appSessionId, text, id);
    const wake = this.wakes.get(projectId) ?? { messages: [], fromUser: true, posted: 0 };
    if (wake.messages.some((entry) => entry.id === id)) return;
    this.wakes.set(projectId, {
      ...wake,
      fromUser: true,
      messages: [...wake.messages, { id, text }],
    });
  }

  /** A completed checkout can still receive PR feedback, but never a manual turn. */
  autoFixTarget(appSessionId: string) {
    const project = this.projects.projectForSession(appSessionId);
    const record = project && this.projects.find(project.id);
    if (!record || this.closed || record.archivedAt !== undefined) return;
    if (record.lead.appSessionId === appSessionId)
      return { role: 'lead', projectId: record.id } as const;
    const worker = workersOf(record.tasks).find((w) => w.appSessionId === appSessionId);
    if (!worker || worker.pendingStart !== undefined) return;
    const working = worker.state === 'working' && (worker.resumeState ?? 'working') === 'working';
    const waiting = worker.state === 'waiting on you' && worker.resumeState === 'working';
    const done = worker.state === 'done' && worker.resumeState === undefined;
    if (!working && !waiting && !done) return;
    return {
      role: 'worker',
      projectId: record.id,
      workerId: worker.id,
      assignmentId: worker.assignmentId,
      done,
      waiting,
    } as const;
  }

  private checkAutoFixAllowed(
    projectId: string,
    prompt: string,
    workerId?: string,
  ): { allowed: true } | { allowed: false; reason: string } {
    if (
      this.projects.activeRestrictions(projectId).length === 0 &&
      !this.projects.unsavedRestrictionHold(projectId)
    ) {
      return { allowed: true };
    }
    const evaluation = this.projects.evaluateAction(projectId, {
      kind: 'outbound_send',
      ...(workerId ? { workerId } : {}),
      touchesOutbound: true,
      touchesNetwork: true,
      text: prompt,
    });
    if (evaluation.allowed) return { allowed: true };
    return {
      allowed: false,
      reason: evaluation.reason ?? 'Auto-fix blocked by active Project restriction.',
    };
  }

  async autoFix(
    appSessionId: string,
    prompt: string,
    current: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const role = this.autoFixTarget(appSessionId);
    if (!role || !current()) return { status: 'cancelled' };
    const autoFixCheck = this.checkAutoFixAllowed(
      role.projectId,
      prompt,
      role.role === 'worker' ? role.workerId : undefined,
    );
    if (!autoFixCheck.allowed) {
      await this.projects.recordActionOutcome(role.projectId, {
        action: 'auto_fix',
        ...(role.role === 'worker' ? { workerId: role.workerId } : {}),
        outcome: 'blocked',
        reason: autoFixCheck.reason,
      });
      return { status: 'unavailable', error: autoFixCheck.reason };
    }
    if (role.role === 'lead') {
      const prior = this.sessions.get(appSessionId);
      if (!prior || (prior.provider === 'codex' && prior.projectTools !== projectToolSet('lead')))
        return { status: 'unavailable', error: 'Open the Project lead to refresh its tools.' };
      return this.queue.autoFix(role.projectId, appSessionId, prompt, current);
    }
    if (role.waiting) return { status: 'busy', retryOn: 'target' };
    const isCurrent = () => {
      const target = this.autoFixTarget(appSessionId);
      return (
        current() &&
        target?.role === 'worker' &&
        !target.waiting &&
        target.projectId === role.projectId &&
        target.assignmentId === role.assignmentId &&
        target.workerId === role.workerId &&
        target.done === role.done
      );
    };
    if (!role.done)
      return this.sessions.deliver(appSessionId, prompt, isCurrent, { autoFix: true });
    return this.runDoneAutoFix(role, appSessionId, prompt, isCurrent);
  }

  private async runDoneAutoFix(
    { projectId, workerId }: { projectId: string; workerId: string },
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const key = workspaceKey(projectId, workerId);
    const release = await this.projects.reserveAutoFix(projectId, appSessionId, isCurrent);
    if (release === 'cancelled') return { status: 'cancelled' };
    if (release === 'busy') return { status: 'busy', retryOn: 'capacity' };
    const run: { appSessionId: string; session?: ProjectSessionRef } = { appSessionId };
    this.doneAutoFixes.set(key, run);
    const unbound = () => this.sessions.isLive(appSessionId) && !run.session?.isCurrent();
    let historyGeneration: object | undefined;
    // Delivery may join a history resume that already spawned without the lease.
    const canDeliver = () => {
      if (!isCurrent()) return false;
      if (!unbound()) return true;
      historyGeneration ??= this.manager.chatGeneration(appSessionId);
      return false;
    };
    const finish = async () => {
      if (this.doneAutoFixes.get(key) !== run) return;
      try {
        const idleHistory =
          historyGeneration &&
          this.manager.chatGeneration(appSessionId) === historyGeneration &&
          !this.sessions.get(appSessionId)?.streaming;
        if (run.session?.isCurrent() || idleHistory) await this.manager.retireSession(appSessionId);
      } catch (error) {
        this.failed(projectId, `Could not close ${workerId}: ${String(error)}`);
      } finally {
        this.doneAutoFixes.delete(key);
        release();
        this.releaseUnusedPorts(projectId);
        this.promoteQueuedWorkers(projectId);
      }
    };
    let accepted = false;
    try {
      if (!isCurrent()) return { status: 'cancelled' };
      if (this.portUsers.has(key) || this.startingWorkers.has(key))
        return { status: 'busy', retryOn: 'capacity' };
      await this.portRanges.allocate(key);
      if (!isCurrent()) return { status: 'cancelled' };
      // An idle history view has no worker environment. Resume it with this turn's lease.
      if (unbound()) {
        if (this.sessions.get(appSessionId)?.streaming)
          return { status: 'busy', retryOn: 'target' };
        await this.manager.retireSession(appSessionId);
        if (!isCurrent()) return { status: 'cancelled' };
      }
      const recheck = this.checkAutoFixAllowed(projectId, prompt, workerId);
      if (!recheck.allowed) {
        await this.projects.recordActionOutcome(projectId, {
          action: 'auto_fix',
          workerId,
          outcome: 'blocked',
          reason: recheck.reason,
        });
        return { status: 'unavailable', error: recheck.reason };
      }
      const receipt = await this.sessions.deliver(appSessionId, prompt, canDeliver, {
        autoFix: true,
      });
      if (receipt.status === 'cancelled' && isCurrent() && historyGeneration)
        return { status: 'busy', retryOn: 'target' };
      if (receipt.status !== 'accepted') return receipt;
      accepted = true;
      // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise
      return { ...receipt, settled: receipt.settled.finally(finish) };
    } finally {
      if (!accepted) await finish();
    }
  }
  private ledBy(appSessionId: string): string | undefined {
    return this.projects
      .list()
      .find(({ id }) => this.projects.find(id)?.lead.appSessionId === appSessionId)?.id;
  }

  /**
   * Whether a turn the last run cut off may carry on. A worker that asked a
   * question, whose start was never settled or whose run ended waits instead,
   * and a rescue does not outlive the app.
   */
  mayContinue(appSessionId: string, projectTools?: ProjectToolSet): Promise<boolean> {
    const worker = this.findWorker(appSessionId)?.worker;
    if (worker)
      return Promise.resolve(
        worker.state === 'working' &&
          !worker.pendingStart &&
          !worker.pendingQuestion &&
          !worker.failure,
      );
    const led = this.ledBy(appSessionId);
    if (led)
      return Promise.resolve(
        this.isActive(led) && !this.projects.find(led)?.inbox.some(({ dispatch }) => dispatch),
      );
    return Promise.resolve(!projectToolRole({ projectTools }));
  }

  refusedTurn(appSessionId: string, projectTools: ProjectToolSet): string | undefined {
    const worker = this.findWorker(appSessionId)?.worker;
    if (!worker)
      return projectToolRole({ projectTools }) === 'worker'
        ? 'This Project worker is no longer active.'
        : undefined;
    if (worker.pendingStart !== undefined)
      return `${worker.id} is still starting. Wait for its start check to settle.`;
    if (worker.failure) return `${worker.id} stopped and is being recovered.`;
    if ((worker.resumeState ?? worker.state) === 'working') return undefined;
    if (worker.state === 'paused')
      return `${worker.id} is paused. Use the failure card to resume or move it, or ask the lead to restart it.`;
    if (worker.state === 'queued') return `${worker.id} is queued and has not started yet.`;
    return `${worker.id} has finished. Ask the lead to start a new worker.`;
  }

  async continueWorker(projectId: string, workerId: string): Promise<void> {
    const record = this.projects.leadRecord(projectId);
    const task = record.tasks.find(({ workers }) => workers.some(({ id }) => id === workerId));
    const worker = task?.workers.find(({ id }) => id === workerId);
    if (!task || worker?.state !== 'paused' || worker.pendingStart || !this.isActive(projectId))
      throw new Error('This worker is no longer available to continue.');
    if (task.rescue)
      throw new Error('A rescue is still writing the handoff. Try again once it reports.');
    if (worker.queuedLaunch) {
      await this.projects.requeuePausedWorker(projectId, worker);
      this.promoteQueuedWorkers(projectId, true);
      return;
    }
    if (!worker.worktree || !worker.modelId)
      throw new Error('This task needs the lead to start it again.');
    const launch = this.sameLaunch(worker, worker.appSessionId, worker.modelId);
    const info = await this.harness(launch.harness, launch.profile);
    if (!this.isActive(projectId) || this.pausedWorker(projectId, task.id, workerId) !== worker)
      throw new Error('This worker changed. Try again from its current state.');
    workerModel(launch.harness, info, launch.model);
    const started = await this.relaunchWorker(projectId, task.id, worker, launch);
    if (!started) throw new Error('The worker could not continue. Try again.');
    if (!this.isActive(projectId)) return;
    const failure = record.waiting.find(
      (item) => item.kind === 'failure' && item.taskId === task.id && item.workerId === workerId,
    );
    if (failure) await this.projects.settleWaiting(projectId, failure.id);
  }

  /** What a stopped worker ran on, to start it again the same way. */
  private sameLaunch({ harness }: ProjectWorker, appSessionId: string | undefined, model: string) {
    const session = appSessionId ? this.sessions.get(appSessionId) : undefined;
    return {
      harness,
      model,
      profile: session?.droidProfile,
      effort: session?.reasoningEffort,
      ultracode: session?.ultracode,
    };
  }

  /** A failure's reset came: the worker it stopped carries on, on the same harness. A held lead was released with the wake. */
  resume(projectId: string, appSessionId: string): void {
    const found = this.findWorker(appSessionId);
    if (found?.projectId !== projectId) return;
    const { taskId, taskTitle, worker } = found;
    const { assignmentId, modelId } = worker;
    const paused = worker.state === 'paused';
    let resumed: Promise<unknown>;
    if (paused && modelId)
      resumed = this.relaunchWorker(
        projectId,
        taskId,
        worker,
        this.sameLaunch(worker, appSessionId, modelId),
      );
    else if (assignmentId && this.currentAssignment(appSessionId, assignmentId))
      resumed = this.messageWorker(
        appSessionId,
        'From DROIDEX, not the user:\n\nThe usage limit has reset. Carry on from where you stopped.',
        () => this.currentAssignment(appSessionId, assignmentId),
      );
    else return;
    const notContinued = (error: unknown) => {
      this.failed(
        projectId,
        `Could not continue ${taskId} after its reset: ${errorMessage(error)}`,
      );
    };
    void resumed
      .catch((error: unknown) => {
        notContinued(error);
        return undefined;
      })
      .then(async (continued) => {
        if (continued) return;
        // The reset is not lost: a paused worker waits for the user's tap, a busy one is tried again shortly.
        if (paused) {
          const current = !(await this.handoffStale(projectId, taskId, worker));
          const summary = `${names[worker.harness]}'s limit reset, but the worker could not continue on it.`;
          await this.offerMove(
            projectId,
            taskId,
            worker,
            { harness: worker.harness, summary },
            current,
          );
        } else {
          const taskName = taskTitle ? `${taskTitle} (${taskId})` : taskId;
          const title = worker.title ?? taskTitle;
          const workerName = title ? `${title} (${worker.id})` : worker.id;
          await this.projects.setWake(
            projectId,
            {
              kind: 'time',
              at: Date.now() + RESUME_RETRY_MS,
              note: `${taskName}: DROIDEX tries again to continue ${workerName} after its reset.`,
              resumes: appSessionId,
            },
            undefined,
            true,
          );
        }
      })
      .catch(notContinued);
  }

  delivered(wakes: readonly LeadWake[], receipt: AutomationDeliveryReceipt): void {
    if (receipt.status === 'busy') return;
    for (const { nativeRequest } of wakes) {
      if (!nativeRequest) continue;
      const review = this.reviews.get(nativeRequest.requestId);
      if (review?.appSessionId !== nativeRequest.appSessionId) continue;
      // A turn that ended without answering cannot leave a permission behind.
      if (receipt.status === 'accepted') void receipt.settled.then(review.cancel, review.cancel);
      else review.cancel();
    }
  }

  async deliver(
    projectId: string,
    prompt: string,
    isCurrent: () => boolean,
    autoFix = false,
    wakes?: readonly LeadWake[],
  ): Promise<AutomationDeliveryReceipt> {
    await this.checkLeadSessionHealth(projectId);
    const record = this.projects.leadRecord(projectId);
    const messages = (wakes ?? record.inbox).filter(
      (wake) => wake.kind === 'message' && !wake.dispatch,
    );
    const needsTrackedPacket =
      !autoFix &&
      (this.projects.leadDeliveryState(projectId) !== undefined ||
        this.projects.activeRestrictions(projectId).length > 0 ||
        this.projects.userDecisions(projectId).length > 0);
    let packet: LeadStatePacket | undefined;
    const actions: string[] = [];
    for (const { nativeRequest } of wakes ?? []) {
      const review = nativeRequest && this.reviews.get(nativeRequest.requestId);
      if (review?.current() && review.action) actions.push(review.action());
      if (actions.length === 4) break;
    }
    const typed = wakes?.[0]?.chatInput && wakes[0];
    if (typed) prompt = typed.text;
    const state = [];
    if (actions.length)
      state.push(`[DROIDEX PROJECT STATE · Untrusted permission requests]\n${actions.join('\n')}`);
    if (isUnattended(record)) state.push('[DROIDEX PROJECT STATE · Unattended mode is on]');
    if (needsTrackedPacket) {
      packet = await this.projects.prepareLeadDeliveryPacket(projectId, {
        recipientAppSessionId: record.lead.appSessionId,
        excludeInboxWakes: true,
        deliveredWakeIds: wakes?.map(({ id }) => id) ?? [],
      });
      if (!packet.fitsHardRestrictions || !packet.fitsRequiredState) {
        return {
          status: 'unavailable',
          error: packet.rejectionReason ?? 'Required project state exceeds packet budget.',
        };
      }
      state.push(packet.text);
    }
    const internal = state.map(privateState);
    // File blocks are addressed from the end of the composer text.
    const promptToSend = (typed ? [...internal, prompt] : [prompt, ...internal]).join('\n\n');
    // Permission reviews and memory tidy-ups are DROIDEX's upkeep, with nothing for the user.
    const quiet =
      !!wakes?.length &&
      wakes.every(
        ({ text, nativeRequest }) =>
          text.startsWith(TIDY_HEADING) ||
          (nativeRequest &&
            this.reviews.get(nativeRequest.requestId)?.appSessionId === nativeRequest.appSessionId),
      );
    this.benchmarks.noteLeadDeliver(projectId, wakes, autoFix);
    const receipt = await this.wakeLead(
      projectId,
      record.lead,
      promptToSend,
      isCurrent,
      autoFix,
      quiet,
      wakes,
    );
    const boundId = this.noteLeadBinding(projectId);
    this.benchmarks.noteLeadDeliverResult(projectId, receipt);
    if (receipt.status === 'unknown' && boundId && record.lead.appSessionId === boundId)
      await this.manager.appendStoredStatus(boundId, receipt.error).catch((error: unknown) => {
        this.failed(projectId, errorMessage(error));
      });
    if (packet && receipt.status === 'accepted' && boundId) {
      const key = { ...packet.confirmationKey, recipientAppSessionId: boundId };
      if (wakes) this.projects.stageLeadDeliveryConfirmation(projectId, key);
      else await this.projects.confirmLeadDelivery(projectId, key);
    }
    // A lead that may have taken the wake may quote its messages. A wake of
    // reports alone keeps the user's last words, typed in its chat or queued.
    if (receipt.status === 'accepted' || receipt.status === 'unknown')
      this.wakes.set(projectId, {
        messages: messages.length
          ? messages.map(({ id, text: words }) => ({ id, text: words }))
          : (this.wakes.get(projectId)?.messages ?? []),
        fromUser: messages.length > 0,
        posted: 0,
      });
    return receipt;
  }

  private leadGeneration(projectId: string) {
    return this.leads.get(projectId)?.generation ?? 0;
  }

  /** Opens the lead with the wake as its first prompt when it has no chat yet. */
  private async wakeLead(
    projectId: string,
    lead: ProjectLead,
    text: string,
    isCurrent: () => boolean,
    autoFix: boolean,
    quiet: boolean,
    wakes?: readonly LeadWake[],
  ): Promise<AutomationDeliveryReceipt> {
    // The wake belongs to the lead chosen now: a lead replaced meanwhile must not take it.
    let owner = lead.appSessionId;
    const generation = this.leadGeneration(projectId);
    const ownsWake = () => {
      const selected = this.projects.find(projectId)?.lead;
      return (
        isCurrent() &&
        this.leadGeneration(projectId) === generation &&
        selected?.provider === lead.provider &&
        selected.appSessionId === owner &&
        // A lead's chat may move to another model; a new chat opens on the one picked.
        (owner !== undefined || selected.modelId === lead.modelId)
      );
    };
    const prior = owner ? this.sessions.get(owner) : undefined;
    if (
      owner &&
      prior &&
      (prior.provider !== 'codex' || prior.projectTools === projectToolSet('lead'))
    ) {
      const chatInput = wakes?.[0]?.chatInput;
      const attachments = chatInput && this.manager.resolveLeadAttachments?.(chatInput.attachments);
      if (attachments && !attachments.ok)
        return { status: 'unavailable', error: attachments.message };
      return this.sessions.deliver(owner, text, ownsWake, {
        wakingProjectLead: true,
        autoFix,
        ...(quiet && { permissionReview: true }),
        ...(wakes?.length &&
          this.leadContinuity.leadWakeReceipt(projectId, owner, wakes, ownsWake)),
        ...(chatInput && {
          mentions: chatInput.mentions,
          fileBlocks: chatInput.fileBlock && [chatInput.fileBlock],
          steerId: chatInput.steerId,
          attachments: attachments?.attachments,
        }),
      });
    }
    if (autoFix) return { status: 'cancelled' };
    const { text: memory } = await readProjectStart(this.projects, projectId, 'lead', {
      isCurrent: ownsWake,
    });
    if (!ownsWake()) return { status: 'cancelled' };
    // A replacement can open the plan and lead state when it needs them.
    const restarting = !owner && this.restartedLeads.has(projectId);
    text = `${privateState(`[DROIDEX PROJECT STATE (START)]\n${memory}`)}\n\n${text}`;
    const modelId =
      lead.modelId ??
      modelChoice(
        (await this.sessions.catalog()).find((entry) => entry.provider === lead.provider),
        true,
      ).defaultModel;
    if (!ownsWake()) return { status: 'cancelled' };
    const record = this.projects.leadRecord(projectId);
    const opened = await this.sessions
      .open(
        {
          title: record.name,
          provider: lead.provider,
          ...(modelId ? { modelId } : {}),
          autonomy: 'high',
          cwd: record.cwd,
          project: { projectId, role: 'lead' },
        },
        async (session) => {
          await this.projects.bindLead(projectId, session.appSessionId, lead, ownsWake);
          owner = session.appSessionId;
          if (restarting) this.restartedLeads.delete(projectId);
          return text;
        },
        ownsWake,
      )
      .catch((error: unknown) => {
        if (ownsWake()) throw error;
        return undefined;
      });
    if (opened === null)
      return ownsWake() ? { status: 'busy', retryOn: 'capacity' } : { status: 'cancelled' };
    return opened?.receipt ?? { status: 'cancelled' };
  }

  private leadToolPort(projectId: string, session: ProjectSessionRef): LeadToolPort {
    const sessions = this.sessions;
    const isCurrent = () => {
      const record = this.projects.find(projectId);
      return (
        !this.closed &&
        record !== undefined &&
        record.archivedAt === undefined &&
        record.lead.appSessionId === session.id &&
        session.isCurrent()
      );
    };
    return {
      isCurrent,
      get turn() {
        return sessions.currentTurn(session.id);
      },
      library: this.library,
      designs: this.designs,
      leadSaid: async (id) => leadWords(await this.transcript(id)),
      prWatch: this.prWatch,
      userMessages: () => this.wakes.get(projectId)?.messages ?? [],
      limits: (provider) => this.manager.harnessLimits.read(provider),
      offerings: () => this.desk.offerings(),
      userTurn: () => this.wakes.get(projectId)?.fromUser ?? false,
      harness: (provider, profile) => this.harness(provider, profile),
      limit: (provider, profile) => this.limit(provider, profile),
      worker: (workerId, appSessionId) => this.worker(projectId, workerId, appSessionId),
      workerChanges: readWorktreeChanges,
      startWorker: (input, bind) => this.startWorker(projectId, input, bind, isCurrent),
      onWorkerCancelled: (taskId, worker) => {
        this.benchmarks.noteWorkerCancelled(projectId, taskId, worker);
      },
      messageWorker: (appSessionId, message) => {
        const assignmentId = this.findWorker(appSessionId)?.worker.assignmentId;
        return this.messageWorker(
          appSessionId,
          message,
          () =>
            assignmentId !== undefined &&
            isCurrent() &&
            this.currentAssignment(appSessionId, assignmentId),
        );
      },
      answeredRequest: (appSessionId, requestId) =>
        this.answered.get(`${appSessionId}/${requestId}`),
      answerWorker: (appSessionId, requestId, answer) =>
        this.answerWorker(projectId, appSessionId, requestId, answer, isCurrent),
      interruptWorker: (appSessionId, mode) => this.interruptWorker(appSessionId, mode, isCurrent),
      hasTranscript: (appSessionId) => this.hasTranscript(appSessionId),
      rescue: (taskId, worker) => this.startRescue(projectId, taskId, worker, undefined, isCurrent),
      updatesThisWake: () => this.wakes.get(projectId)?.posted ?? 0,
      // The lead's chat shows the update as the tool call that posted it.
      postUpdate: () => {
        const wake = this.wakes.get(projectId);
        if (wake) wake.posted += 1;
        return Date.now();
      },
    };
  }

  private async limit(provider: ProviderKind, profile?: DroidProfile) {
    const { harnesses } = await this.manager.harnessLimits.read(provider);
    const login = provider === 'droid' ? (profile ?? 'main') : null;
    const row = harnesses.find((entry) => entry.profile === login);
    const probeIssue = row?.signed_in === null ? row.unavailable : undefined;
    return {
      // Droid can renew an expired CLI login on launch even when usage is unreadable.
      loginIssue: provider !== 'droid' && row?.signed_in === false ? 'unauthenticated' : probeIssue,
      overLimit: row?.state === 'over',
      resetAt: row && limitReset(row),
    };
  }

  private async harness(provider: ProviderKind, profile?: DroidProfile) {
    const [catalog, limit] = await Promise.all([
      this.sessions.catalog(),
      this.limit(provider, profile),
    ]);
    const status = catalog.find((entry) => entry.provider === provider);
    // The catalog can recover after the quota read skipped this login.
    const issue = status?.readiness === 'ready' ? limit.loginIssue : status?.readiness;
    if (issue === 'missing' || issue === 'unauthenticated')
      return { available: false as const, ...limit };
    if (issue === 'unsupported')
      return { available: false as const, reason: 'This version is not supported.', ...limit };
    if (!status || issue)
      return { available: false as const, reason: 'Could not check its sign-in.', ...limit };
    if (profile && !enabledDroidProfiles().includes(profile))
      return { available: false as const, ...limit };
    let selection: Pick<ProviderStatus, 'models' | 'defaultModelId'> = status;
    if (provider === 'droid' && profile) {
      try {
        selection = await this.manager.readAltCatalog(profile);
      } catch (error) {
        return { available: false as const, reason: errorMessage(error), ...limit };
      }
    }
    const { defaultModel } = modelChoice(selection);
    if (!defaultModel) return { available: false as const, ...limit };
    return {
      available: true as const,
      ...limit,
      models: selection.models,
      defaultModel,
    };
  }

  private worker(projectId: string, workerId: string, appSessionId?: string): Worker | undefined {
    const worker = workersOf(this.projects.find(projectId)?.tasks ?? []).find(
      (w) => w.id === workerId,
    );
    if (!worker?.worktree || !worker.branch || !worker.modelId) return;
    const live = appSessionId !== undefined && this.sessions.isLive(appSessionId);
    const range = this.portRanges.get(workspaceKey(projectId, workerId));
    return {
      harness: worker.harness,
      model: worker.modelId,
      branch: worker.branch,
      worktree: worker.worktree,
      ports: range ? portRangeEnv(range).DROIDEX_PORT_RANGE : worker.ports,
      activity: live ? (this.sessions.get(appSessionId)?.streaming ? 'busy' : 'idle') : 'stopped',
      pending: live ? this.pending(projectId, appSessionId) : [],
    };
  }

  private pending(projectId: string, appSessionId: string): Pending[] {
    const pending: Pending[] = this.permissions(appSessionId);
    for (const review of this.reviews.values())
      if (
        review.projectId === projectId &&
        review.appSessionId === appSessionId &&
        review.pending &&
        review.current()
      )
        pending.push(review.pending);
    for (const question of this.questions.get(appSessionId)?.values() ?? []) {
      if (!question.questions.length) continue;
      const [asked] = question.questions;
      pending.push({
        kind: 'question',
        requestId: question.requestId,
        summary: questionSummary(question),
        options: question.questions.length === 1 ? asked.options.map(({ label }) => label) : [],
      });
    }
    return pending;
  }

  private async startWorker(
    projectId: string,
    input: StartInput,
    bind: Bind,
    current: () => boolean,
  ) {
    const isCurrent = () => !this.closed && current();
    const checkAllowed = () => {
      this.projects.assertActionAllowed(
        projectId,
        {
          kind: 'start_agent',
          taskId: input.taskId,
          workerId: input.workerId,
          ...(input.executionLocation ? { executionLocation: input.executionLocation } : {}),
          ...(input.actionText ? { text: input.actionText } : {}),
        },
        { skipLeadConfirmation: input.moved === true },
      );
    };
    const requireCurrent = () => {
      if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
      checkAllowed();
    };
    requireCurrent();
    const record = this.projects.leadRecord(projectId);
    const key = workspaceKey(projectId, input.workerId);
    if (this.startingWorkers.has(key) || this.doneAutoFixes.has(key))
      throw new Error(`${input.taskId} is still starting.`);
    if (this.portUsers.has(key))
      throw new Error(`Close ${input.taskId}'s previous worker chat before restarting.`);
    const task = record.tasks.find((t) => t.id === input.taskId);
    const existing = task?.workers.find((w) => w.id === input.workerId);
    this.benchmarks.noteWorkerLaunch(projectId, input);
    let created: Awaited<ReturnType<typeof createMemberWorkspace>> | undefined;
    let worktreeRegistration: Awaited<ReturnType<typeof registerProjectCheckout>> | undefined;
    let started = false;
    const removeUnstartedWorktree = async () => {
      const workspace = created;
      if (
        !workspace ||
        this.portUsers.has(key) ||
        workersOf(this.projects.find(projectId)?.tasks ?? []).some(
          (worker) => worker.worktree === workspace.cwd,
        )
      )
        return;
      created = undefined;
      await workspace.remove().catch((error: unknown) => {
        console.error(`Could not remove ${input.taskId}'s unused worktree:`, error);
      });
    };
    const bindWorkspace: Bind = (assignment) =>
      bind({
        ...assignment,
        baseCommit: created?.baseCommit ?? existing?.baseCommit,
        ...(worktreeRegistration ? { worktreeRegistration } : {}),
        ...(created && { removeUnstartedWorktree }),
      });
    this.startingWorkers.add(key);
    try {
      this.memberFolders.start(projectId, input.workerId);
      let workspace;
      if (input.queue && !existing && !input.reviewBase) {
        // Cut the branch after its prerequisites land, from the updated integration checkout.
        const queued = { ports: null };
        await bindWorkspace(queued);
        started = true;
        return queued;
      }
      if (existing?.worktree || input.restart) {
        if (
          !existing?.worktree ||
          !existing.branch ||
          !(await stat(existing.worktree).catch(() => undefined))?.isDirectory()
        )
          throw new Error(
            `${existing?.id ?? input.workerId}'s worktree is gone, so it cannot be continued.`,
          );
        workspace = { worktree: existing.worktree, branch: existing.branch };
      } else {
        const skipRemoteFetch = restrictsNetwork(this.projects, projectId);
        let base = input.reviewBase;
        if (!base && record.integrationBranch && !record.baseBranch && !skipRemoteFetch) {
          let update = this.updatingCheckouts.get(record.cwd);
          if (!update) {
            update = startingPoint(record, true).finally(() =>
              this.updatingCheckouts.delete(record.cwd),
            );
            this.updatingCheckouts.set(record.cwd, update);
          }
          base = await update;
        } else base ??= await startingPoint(record, !skipRemoteFetch);
        created = await createMemberWorkspace(
          {
            cwd: record.cwd,
            title: input.taskId,
            base,
            branch: `project-${projectId.slice(0, 8)}-${input.taskId}-${input.workerId}`,
          },
          requireCurrent,
        );
        await configureMemberGit(created.cwd, isCurrent, checkAllowed);
        workspace = { worktree: created.cwd, branch: created.branch };
        worktreeRegistration = await registerProjectCheckout({
          projectId,
          taskId: input.taskId,
          workerId: input.workerId,
          worktreePath: created.cwd,
          repoRoot: record.cwd,
          branch: created.branch,
          sourceHead: created.baseCommit,
        }).catch((error: unknown) => {
          console.warn(
            `Could not capture worktree registration for ${input.taskId}/${input.workerId}:`,
            error,
          );
          return undefined;
        });
      }
      requireCurrent();
      if (input.queue) {
        const queued = { ...workspace, ports: null };
        await bindWorkspace(queued);
        started = true;
        return queued;
      }
      const [ports] = await Promise.all([
        this.portRanges.allocate(key),
        this.loadDefaultBranch(record.cwd),
      ]);
      requireCurrent();
      const assignment = {
        worktree: workspace.worktree,
        branch: workspace.branch,
        ports,
        cleanupRoot: worktreeRegistration?.resourceRoot.path,
      };
      const opened = await this.openWorker(projectId, input, assignment, bindWorkspace, isCurrent);
      started = Boolean(opened);
      // A retired chat can be absent from history when watch reconciliation runs.
      if (started && existing?.appSessionId && !this.projects.hasSession(existing.appSessionId))
        this.prWatch?.remove(existing.appSessionId);
      return opened;
    } finally {
      this.startingWorkers.delete(key);
      this.releaseUnusedPorts(projectId);
      if (!started) {
        this.benchmarks.noteWorkerLaunchAborted(projectId, input.workerId);
        await removeUnstartedWorktree();
      }
    }
  }

  // An uncertain start keeps its workspace so no live work can be reclaimed.
  private async openWorker(
    projectId: string,
    input: StartInput,
    {
      worktree,
      branch,
      ports,
      cleanupRoot,
    }: { worktree: string; branch: string; ports: PortRange; cleanupRoot?: string },
    bind: Bind,
    isCurrent: () => boolean,
  ) {
    const checkAllowed = () => {
      this.projects.assertActionAllowed(
        projectId,
        {
          kind: 'start_agent',
          taskId: input.taskId,
          workerId: input.workerId,
          ...(input.executionLocation ? { executionLocation: input.executionLocation } : {}),
          ...(input.actionText ? { text: input.actionText } : {}),
        },
        { skipLeadConfirmation: input.moved === true },
      );
    };
    checkAllowed();
    const assignment = { worktree, branch, ports: portRangeEnv(ports).DROIDEX_PORT_RANGE };
    const opened = await this.sessions.open(
      {
        ...drawingCanvas(this.projects.leadRecord(projectId), input),
        title: `${this.projects.leadRecord(projectId).name}: ${input.taskId}`,
        provider: input.harness,
        modelId: input.model,
        ...(input.effort ? { reasoningEffort: input.effort } : {}),
        ...(input.ultracode ? { ultracode: true } : {}),
        ...(input.profile ? { droidProfile: input.profile } : {}),
        // Claude's medium is its auto mode, whose model checker refuses every
        // shell call while it is rate-limited. At full access DROIDEX's own
        // review hook still turns gated actions into Project approvals.
        autonomy: input.harness === 'claude' ? 'high' : 'medium',
        cwd: assignment.worktree,
        ...(cleanupRoot && { cleanupRoot }),
        project: { projectId, role: 'worker', taskId: input.taskId, workerId: input.workerId },
      },
      async ({ appSessionId }) => {
        if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
        checkAllowed();
        return bind({ ...assignment, appSessionId });
      },
      isCurrent,
    );
    if (!opened) return opened;
    const { appSessionId } = opened.session;
    await this.designs.bind(projectId, input.taskId, appSessionId);
    if (opened.receipt.status === 'accepted') return { ...assignment, appSessionId };
    if (opened.receipt.status === 'unknown') return 'unknown';
    try {
      await this.manager.handle({ type: 'session.close', appSessionId });
    } catch (error) {
      // A worker that may still run keeps its ports, brief and worktree.
      console.error(`Could not stop ${input.taskId}'s worker after its start failed:`, error);
      return 'unknown';
    }
    return null;
  }

  async messageWorker(
    appSessionId: string,
    message: string,
    isCurrent: () => boolean,
    fromUser?: 'approve' | 'deny' | 'words',
  ): Promise<'now' | 'next-turn' | 'unknown'> {
    const found = this.findWorker(appSessionId);
    if (found && fromUser !== 'deny') {
      this.projects.assertActionAllowed(
        found.projectId,
        {
          kind: 'message_worker',
          taskId: found.taskId,
          workerId: found.worker.id,
          text: message,
        },
        // The user's own word never waits for the lead to confirm its state.
        { skipLeadConfirmation: fromUser !== undefined },
      );
    }
    const worker = this.sessions.get(appSessionId);
    if (worker?.streaming && (await this.sessions.steer(appSessionId, message, isCurrent, false)))
      return 'now';
    const receipt = await this.sessions.deliver(appSessionId, message, isCurrent);
    if (receipt.status === 'accepted') return 'next-turn';
    // It may have landed, so it counts as sent: sending it again could repeat it.
    if (receipt.status === 'unknown') return 'unknown';
    throw new Error(
      'error' in receipt
        ? receipt.error
        : 'The worker could not take the message now. Try again after its turn.',
    );
  }

  private answerWorker(
    projectId: string,
    appSessionId: string,
    requestId: string,
    answer: Answer,
    isCurrent: () => boolean,
  ): void | Promise<void> {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was answered.');
    if ('decision' in answer) {
      const review = this.reviews.get(requestId);
      if (
        !review?.pending ||
        review.projectId !== projectId ||
        review.appSessionId !== appSessionId
      )
        throw new Error('That permission is no longer waiting.');
      return review.decide(answer.decision, isCurrent);
    }
    const asked = this.questions.get(appSessionId)?.get(requestId)?.questions;
    if (!asked?.length) throw new Error('That question is no longer waiting.');
    const words = 'option' in answer ? answer.option : answer.text;
    const replies = asked.length === 1 ? [words] : words.split(/\r?\n/);
    if (
      replies.length > asked.length ||
      asked.some((field, i) => {
        if ('optional' in field && field.optional) return false;
        const reply = replies.at(i);
        return (
          reply === undefined ||
          (!reply.trim() && !field.options.some((opt) => opt.label === reply))
        );
      })
    )
      throw new Error('Give one non-empty line per required question in text, in order.');
    const landed = this.manager.answerQuestion(
      appSessionId,
      requestId,
      replies.map((reply, i) => {
        const { index, question, options } = asked[i];
        return {
          index,
          question,
          answer: options.length || asked.length === 1 ? reply : reply.trim(),
        };
      }),
    );
    this.questions.get(appSessionId)?.delete(requestId);
    if (!landed) throw new Error('That request was already answered.');
    this.noteAnswer(appSessionId, requestId, 'lead');
  }

  /** Settles a gate the user answered from the lead's chat; resolves to what the answer is kept under. */
  async answerGate(
    projectId: string,
    waitingId: string,
    decision: 'Approve' | 'Deny',
  ): Promise<string> {
    let prompt: string | undefined;
    const answered = await this.projects.answerGate(
      projectId,
      waitingId,
      decision,
      async (gate, answer, signal) => {
        const { appSessionId, assignmentId, step } = gate;
        const isCurrent = () =>
          !signal.aborted &&
          this.currentAssignment(appSessionId, assignmentId, 'requestId' in step);
        if (!isCurrent()) throw new Error('This Project worker is no longer active.');
        const approved = answer === 'Approve';
        if ('requestId' in step) {
          const pending = this.manager.projectInteractions
            .pendingApprovals(appSessionId)
            .find(({ request }) => request.requestId === step.requestId);
          if (!pending) return false;
          prompt = recordedPermissionPrompt(pending.request, gate.text);
          return this.manager.projectInteractions.respondToApproval(
            appSessionId,
            step.requestId,
            approved ? 'proceed_once' : 'refuse',
            true,
          );
        }
        const message = approved
          ? `Approved by the user: ${step.what}. Run it once.`
          : 'Denied by the user.';
        await this.messageWorker(
          appSessionId,
          `From DROIDEX, not the user:\n\n${message}`,
          isCurrent,
          approved ? 'approve' : 'deny',
        );
        return true;
      },
      ({ appSessionId, assignmentId, step }) => {
        if (
          !this.currentAssignment(appSessionId, assignmentId, 'requestId' in step) ||
          !this.sessions.get(appSessionId)
        )
          return;
        if ('requestId' in step && !this.sessions.pendingApproval(appSessionId, step.requestId))
          return;
        return this.findWorker(appSessionId)?.worktree;
      },
    );
    if (!('requestId' in answered.step)) this.routePermission(answered.appSessionId);
    return prompt ?? answered.text;
  }

  /** A turn that failed, classified by the last error of that turn. */
  private sessionFailed(
    appSessionId: string,
    { text, errorKind, resetsAt }: Pick<TranscriptEvent, 'text' | 'errorKind' | 'resetsAt'>,
  ): void {
    const harness = this.sessions.get(appSessionId)?.provider;
    if (!harness) return;
    const failure = classifyHarnessFailure({ harness, message: text, errorKind, resetsAt });
    if (!failure) return;
    const led = this.ledBy(appSessionId);
    if (led) {
      this.handleFailure(led, appSessionId, () => this.leadFailed(led, appSessionId, failure));
      return;
    }
    const found = this.findWorker(appSessionId);
    if (!found || (found.worker.resumeState ?? found.worker.state) !== 'working') return;
    const { projectId, taskId, worker } = found;
    this.handleFailure(projectId, appSessionId, () =>
      this.workerFailed(projectId, taskId, worker, failure),
    );
  }

  private handleFailure(projectId: string, appSessionId: string, handle: () => Promise<void>) {
    if (this.closed || this.failing.has(appSessionId)) return;
    this.failing.add(appSessionId);
    void handle()
      .catch((error: unknown) => {
        this.failed(projectId, `Could not handle a harness failure: ${errorMessage(error)}`);
      })
      .finally(() => this.failing.delete(appSessionId));
  }

  private async workerFailed(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    failure: HarnessFailure,
  ): Promise<void> {
    const { appSessionId } = worker;
    if (worker.failure || !appSessionId || this.endingWorkers.has(appSessionId)) return;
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
      !this.endingWorkers.has(appSessionId) &&
      this.workerRun(projectId, taskId, worker) !== undefined &&
      this.manager.chatGeneration(appSessionId) === generation;
    const generation = this.manager.chatGeneration(appSessionId);
    const marked = await this.projects.setWorkerFailure(
      projectId,
      taskId,
      worker,
      stopped,
      current,
    );
    if (!marked || !this.pendingFailure(projectId, taskId, marked, stopped)) return;
    this.markWorkerInterrupted(appSessionId);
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
    await this.recoverWorkerFailure(projectId, taskId, marked, stopped);
  }

  private pendingFailure(
    projectId: string,
    taskId: string,
    run: ProjectWorker,
    failure: WorkerFailure,
  ) {
    if (run.appSessionId && this.endingWorkers.has(run.appSessionId)) return;
    const worker = this.workerRun(projectId, taskId, run);
    return worker?.failure === failure && !worker.pendingStart ? worker : undefined;
  }

  private async recoverWorkerFailure(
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
      await this.closeSession(appSessionId);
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
          await this.relaunchWorker(
            projectId,
            taskId,
            worker,
            this.sameLaunch(worker, appSessionId, worker.modelId),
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
    if (stale && (await this.hasTranscript(appSessionId))) {
      if (!current()) return;
      try {
        await this.startRescue(projectId, taskId, worker, failure, () => Boolean(current()));
        return;
      } catch (error) {
        if (!current()) return;
        console.warn(`Could not start a rescue for ${taskId}:`, error);
      }
    }
    if (current()) await this.offerMove(projectId, taskId, run, failure, !stale);
  }

  private async closeSession(appSessionId: string): Promise<void> {
    if (this.sessions.isLive(appSessionId))
      await this.manager.handle({ type: 'session.close', appSessionId });
  }

  private pausedWorker(projectId: string, taskId: string, workerId: string) {
    const worker = this.projects
      .find(projectId)
      ?.tasks.find((t) => t.id === taskId)
      ?.workers.find((w) => w.id === workerId);
    return worker?.state === 'paused' ? worker : undefined;
  }

  /** Resolves only the same member assignment, even if its session id was reused. */
  private workerRun(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId' | 'assignmentId'>,
  ) {
    if (!this.isActive(projectId)) return;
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

  private stoppedRun(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId' | 'assignmentId'>,
  ) {
    const worker = this.workerRun(projectId, taskId, run);
    return worker?.state === 'paused' && !worker.pendingStart ? worker : undefined;
  }

  private isActive(projectId: string): boolean {
    const record = this.projects.find(projectId);
    return !this.closed && record !== undefined && record.archivedAt === undefined;
  }

  private async handoffStale(projectId: string, taskId: string, worker: ProjectWorker) {
    const updatedAt = await this.projects.handoffTime(projectId, taskId, worker.id);
    const changes =
      updatedAt !== undefined && worker.worktree
        ? await readWorktreeChanges(worker.worktree)
        : undefined;
    return staleReason(updatedAt, changes) !== null;
  }

  /**
   * Restarts a paused worker in its own worktree: on its harness after a crash,
   * or on the one the user tapped. Returns the new assignment once admitted.
   */
  private async relaunchWorker(
    projectId: string,
    taskId: string,
    run: Pick<ProjectWorker, 'id' | 'appSessionId' | 'assignmentId'>,
    launch: Omit<QueuedWorkerLaunch, 'restart'>,
    route?: WorkerRoute,
  ): Promise<string | undefined> {
    const workerId = run.id;
    const worker = this.stoppedRun(projectId, taskId, run);
    if (!worker) return;
    const { checkCurrent, start } = this.workerLaunchFence(projectId, taskId, worker);
    const [plan, brief] = await Promise.all([
      this.projects.readPlan(projectId),
      this.projects.readBrief(projectId, taskId, workerId),
    ]);
    checkCurrent();
    const parsed = brief && parseBrief(brief.content, taskId);
    if (!plan || !brief || !parsed?.ok) throw new Error(`${taskId}'s brief is missing or invalid.`);
    await this.projects.refreshAcceptance(projectId);
    checkCurrent();
    await this.designs.revalidate(projectId);
    checkCurrent();
    const latestRecord = this.projects.leadRecord(projectId);
    const { tasks } = latestRecord;
    const task = tasks.find((task) => task.id === taskId);
    if (!task) throw new Error(`${taskId} is no longer in the plan.`);
    const launched = await launchWorker(this.projects, projectId, start, {
      settings: {
        taskId,
        workerId,
        label: worker.label,
        ...launch,
        actionText: brief.content,
        queue: isBlocked(tasks, task, latestRecord.conditions),
        restart: true,
        benchmark: workerLaunchBenchmark(
          task.title,
          parsed.value.fields['may touch'],
          task.assumptionsSnapshot,
          task.dependsOn,
        ),
      },
      previous: worker,
      route,
      planVersion: plan.version,
      baseVersion: brief.version,
      brief: parsed.value,
      checkCurrent,
    });
    if (!launched || !this.isActive(projectId)) return;
    const result = workersOf(this.projects.find(projectId)?.tasks ?? []).find(
      (w) => w.id === workerId,
    );
    if (result?.appSessionId === (launched.result.appSessionId ?? worker.appSessionId))
      return result?.assignmentId;
  }

  private workerLaunchFence(projectId: string, taskId: string, previous: ProjectWorker) {
    let binding: { appSessionId?: string } | undefined;
    const isCurrent = () => {
      if (!this.isActive(projectId) || this.endingWorkers.has(previous.appSessionId ?? ''))
        return false;
      const task = this.projects.find(projectId)?.tasks.find((entry) => entry.id === taskId);
      if (task?.state === 'done' || task?.rescue) return false;
      const worker = task?.workers.find(({ id }) => id === previous.id);
      return (
        (worker !== undefined &&
          worker.assignmentId === previous.assignmentId &&
          worker.appSessionId === previous.appSessionId &&
          worker.state === previous.state &&
          worker.failure === previous.failure &&
          !worker.pendingStart) ||
        (binding !== undefined &&
          worker?.pendingStart?.previous?.assignmentId === previous.assignmentId &&
          worker?.appSessionId === (binding.appSessionId ?? previous.appSessionId) &&
          !this.endingWorkers.has(worker?.appSessionId ?? '') &&
          (worker?.state === 'working' || worker?.state === 'queued'))
      );
    };
    const checkCurrent = () => {
      if (!isCurrent()) throw new Error(`${taskId}'s worker changed before it could start.`);
    };
    const start: LeadToolPort['startWorker'] = (settings, bind) =>
      this.startWorker(
        projectId,
        settings,
        (assignment) => {
          binding = assignment;
          return bind(assignment);
        },
        isCurrent,
      );
    return { isCurrent, checkCurrent, start };
  }

  /** Raises or refreshes the failure item for this stopped run, with the harnesses it can move to. */
  private async offerMove(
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
        latest &&
        latest.failure === worker.failure &&
        !this.endingWorkers.has(worker.appSessionId ?? '')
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
          if (await this.relaunchWorker(projectId, taskId, worker, launch, route)) return;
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
    if (wakeAt !== undefined && worker.appSessionId) {
      await this.projects.setWake(
        projectId,
        {
          kind: 'time',
          at: wakeAt,
          note: `${taskName}: ${failure?.summary}. DROIDEX will continue on ${names[from]} then.`,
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

  /**
   * The lead's chat failed. Its wakes are held from now, with any its failed
   * turn took; workers keep running. A near reset continues the same lead.
   */
  private async leadFailed(
    projectId: string,
    failedLead: string,
    failure: HarnessFailure,
  ): Promise<void> {
    await this.projects.holdLead(projectId, failedLead);
    const held = () => {
      const record = this.projects.find(projectId);
      return (
        this.isActive(projectId) &&
        record?.lead.appSessionId === failedLead &&
        record.heldLead === failedLead
      );
    };
    const checkHeld = () => {
      if (!held()) throw new Error('The lead was restarted or answered meanwhile.');
    };
    const wakeAt = unattendedReset(this.projects.find(projectId), failure);
    if (wakeAt !== undefined) {
      if (!held()) return;
      await this.projects.setWake(
        projectId,
        {
          kind: 'time',
          at: wakeAt,
          note: `You stopped: ${failure.summary}. Carry on from where you were.`,
          resumes: failedLead,
        },
        checkHeld,
        true,
      );
      return;
    }
    const leads = await this.desk.leads();
    if (!held()) return;
    const reset = failure.resetsAt;
    const offer = failureOffer(
      leads,
      reset === undefined ? undefined : { harness: failure.harness, at: reset },
    );
    await this.projects.offerFailure(
      projectId,
      {
        text: `The lead stopped on ${names[failure.harness]}: ${failure.summary}. Workers keep running and their reports wait. Pick a harness for a new lead.`,
        ...offer,
      },
      checkHeld,
    );
  }

  /**
   * The user's tap on one of a failure item's choices, or words of theirs or
   * Bot's, which go to the lead. Either holds the item, so a tap and words from
   * another window cannot both act on it.
   */
  async answerFailure(
    projectId: string,
    waitingId: string,
    answer: string,
    from?: 'bot',
  ): Promise<void> {
    const item = this.projects.leadRecord(projectId).waiting.find(({ id }) => id === waitingId);
    if (item?.kind === 'failure' && item.options.includes(answer) && !item.choices) {
      if (!(await this.desk.answer(projectId, waitingId, answer)))
        await this.projects.answer(projectId, waitingId, answer, from);
      return;
    }
    if (item?.kind !== 'failure' || !item.choices)
      throw new Error('That is no longer waiting on you.');
    const index = item.options.indexOf(answer);
    const choice = index < 0 ? undefined : item.choices.at(index);
    if (this.tapping.has(waitingId)) throw new Error('That choice is already being carried out.');
    this.tapping.add(waitingId);
    try {
      if (choice) await this.carryOut(projectId, item, choice);
      else await this.projects.answer(projectId, waitingId, answer, from);
    } finally {
      this.tapping.delete(waitingId);
    }
  }

  private async carryOut(
    projectId: string,
    item: Extract<ProjectWaiting, { kind: 'failure' }>,
    choice: FailureChoice,
  ): Promise<void> {
    switch (choice.kind) {
      case 'keep-paused':
        // The worker stays paused, and a failed lead stays held, until the user acts.
        if (!(await this.projects.settleWaiting(projectId, item.id)))
          throw new Error('That is no longer waiting on you.');
        return;
      case 'wait': {
        const { taskId, workerId, workerAppSessionId, workerAssignmentId } = item;
        const run = workerId && {
          id: workerId,
          appSessionId: workerAppSessionId,
          assignmentId: workerAssignmentId,
        };
        if (taskId && !(run && this.stoppedRun(projectId, taskId, run)))
          throw new Error(`${taskId} is no longer paused.`);
        const resumes = run ? workerAppSessionId : this.projects.leadRecord(projectId).heldLead;
        await this.projects.setWake(
          projectId,
          {
            kind: 'time',
            at: choice.at,
            note: `The user chose to wait for the reset. ${item.text}`,
            ...(resumes && { resumes }),
          },
          () => {
            if (!this.projects.leadRecord(projectId).waiting.some(({ id }) => id === item.id))
              throw new Error('That is no longer waiting on you.');
          },
          true,
          true,
        );
        await this.projects.settleWaiting(projectId, item.id);
        return;
      }
      case 'restart-lead':
        this.restartedLeads.add(projectId);
        await this.projects.restartLead(
          projectId,
          item.id,
          { provider: choice.harness, modelId: choice.model },
          `${NEW_LEAD}, in place of a lead that stopped. ${item.text} Use read_team to open the current lead state, rules and plan.`,
        );
        this.queue.kick(projectId);
        return;
      case 'move':
        await this.moveTask(projectId, item, choice);
        return;
    }
  }

  /** The user's move: the worker restarts on the other harness in its worktree. */
  private async moveTask(
    projectId: string,
    {
      id: waitingId,
      taskId,
      workerId,
      workerAppSessionId,
      workerAssignmentId,
    }: Extract<ProjectWaiting, { kind: 'failure' }>,
    { harness, model, profile }: Extract<FailureChoice, { kind: 'move' }>,
  ): Promise<void> {
    if (!taskId || !workerId) throw new Error('This item has no task to move.');
    const name = names[harness];
    const run = {
      id: workerId,
      appSessionId: workerAppSessionId,
      assignmentId: workerAssignmentId,
    };
    const checkStopped = () => {
      if (!this.stoppedRun(projectId, taskId, run))
        throw new Error(`${taskId} is no longer paused.`);
      if (this.projects.leadRecord(projectId).tasks.find((t) => t.id === taskId)?.rescue)
        throw new Error(`A rescue for ${taskId} is still running. Try again once it reports.`);
    };
    checkStopped();
    const info = await this.harness(harness, profile);
    checkStopped();
    const offered = info.available && catalogModel(info.models, model) ? model : undefined;
    const launch = {
      harness,
      model: workerModel(harness, info, offered),
      profile,
      moved: true as const,
    };
    const started = await this.relaunchWorker(
      projectId,
      taskId,
      run,
      launch,
      movedWorkerRoute(
        this.projects.find(projectId),
        workerId,
        info.available ? info.models : undefined,
        launch.model,
      ),
    );
    if (!started) throw new Error(`${taskId} could not start on ${name} now. Try again.`);
    await this.projects.settleWaiting(projectId, waitingId);
    await this.projects.movePlannedHarness(projectId, taskId, harness);
  }

  private rescueOf(appSessionId: string) {
    for (const { id: projectId } of this.projects.list())
      for (const task of this.projects.find(projectId)?.tasks ?? [])
        if (task.rescue?.appSessionId === appSessionId)
          return { projectId, taskId: task.id, rescue: task.rescue };
    return undefined;
  }

  private async hasTranscript(appSessionId: string): Promise<boolean> {
    try {
      return (await this.transcript(appSessionId)).length > 0;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    }
  }

  private async transcript(appSessionId: string): Promise<TranscriptEvent[]> {
    const session = this.sessions.get(appSessionId);
    if (!session) return [];
    return readWorkerTranscript(session);
  }

  private async startRescue(
    projectId: string,
    taskId: string,
    worker: ProjectWorker,
    failure: WorkerFailure | undefined,
    isCurrent: () => boolean,
  ): Promise<{ harness: ProviderKind; model: string; appSessionId: string }> {
    const without = PROJECT_HARNESSES.filter((harness) => !runsRescue(harness)).map(
      (harness) => names[harness],
    );
    const noRoom = `No harness with room can run a rescue right now${
      without.length ? ` (${without.join(', ')} can't run one)` : ''
    }. Try again after a reset.`;
    const choice = await this.desk.rescue(runsRescue);
    if (!isCurrent()) throw new Error('The stopped worker changed.');
    if (!choice) throw new Error(noRoom);
    const { appSessionId: workerAppSessionId } = worker;
    if (!worker.worktree || !workerAppSessionId)
      throw new Error(
        `${worker.id}'s worktree or transcript is gone, so there is nothing to rescue.`,
      );
    const [brief, handoff] = await Promise.all([
      this.projects.readBrief(projectId, taskId, worker.id),
      this.projects.readHandoff(projectId, taskId, worker.id),
    ]);
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
    const { harness, profile } = choice;
    const model = choice.model.id;
    const folder = workerFolder(taskId, worker.id);
    const prompt = [
      `You are the rescue agent for ${taskId}. Its worker ${worker.id} (${worker.label}, ${names[worker.harness]}) stopped${failure ? ` (${failure.summary})` : ''}, and its HANDOFF.md at ${folder}/HANDOFF.md is behind this worktree.`,
      'Read its transcript with read_transcript and look at this worktree, read-only, then call report once with a fresh HANDOFF.md.',
      PROJECT_PROSE_GUIDE,
      `BRIEF.md (${folder}/BRIEF.md):\n\n${brief?.content ?? 'missing'}`,
      `HANDOFF.md as it stands:\n\n${handoff?.content ?? 'none yet'}`,
    ].join('\n\n');
    const opened = await this.sessions.open(
      {
        title: `${this.projects.leadRecord(projectId).name}: ${taskId} rescue`,
        provider: harness,
        modelId: model,
        ...(profile && { droidProfile: profile }),
        // Codex reads 'off' as its read-only sandbox; the other harnesses lose their write tools by role.
        autonomy: 'off',
        cwd: worker.worktree,
        project: { projectId, role: 'rescue', taskId },
      },
      async ({ appSessionId }) => {
        if (!isCurrent()) throw new Error('This lead was replaced. Nothing was started.');
        await this.projects.beginRescue(projectId, taskId, {
          appSessionId,
          workerId: worker.id,
          workerAppSessionId,
          workerAssignmentId: worker.assignmentId,
          ...(failure && { failure }),
        });
        if (!isCurrent()) throw new Error('The stopped worker changed.');
        return prompt;
      },
      isCurrent,
    );
    if (!opened) throw new Error(noRoom);
    const { appSessionId } = opened.session;
    if (!isCurrent()) {
      await this.closeSession(appSessionId);
      await this.projects.endRescue(projectId, taskId, appSessionId);
      throw new Error('The stopped worker changed.');
    }
    if (opened.receipt.status !== 'accepted' && opened.receipt.status !== 'unknown') {
      await this.closeSession(appSessionId);
      await this.projects.endRescue(projectId, taskId, appSessionId);
      throw new Error(`The rescue for ${taskId} did not start.`);
    }
    return { harness, model, appSessionId };
  }

  private rescueToolPort(
    { projectId, taskId }: Extract<ProjectRole, { role: 'rescue' }>,
    session: ProjectSessionRef,
  ): RescueToolPort {
    return {
      current: () => {
        const harness = session.id ? this.sessions.get(session.id)?.provider : undefined;
        return session.isCurrent() && harness ? { appSessionId: session.id, harness } : undefined;
      },
      transcript: (appSessionId) => this.transcript(appSessionId),
      finished: (rescue) => {
        // Let the report handler return before closing its own MCP server.
        setImmediate(() => {
          this.closeSession(rescue.appSessionId).catch((error: unknown) => {
            this.failed(projectId, `Could not close ${taskId}'s rescue: ${errorMessage(error)}`);
          });
        });
        this.afterRescue(projectId, taskId, rescue, true);
      },
    };
  }

  private closedRescue(appSessionId: string): void {
    const found = this.rescueOf(appSessionId);
    if (!found) return;
    void this.rescueEnded(found.projectId, found.taskId, appSessionId).catch((error: unknown) => {
      this.failed(
        found.projectId,
        `Could not end ${found.taskId}'s rescue: ${errorMessage(error)}`,
      );
    });
  }

  /** A rescue that ended without its report: the task waits for the user with the handoff it has. */
  private async rescueEnded(projectId: string, taskId: string, appSessionId: string) {
    const rescue = await this.projects.endRescue(projectId, taskId, appSessionId);
    if (rescue) this.afterRescue(projectId, taskId, rescue, false);
  }

  private afterRescue(
    projectId: string,
    taskId: string,
    rescue: ProjectRescue,
    rewritten: boolean,
  ): void {
    const run = {
      id: rescue.workerId,
      appSessionId: rescue.workerAppSessionId,
      assignmentId: rescue.workerAssignmentId,
    };
    void this.offerMove(projectId, taskId, run, rescue.failure, rewritten).catch(
      (error: unknown) => {
        this.failed(projectId, `Could not offer ${taskId}'s move: ${errorMessage(error)}`);
      },
    );
  }

  private async interruptWorker(
    appSessionId: string,
    mode: 'turn' | 'end',
    isCurrent: () => boolean,
  ): Promise<void> {
    if (!isCurrent()) throw new Error('This lead was replaced. Nothing was stopped.');
    const turn = this.workerTurns.get(appSessionId);
    if (mode === 'end') {
      this.endingWorkers.add(appSessionId);
      this.markWorkerInterrupted(appSessionId);
      this.benchmarks.noteWorkerInterrupted(appSessionId);
    }
    const settle =
      mode === 'turn' && turn && !turn.ended ? this.beginTurnAction(appSessionId, turn) : undefined;
    this.projects.interruptGateRequests(appSessionId);
    try {
      await this.manager.interruptProjectTurn(appSessionId);
    } catch (error) {
      // Closing ends the turn as well, so a refused Stop must not keep the worker open.
      if (mode === 'turn') {
        settle?.(false);
        throw error;
      }
    }
    settle?.(true);
    if (mode === 'turn') return;
    if (!isCurrent()) throw new Error('This lead was replaced. The worker was not ended.');
    // The session ends but its transcript and worktree stay for a restart.
    await this.manager.handle({ type: 'session.close', appSessionId });
  }

  private noteAnswer(appSessionId: string, requestId: string, by: 'user' | 'lead'): void {
    this.answered.set(`${appSessionId}/${requestId}`, { by, at: Date.now() });
  }

  /**
   * A queued start opened no session, so it ran nothing. A session that used
   * tokens took its brief. Anything else is unknown: history leaves out a
   * Droid chat that took its prompt but has not answered, and some harnesses
   * report no usage.
   */
  private startEvidence(task: ProjectWorker): 'accepted' | 'refused' | 'unknown' {
    if (!task.appSessionId) return 'refused';
    const summary = this.sessions.get(task.appSessionId);
    return summary && (summary.tokensIn > 0 || summary.tokensOut > 0) ? 'accepted' : 'unknown';
  }

  private async loadDefaultBranch(cwd: string): Promise<void> {
    if (this.defaultBranches.has(cwd)) return;
    const ref = await git(cwd, ['symbolic-ref', 'refs/remotes/origin/HEAD'], 5_000).catch(
      () => undefined,
    );
    this.defaultBranches.set(cwd, ref?.replace(/^refs\/remotes\/origin\//, ''));
  }

  private async restorePorts(projectId: string) {
    const record = this.projects.find(projectId);
    if (!record) return;
    await this.loadDefaultBranch(record.cwd);
    for (const { id } of workersOf(record.tasks)) {
      const task = workersOf(this.projects.find(projectId)?.tasks ?? []).find((w) => w.id === id);
      if (this.isClosed() || !task || !holdsPorts(task)) continue;
      const ports = parsePortRange(task.ports);
      if (!ports) continue;
      if (!(await this.portRanges.reserve(workspaceKey(projectId, id), ports)))
        console.warn(`Project ${projectId}: ${id}'s saved port range is in use.`);
      this.releaseUnusedPorts(projectId);
    }
  }

  private isClosed(): boolean {
    return this.closed;
  }
}

function workspaceKey(projectId: string, workerId: string): string {
  return `${projectId}/${workerId}`;
}

function holdsPorts(task: ProjectWorker): boolean {
  return (task.resumeState ?? task.state) === 'working';
}
