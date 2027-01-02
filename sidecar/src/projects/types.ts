import type { LeadChatInput } from './projectSessionTools.js';
import type { LeadSegment } from './leadSegment.js';
import type { CleanupResourceRoot } from './projectCleanupResources.js';
import type {
  DroidProfile,
  PermissionRequest,
  ProjectAccess,
  ProjectLead,
  ProjectMark,
  ProjectMemoryProposal,
  ProjectNotify,
  ProjectTidyDays,
  ProjectView,
  ProjectRole,
  ProjectRoleModel,
  StartedLead,
  ProjectTaskBasis,
  ProjectTaskState,
  ProjectWorkerView,
  ProviderKind,
  ReasoningEffort,
  WorkLevel,
  WorkerRoute,
} from '@droidex/protocol';
import type { Named, WorkShape } from './dispatchRouting.js';
import type { GateKind } from './gateNet.js';

/** Launch settings kept while a worker is waiting for admission. */
export interface QueuedWorkerLaunch {
  harness: ProviderKind;
  model: string;
  profile?: DroidProfile;
  effort?: ReasoningEffort;
  ultracode?: boolean;
  restart: boolean;
  /** A continuation on another model. Only a user tap bypasses lead confirmation. */
  moved?: true | 'automatic';
  rework?: true;
}

export interface ProjectCommandGrant {
  command: string;
  worktree: string;
  assignmentId: string;
  expiresAt: number;
}

/** The screens a task draws, and the user's approval of them. */
export interface TaskDesign {
  /** The worker that draws them. */
  workerId: string;
  canvasId?: string;
  /** Only the user writes it, and any later change to the frames removes it. */
  approval?: {
    at: number;
    /** Design id to the revision the user saw. */
    revisions: Record<string, string>;
    /** What the builder reads, saved to the Library at approval. */
    files: { title: string; path: string }[];
  };
}

export interface ProjectTask {
  id: string;
  design?: TaskDesign;
  dependsOn?: string[];
  basis?: ProjectTaskBasis[];
  title?: string;
  order?: number;
  state: ProjectTaskState;
  workers: ProjectWorker[];
  /** The workers whose BRIEF.md and HANDOFF.md the task folder's copies mirror. */
  briefFrom?: string;
  handoffFrom?: string;
  resolvedSummary?: string;
  resolvedAt?: number;
  /** Closed without being done, so nothing that depends on it may start. */
  cancelled?: true;
  /** DROIDEX marked it done on its merged pull request; the user has not accepted it. */
  unaccepted?: true;
  pendingQuestion?: string;
  rescue?: ProjectRescue;
  /** Monotonic revision incremented when task specification (doneWhen/dependsOn/assumptions) changes. */
  taskRevision?: number;
  doneWhenSnapshot?: string;
  assumptionsSnapshot?: string[];
  currentSourceCommit?: string;
  verifiedAtTaskRevision?: number;
  verifiedAtSourceCommit?: string;
  newCommitsAfterVerification?: boolean;
  verificationStatus?:
    | 'unverified'
    | 'verified'
    | 'stale-revision'
    | 'new-commits-after-verification';
  authorChain?: ContributorIdentity[];
}

/** A read-only agent rewriting one stopped worker's HANDOFF.md from its transcript. */
export interface ProjectRescue {
  appSessionId: string;
  workerId: string;
  /** The stopped run it rescues; a later run of the same worker is not its to read. */
  workerAppSessionId: string;
  workerAssignmentId?: string;
  /** The failure DROIDEX started it for; its report then offers the user a move. */
  failure?: WorkerFailure;
}

export interface WorkerFailure {
  harness: ProviderKind;
  summary: string;
  resetsAt?: number;
  wakeAt?: number;
  recovery?: 'allowance' | 'retry' | 'stronger';
}

/** What tapping one option of a failure item does. */
export type FailureChoice =
  | { kind: 'move'; harness: ProviderKind; model: string; profile?: DroidProfile }
  | { kind: 'restart-lead'; harness: ProviderKind; model: string }
  | { kind: 'wait'; at: number }
  | { kind: 'keep-paused' };

/** Where the automatic removal of a finished worker's checkout stands. */
type WorkerCleanup =
  | { state: 'kept'; reason: string }
  /** Saved before anything is deleted, so an interrupted removal finishes later. */
  | { state: 'removing'; head: string; bytes: number }
  | { state: 'removed'; head: string; bytes: number; at: number };

export interface ProjectWorker extends Omit<
  ProjectWorkerView,
  'title' | 'cleanup' | 'canContinue' | 'missingReport'
> {
  cleanup?: WorkerCleanup;
  title?: string;
  /** At least one launch of this worker took its first turn. */
  started?: true;
  failure?: WorkerFailure;
  crashRetried?: true;
  reworks?: number;
  worktree?: string;
  branch?: string;
  baseCommit?: string;
  changeCommits?: { base: string; head: string };
  queuedAt?: number;
  /** A restart may reuse the same session. */
  assignmentId?: string;
  commandGrants?: ProjectCommandGrant[];
  ports?: string;
  queuedLaunch?: QueuedWorkerLaunch;
  pendingStart?: {
    clearCheckout?: true;
    previous?: Pick<
      ProjectWorker,
      | 'assignmentId'
      | 'appSessionId'
      | 'harness'
      | 'modelId'
      | 'queuedAt'
      | 'ports'
      | 'queuedLaunch'
      | 'title'
    > & {
      state: 'paused' | 'queued' | 'done';
    };
    previousBrief?: string;
    previousCanonical?: string;
    previousBriefFrom?: string;
    previousBasis?: ProjectTaskBasis[];
    previousRoute?: WorkerRoute | null;
    rework?: true;
    briefVersion: string;
  };
  handoffUpdatedAt?: number;
  pendingQuestion?: {
    requestId: string;
    summary: string;
    options: string[];
    createdAt: number;
  };
  resumeState?: 'queued' | 'working' | 'paused';
}

export type WorkerReportFollowUp = { assignmentId?: string } & (
  | { state: 'requested' | 'reported' }
  | { state: 'failed'; note: string }
);

/** What a polled pull request showed last, so a change while the app was closed still wakes the lead. */
export interface PullRequestSeen {
  checks: 'pending' | 'passed' | 'failed';
  review: string;
}

export type WakeRequest =
  | {
      kind: 'time';
      at: number;
      note: string;
      /** A failure's reset wake continues this chat; the lead did not set it. */
      resumes?: string;
    }
  | { kind: 'pull-request'; url: string; note: string; seen?: PullRequestSeen };

export type ProjectWake = WakeRequest & { id: string };

/** A wake waiting for a lead turn. Only a `message` is the user's own words; `bot` is DROIDEX Bot's. */
export interface LeadWake {
  id: string;
  kind: 'message' | 'bot' | 'report' | 'time' | 'pull-request';
  text: string;
  at: number;
  nativeRequest?: { appSessionId: string; requestId: string };
  chatInput?: LeadChatInput;
  /** Retained in the inbox until the corresponding native turn succeeds. */
  dispatch?: { id: string; state: 'started' | 'accepted' | 'unknown' };
}

/** What a worker's harness asked to do, as the gate that holds it shows it. */
export type WorkerRequest = Pick<PermissionRequest, 'requestId' | 'detail' | 'diff' | 'access'>;

/** Something the Project cannot move past without the user. */
export type ProjectWaiting = {
  id: string;
  text: string;
  createdAt: number;
} & (
  | {
      kind: 'question';
      taskId?: string;
      workerId?: string;
      options: string[];
    }
  | {
      kind: 'failure';
      taskId?: string;
      workerId?: string;
      /** The stopped run a worker's item acts on; a tap does nothing once the worker ran again. */
      workerAppSessionId?: string;
      workerAssignmentId?: string;
      requiresChoice?: true;
      options: string[];
      /** What each option does, by index; an item without them takes a reply in the user's words. */
      choices?: FailureChoice[];
    }
  | {
      kind: 'gate';
      workerId: string;
      taskId: string;
      options: ['Approve', 'Deny'];
      appSessionId: string;
      assignmentId: string;
      step: WorkerRequest | { kind: GateKind; what: string; command?: string; why: string };
    }
);

/** Trusted user input channels that may add restrictions or record user decisions. */
export type TrustedUserSource =
  | 'project.create'
  | 'project.message'
  | 'project.answer'
  | 'session.send'
  | 'structured';

/** Untrusted channels that may NEVER expand permissions or revoke/weaken restrictions. */
export type UntrustedSource = 'tool-output' | 'repo-file' | 'worker-report' | 'bot' | 'model-text';

export type RestrictionKind =
  | 'local-only'
  | 'no-cloud'
  | 'no-outbound'
  | 'no-network'
  | 'no-delete'
  | 'no-merge'
  | 'no-publish'
  | 'ambiguous-restriction';

type RestrictionStatus = 'active' | 'pending-clarification' | 'superseded' | 'revoked';

export type RestrictionActionOutcome = 'blocked' | 'already-sent' | 'unknown' | 'unconfirmed-stop';

export type RestrictionScope = 'project' | `task:${string}`;

/** Persistent user restriction bound to exact user words, source, scope, and ruleRevision. */
export interface ProjectRestriction {
  id: string;
  verbatim: string;
  messageId: string;
  source: TrustedUserSource;
  scope: RestrictionScope;
  kind: RestrictionKind;
  ruleRevision: number;
  status: RestrictionStatus;
  supersedesId?: string;
  clarificationPrompt?: string;
  createdAt: number;
  updatedAt: number;
}

/** Persistent audit record of trusted user decisions (restrictions, clarifications, revocations). */
export interface UserDecision {
  id: string;
  verbatim: string;
  messageId: string;
  source: TrustedUserSource;
  scope: RestrictionScope;
  kind: 'restriction' | 'clarification' | 'revocation' | 'note';
  ruleRevision: number;
  status: RestrictionStatus;
  supersedesId?: string;
  restrictionIds?: string[];
  createdAt: number;
  updatedAt: number;
}

/** Audit record distinguishing blocked, already-sent, unknown, and unconfirmed-stop actions. */
export interface TrackedActionOutcome {
  id: string;
  action: string;
  taskId?: string;
  workerId?: string;
  ruleRevision: number;
  outcome: RestrictionActionOutcome;
  reason: string;
  at: number;
}

/** Protection marker preventing legacy writers from mutating or executing a Project with v2-only rules/intents. */
export interface ProjectDowngradeProtection {
  minWriterVersion: number;
  reasons: string[];
  ruleRevision: number;
  activeRestrictions: number;
  pendingIntents: number;
  updatedAt: number;
}

/** Provenance metadata for an explicit read-only copy brought from another Project without inheriting permissions. */
export interface ProjectCopiedProvenance {
  sourceProjectId: string;
  sourcePath: string;
  sourceVersion: string;
  targetPath: string;
  targetVersion: string;
  copiedAt: number;
  readOnly: true;
  inheritedPermissions: [];
}

/** Exact 6-tuple binding lead session, generation, compaction epoch, message, rule revision, and event watermark. */
export interface LeadDeliveryConfirmationKey {
  recipientAppSessionId: string;
  leadGeneration: number;
  compactionSeq: number;
  deliveredMessageId: string;
  ruleRevision: number;
  eventSeqHighWater: number;
}

export type LeadDeliveryInvalidationReason =
  | 'initial'
  | 'compaction'
  | 'cold-start'
  | 'session-file-lost'
  | 'lead-replaced'
  | 'lost-notification'
  | 'budget-exceeded';

export type LeadDeliverySignalReliability = 'reliable' | 'unreliable';

export interface LeadStateEvent {
  seq: number;
  kind:
    | 'goal'
    | 'user-message'
    | 'restriction'
    | 'decision'
    | 'plan'
    | 'task'
    | 'compaction'
    | 'lead-replaced';
  summary: string;
  messageId?: string;
  ruleRevision: number;
  at: number;
}

/** Persistent delivery cursor and invalidation state for the Project lead chat. */
export interface LeadDeliveryState {
  leadGeneration: number;
  compactionSeq: number;
  eventSeqHighWater: number;
  taskRevision: number;
  invalidatedReason?: LeadDeliveryInvalidationReason;
  pendingKey?: LeadDeliveryConfirmationKey;
  pendingFitHardRestrictions?: boolean;
  confirmed?: LeadDeliveryConfirmationKey;
  deliveredUserMessageIds?: string[];
  signalReliability?: LeadDeliverySignalReliability;
  recentEvents?: LeadStateEvent[];
  updatedAt: number;
}

type ContributorRole =
  | 'initial-author'
  | 'author'
  | 'handoff-continuation'
  | 'conflict-resolver'
  | 'old-draft-author'
  | 'integrator-edit'
  | 'reviewer'
  | 'worker';

/** Member of a task's full author/write chain used for review independence enforcement. */
export interface ContributorIdentity {
  step?: number;
  role: ContributorRole;
  actorId: string;
  tool: string;
  vendor?: string;
  model?: string;
  modelFamily: string;
  commit?: string;
  objectVersion?: string;
  recordedAt?: number;
}

export type MergeMethod =
  | 'merge-commit'
  | 'squash'
  | 'rebase'
  | 'cherry-pick'
  | 'content-match-only'
  | 'none';

type AcceptanceConditionKind =
  | 'reproduction'
  | 'fix-verification'
  | 'independent-review'
  | 'merge-proof'
  | 'report-delivery'
  | 'custom';

type AcceptanceConditionStatus = 'pending' | 'satisfied' | 'stale' | 'needs-check';

type ConditionEvidenceKind =
  | 'verified-repro'
  | 'verified-before-after-test'
  | 'independent-review'
  | 'verified-merge-proof'
  | 'library-report'
  | 'check-run'
  | 'package-receipt'
  | 'release-receipt'
  | 'self-report';

/** Verified evidence bound to an exact task revision, condition revision, and commit/artifact digest. */
export interface ConditionEvidence {
  id: string;
  kind: ConditionEvidenceKind;
  forTaskId?: string;
  forTaskRevision: number;
  forConditionRevision: number;
  sourceCommit?: string;
  libraryObjectId?: string;
  libraryObjectVersion?: number;
  contentSha256?: string;
  readPermissionRevoked?: boolean;
  isSyntheticSimulation?: boolean;
  verified: boolean;
  note?: string;
  recordedAt: number;
  /** Where the task's checkouts stood at acceptance; any later commit outdates it. */
  heads?: string[];
  reviewer?: EvidenceReviewer;
  merge?: { commit: string; parent: string; targetRef: string };
}

/** A Project member whose finished review was accepted, with the model it really ran. */
export interface EvidenceReviewer {
  workerId: string;
  actorId: string;
  tool: string;
  model?: string;
  modelFamily: string;
}

export interface StaleConditionRecord {
  conditionRevision: number;
  taskRevision: number;
  invalidatedAt: number;
  reason: string;
  evidence: ConditionEvidence[];
}

/** Fixed-denominator acceptance criterion with revision binding and preserved stale history. */
export interface AcceptanceCondition {
  id: string;
  title: string;
  kind: AcceptanceConditionKind;
  conditionRevision: number;
  status: AcceptanceConditionStatus;
  boundTaskId?: string;
  boundTaskRevision?: number;
  independentOfFixSource?: boolean;
  independentOfDoneWhenChange?: boolean;
  evidence: ConditionEvidence[];
  staleHistory?: StaleConditionRecord[];
  invalidatedReason?: string;
  updatedAt: number;
}

interface DeliveryStageEntry {
  status: string;
  summary?: string;
  commit?: string;
  targetRef?: string;
  updatedAt: number;
}

/** Strictly separated delivery stages: check, merge, package, release. */
export interface DeliveryStagesState {
  check?: DeliveryStageEntry;
  merge?: DeliveryStageEntry;
  package?: DeliveryStageEntry;
  release?: DeliveryStageEntry;
}

export interface WorktreeBorrowingRelation {
  borrowerPath: string;
  linkKind: string;
  targetSubpath: string;
}

/** Persistent ownership and identity of a managed checkout. */
export interface WorktreeRegistration {
  id: string;
  projectId: string;
  taskId?: string;
  workerId?: string;
  assignmentId?: string;
  originDeviceId: string;
  repoRoot: string;
  gitCommonDir: string;
  canonicalPath: string;
  directoryIdentity: string;
  directoryBirthtimeMs?: number;
  creationEpoch: number;
  branch: string;
  sourceHead: string;
  mergeProofRef?: string;
  lockfileEnvDigest?: string;
  managedManifest?: string[];
  resourceRoot?: CleanupResourceRoot;
  borrowingRelations?: WorktreeBorrowingRelation[];
  registeredAt: number;
}

/** Starts one spent allowance stopped, until it is back or the user chooses another model. */
export interface StoppedStart {
  /** Also the id of the card that asks the user. */
  id: string;
  level: WorkLevel;
  shape: WorkShape;
  named?: Named;
  /** This allowance was checked as an already-queued member was about to start. */
  queued?: true;
  harness: ProviderKind;
  resetsAt?: number;
  /** The tasks still waiting. */
  tasks: string[];
  room: { harness: ProviderKind; model: string; name: string }[];
  answer?: 'wait' | { harness: ProviderKind; model: string };
  /** Its allowance is back. Kept until its task starts, for what only the user can allow. */
  back?: true;
  createdAt: number;
}

/** What a worker was set to run as before DROIDEX kept routes. PLAN.md names only the harness. */
export interface EarlierRun extends Named {
  harness: ProviderKind;
  effort?: ReasoningEffort;
  ultracode?: boolean;
}

interface ProjectDispatch {
  /** Why each worker runs on its model, by worker id. */
  routes: Partial<Record<string, WorkerRoute>>;
  stops: StoppedStart[];
  /** By task id. It holds while PLAN.md still names that harness for the task. */
  earlier?: Partial<Record<string, EarlierRun>>;
}

/** Where a Project's memory tidy-up stands. */
export interface ProjectTidy {
  everyDays?: ProjectTidyDays;
  dueAt?: number;
  /** When the lead was asked, until it answers or the user changes memory. */
  askedAt?: number;
  lastAt?: number;
  /** Memory lines the team wrote on its own, the only ones a tidy-up changes. */
  team?: string[];
  /** Memory as the last tidy-up left it, to count what is new since. */
  seen?: string[];
  /** Lines taken out of memory, newest last. */
  removed?: { text: string; at: number; stored?: string; reason?: 'expired' | 'duplicate' }[];
  /** The last tidy-up: what it took out, and the lines it wrote instead. */
  undo?: { removed: string[]; added: string[] };
}

export interface ProjectRecord {
  /** A UUID, which also names the Project folder. */
  id: string;
  name: string;
  /** The user's words, verbatim. */
  goal: string;
  cwd: string;
  /** Explicitly false for non-Git pure-report projects where Git worktree derivation is disabled. */
  hasGit?: boolean;
  /** The branch `cwd` has checked out, which the Project's pull requests merge into. */
  integrationBranch?: string;
  autoCleanup?: false;
  cleanupAuthorization?: { id: string; repository: string; branch: string; remote?: true };
  /** Set only when the user turned it off: the lead then answers what its members ask to do. */
  autoApprove?: false;
  unattended?: ProjectView['unattended'];
  /** Written with each new Project. Absent, it is closed to everyone but its own chats. */
  access?: ProjectAccess;
  /** Listed above the other Projects in the sidebar. */
  pinned?: true;
  /** Unset until the user picks one; the interface then derives one from the id. */
  mark?: ProjectMark;
  /** The notes the user gave every task, by path. */
  pinnedNotes?: string[];
  /** The models the user set for this Project's roles. The lead's is `lead`. */
  models?: Partial<Record<ProjectRole, ProjectRoleModel>>;
  notify?: ProjectNotify;
  /** Absent on Projects from before memory was tidied, which never tidy by themselves. */
  tidy?: ProjectTidy;
  memoryProposal?: ProjectMemoryProposal;
  /** The full ref new tasks start from. Unset, they start from the Project branch. */
  baseBranch?: string;
  /** Canonical folders besides their own checkout that members may change. */
  extraFolders?: string[];
  lead: ProjectLead;
  /** Replaced leads that had a chat, oldest first. */
  earlierLeads?: StartedLead[];
  tasks: ProjectTask[];
  reportFollowUps?: Record<string, WorkerReportFollowUp>;
  dispatch?: ProjectDispatch;
  /** Monotonic revision incremented on every acceptance condition add/edit/delete/bind/unbind. */
  conditionRevision?: number;
  /** Fixed-denominator acceptance conditions bound to exact revisions and evidence. */
  conditions?: AcceptanceCondition[];
  /** Separated verification stages for check, merge, package, and release. */
  deliveryStages?: DeliveryStagesState;
  /** Wakes the lead set, which fire into `inbox`. */
  wakes: ProjectWake[];
  /** Wakes waiting for a lead turn, oldest first. */
  inbox: LeadWake[];
  /** The failed lead chat, which takes no wake until it is restarted, answers a turn, or its reset wake fires. */
  heldLead?: string;
  waiting: ProjectWaiting[];
  /** Monotonic revision incremented on every trusted restriction or decision change. */
  ruleRevision?: number;
  /** Persistent user decisions with verbatim origin and superseding lineage. */
  userDecisions?: UserDecision[];
  /** Active, pending-clarification, superseded, and revoked Project restrictions. */
  restrictions?: ProjectRestriction[];
  /** Tracked controlled-action outcomes (blocked, already-sent, unknown, unconfirmed-stop). */
  actionOutcomes?: TrackedActionOutcome[];
  /** Persistent lead state delivery cursor, compaction sequence, and confirmation state. */
  leadDelivery?: LeadDeliveryState;
  leadSegment?: LeadSegment;
  /** Present when active v2 restrictions or pending intents must block legacy v1 blind writes. */
  downgradeProtection?: ProjectDowngradeProtection;
  /** Explicit read-only copies imported from other Projects; never grants permissions on the source Project. */
  copiedProvenance?: ProjectCopiedProvenance[];
  /** Ownership metadata for managed worktrees used by origin-device read-only cleanup preview. */
  worktreeRegistrations?: WorktreeRegistration[];
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
  /** Archived by an import, with its wakes and inbox kept, until the user continues it. */
  paused?: true;
}

/** A change to a Project's stops or tidy-up; `tell` wakes the lead, as the user where `as` says so. */
export type StopsChange = (
  record: ProjectRecord,
) => { record: ProjectRecord; tell?: string; as?: 'message' } | undefined;
