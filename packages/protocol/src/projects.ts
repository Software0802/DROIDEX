import type { z } from 'zod/v3';
import type { ProjectMemoryDraft } from './memoryBudget.js';
import type { ProjectMemoryFields } from './projectMemory.js';
import type {
  projectWorkerViewSchema,
  projectWorkerDiffSchema,
  projectTaskBasisSchema,
  projectTaskViewSchema,
  projectToldSchema,
  projectWaitingSchema,
  projectPlanTaskSchema,
  projectPlanSchema,
  projectLeadSchema,
  projectAccessSchema,
  projectRoleModelSchema,
  projectNotifySchema,
  projectPreferenceChangeSchema,
  startedLeadSchema,
  projectOverviewSchema,
  projectViewSchema,
  projectDetailViewSchema,
  projectContextSchema,
  projectMemoryProposalSchema,
  projectEnvironmentSchema,
  projectUsageSchema,
  projectCleanupPreviewEntrySchema,
  firstMateMemoryViewSchema,
  firstMateMigrationPreviewSchema,
  firstMateMigrationOutcomeSchema,
  firstMateUncertainEntrySchema,
  projectFileEntrySchema,
  unreadableProjectSchema,
  projectEventSchema,
  projectReviewCandidateInputSchema,
  projectMergeProofInputSchema,
  projectConditionEvidenceInputSchema,
  projectTaskCommitContributorSchema,
  workerRouteSchema,
  dispatchSettingsSchema,
  projectChoiceSchema,
  projectStoppedStartSchema,
} from './wire/projects.js';
import type { ProviderKind } from './harnesses.js';

export const PROJECT_PROTOCOL_VERSION = 2;
export type ProjectWorkerDiff = z.infer<typeof projectWorkerDiffSchema>;

/** Where a task stands, as the Project's Plan shows it. */
export const PROJECT_TASK_STATES = [
  'planned',
  'queued',
  'working',
  'waiting on you',
  'paused',
  'done',
] as const;

export type ProjectTaskState = (typeof PROJECT_TASK_STATES)[number];

/** The effects only the user may allow, for Project workers and Bot alike. */
export const GATE_KINDS = [
  'merge-to-main',
  'deploy',
  'delete',
  'spend',
  'send-outside',
  'change-goal',
] as const;

export type GateKind = (typeof GATE_KINDS)[number];

/**
 * A Project role's tool set and its version. The number goes up when a role's
 * tools or schemas change in a way a chat holding the older set would get
 * wrong; a new optional argument leaves it alone.
 */
export const PROJECT_TOOL_SETS = [
  'lead-1',
  'lead-2',
  'lead-3',
  'lead-4',
  'lead-5',
  'lead-6',
  'lead-7',
  'lead-8',
  'lead-9',
  'lead-10',
  'lead-11',
  'lead-12',
  'lead-13',
  'worker-1',
  'worker-2',
  'worker-3',
  'worker-4',
  'worker-5',
  'worker-6',
  'rescue-1',
] as const;

export type ProjectToolSet = (typeof PROJECT_TOOL_SETS)[number];

export function isProjectToolSet(value: unknown): value is ProjectToolSet {
  return PROJECT_TOOL_SETS.some((set) => set === value);
}

/** How much model a piece of work needs, strongest first. */
export const WORK_LEVELS = ['premium', 'high', 'medium', 'low'] as const;
export type WorkLevel = (typeof WORK_LEVELS)[number];

/** The levels as people read them. */
export const WORK_LEVEL_LABELS: Readonly<Record<WorkLevel, string>> = {
  premium: 'On demand',
  high: 'Hard',
  medium: 'Normal',
  low: 'Simple',
};

export const WORK_KINDS = [
  'plan',
  'research',
  'reproduce',
  'review',
  'implement',
  'fix',
  'chore',
  'operation',
  'retrieval',
] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** Why a worker runs on its model, saved when the model was chosen. */
export type WorkerRoute = z.infer<typeof workerRouteSchema>;

export type ProjectChoice = z.infer<typeof projectChoiceSchema>;
export type ProjectStoppedStart = z.infer<typeof projectStoppedStartSchema>;

/** Which models each level may use, as `harness/model`, for every Project. */
export type DispatchSettings = z.infer<typeof dispatchSettingsSchema>;

export const PROJECT_WORKER_STATES = [
  'queued',
  'working',
  'waiting on you',
  'paused',
  'done',
  'stopped',
] as const;
export type ProjectWorkerState = (typeof PROJECT_WORKER_STATES)[number];

export type ProjectWorkerView = z.infer<typeof projectWorkerViewSchema>;

export type ProjectTaskBasis = z.infer<typeof projectTaskBasisSchema>;

export type ProjectTaskView = z.infer<typeof projectTaskViewSchema>;

export const PROJECT_WAITING_KINDS = ['question', 'gate', 'failure'] as const;

/** Something the Project cannot move past without the user. */
export type ProjectWaiting = z.infer<typeof projectWaitingSchema>;

/** Who one `project.tell` reached. */
export type ProjectTold = z.infer<typeof projectToldSchema>;

/** One PLAN.md task. The Project record owns its state. */
export type ProjectPlanTask = z.infer<typeof projectPlanTaskSchema>;

export type ProjectPlan = z.infer<typeof projectPlanSchema>;

export type ProjectLead = z.infer<typeof projectLeadSchema>;

/** A lead whose session started, so its chat is part of the Project's conversation. */
export type StartedLead = z.infer<typeof startedLeadSchema>;

export type ProjectOverviewView = z.infer<typeof projectOverviewSchema>;

export type ProjectAccess = z.infer<typeof projectAccessSchema>;

/** `message` also reaches its lead, and lets a Bot rename, hand over and archive the Project. */
export type ProjectReach = 'none' | 'read' | 'message';

/** A Project no one opened: neither other Projects, Bots nor chats reach it. */
export const SEALED_PROJECT_ACCESS: ProjectAccess = {
  projects: {},
  bots: {},
  personalMemory: true,
  workspaceMemory: true,
  library: true,
};

/** What one Bot reaches; `reachOf` in the sidecar is what enforces it. */
export function botReach(access: ProjectAccess, botId: string): ProjectReach {
  if (access.closedBots?.includes(botId)) return 'none';
  return Object.hasOwn(access.bots, botId) ? access.bots[botId] : (access.otherBots ?? 'none');
}

export type ProjectAccessChange =
  | { kind: 'project'; projectId: string; reach: ProjectReach }
  | { kind: 'bot'; botId: string; reach: ProjectReach }
  | {
      kind: 'use';
      use: 'personalMemory' | 'workspaceMemory' | 'library';
      enabled: boolean;
    };

export type ProjectRoleModel = z.infer<typeof projectRoleModelSchema>;
export type ProjectNotify = z.infer<typeof projectNotifySchema>;
export type ProjectPreferenceChange = z.infer<typeof projectPreferenceChangeSchema>;
export type ProjectRole = Extract<ProjectPreferenceChange, { kind: 'model' }>['role'];

export type ProjectUsage = z.infer<typeof projectUsageSchema>;
export type ProjectContext = z.infer<typeof projectContextSchema>;
export type ProjectEnvironment = z.infer<typeof projectEnvironmentSchema>;
export type ProjectEnvironmentChange = Extract<
  ProjectPreferenceChange,
  { kind: 'base' | 'add-folder' | 'remove-folder' }
>;
export type ProjectContextItem = ProjectContext['every'][number];
export type ProjectContextNote = ProjectContext['notes'][number];
export type ProjectMemoryProposal = z.infer<typeof projectMemoryProposalSchema>;
export type FirstMateMemoryView = z.infer<typeof firstMateMemoryViewSchema>;
export type FirstMateMigrationPreview = z.infer<typeof firstMateMigrationPreviewSchema>;
export type FirstMateMigrationOutcome = z.infer<typeof firstMateMigrationOutcomeSchema>;
export type FirstMateUncertainEntry = z.infer<typeof firstMateUncertainEntrySchema>;

export type ProjectContextChange =
  /** What should be true when the Project is done. The lead is told. */
  | { kind: 'goal'; text: string }
  | { kind: 'pin'; path: string; pinned: boolean }
  /** Without `path` it adds a note; with it, it rewrites one the user wrote. */
  | { kind: 'note'; path?: string; title: string; body: string; baseVersion?: string }
  /** One entry a line, replacing TEAM.md's rules. */
  | { kind: 'instructions' | 'lead-instructions'; text: string; baseVersion: string }
  /** Replaces this Project's private FirstMateMemory.md (strict 2,000 Unicode code-point limit). */
  | { kind: 'first-mate-memory'; text: string; baseVersion: string }
  | {
      kind: 'remember';
      text: string;
      format?: ProjectMemoryFields;
      replaces?: string;
      baseVersion?: string;
    }
  | { kind: 'forget'; text: string; baseVersion?: string }
  | { kind: 'tidy-every'; days: ProjectTidyDays | null }
  | { kind: 'tidy-now' }
  | { kind: 'tidy-undo' }
  | { kind: 'memory-proposal'; id: string; approve: boolean }
  | {
      kind: 'memory-cleanup';
      baseVersion: string;
      libraryVersion: string;
      draft: ProjectMemoryDraft;
      proposalId?: string;
    }
  | { kind: 'memory-cleanup-undo'; baseVersion: string }
  /** Brings back a line a tidy-up or the lead took out. */
  | { kind: 'restore'; text: string };

export const PROJECT_TIDY_DAYS = [1, 3, 7] as const;
export type ProjectTidyDays = (typeof PROJECT_TIDY_DAYS)[number];

export type ProjectView = z.infer<typeof projectViewSchema>;

export type ProjectDetailView = z.infer<typeof projectDetailViewSchema>;

export type ProjectCleanupPreviewEntry = z.infer<typeof projectCleanupPreviewEntrySchema>;

export type UnreadableProject = z.infer<typeof unreadableProjectSchema>;
export type ProjectFileEntry = z.infer<typeof projectFileEntrySchema>;

export interface ProjectConditionInput {
  id: string;
  title: string;
  kind:
    | 'reproduction'
    | 'fix-verification'
    | 'independent-review'
    | 'merge-proof'
    | 'report-delivery'
    | 'custom';
  /** Task id to bind this condition to; pass `null` to unbind to project-level scope. */
  boundTaskId?: string | null;
  independentOfFixSource?: boolean;
  independentOfDoneWhenChange?: boolean;
}

export type ProjectReviewCandidateInput = z.infer<typeof projectReviewCandidateInputSchema>;

export type ProjectMergeProofInput = z.infer<typeof projectMergeProofInputSchema>;

export type ProjectConditionEvidenceInput = z.infer<typeof projectConditionEvidenceInputSchema>;

export type ProjectTaskCommitContributorInput = z.infer<typeof projectTaskCommitContributorSchema>;

/** The icons and colours a Project can wear. */
export const PROJECT_ICONS = [
  'connected-nodes',
  'zap',
  'book',
  'monitor',
  'boxes',
  'lightbulb',
  'globe',
  'shield-check',
] as const;
export const PROJECT_HUES = ['blue', 'green', 'amber', 'violet', 'orange', 'red'] as const;

export interface ProjectMark {
  icon: (typeof PROJECT_ICONS)[number];
  hue: (typeof PROJECT_HUES)[number];
}

export type ProjectCommand =
  | { type: 'projects.list'; clientProtocolVersion?: number }
  | {
      type: 'project.create';
      requestId: string;
      name: string;
      goal: string;
      cwd: string;
      lead: { provider: ProviderKind; modelId?: string };
      mark?: ProjectMark;
      clientProtocolVersion?: number;
    }
  | { type: 'project.read'; requestId: string; projectId: string; clientProtocolVersion?: number }
  | {
      type: 'project.detail.read';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.cleanup.preview';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.dispatch.read';
      requestId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.dispatch.set';
      requestId: string;
      /** Null returns to the starting levels. */
      levels?: DispatchSettings['levels'] | null;
      review?: boolean;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.cleanup.set';
      requestId: string;
      projectId: string;
      enabled: boolean;
      scope?: 'merged-task-resources-v1' | 'merged-task-resources-v2';
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  /** How the sidebar shows the Project. An absent field stays as it is. */
  | {
      type: 'project.look.set';
      requestId: string;
      projectId: string;
      pinned?: boolean;
      mark?: ProjectMark;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.access.set';
      requestId: string;
      projectId: string;
      change: ProjectAccessChange;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.preferences.set';
      requestId: string;
      projectId: string;
      change: ProjectPreferenceChange;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.rename';
      requestId: string;
      projectId: string;
      name: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  /** Another model carries on in the lead's chat; another harness leads from a new chat on its next wake. */
  | {
      type: 'project.lead.set';
      requestId: string;
      projectId: string;
      lead: { provider: ProviderKind; modelId?: string };
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.archive';
      requestId: string;
      projectId: string;
      archived: boolean;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.delete';
      requestId: string;
      projectId: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.files.list';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  /** The user approves the screens a task drew; the tasks built on them may then start. */
  | {
      type: 'project.design.approve';
      requestId: string;
      projectId: string;
      taskId: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  /** The user's message to the lead, delivered on its next wake. */
  | {
      type: 'project.message';
      requestId: string;
      projectId: string;
      text: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  /**
   * The user's words to every worker at work in the Project, past the lead.
   * Repeating a `messageId` sends only to those it failed to reach.
   */
  | {
      type: 'project.tell';
      requestId: string;
      projectId: string;
      messageId: string;
      text: string;
      /** Refused when the sidecar no longer remembers the first send. */
      retry?: boolean;
      clientProtocolVersion?: number;
    }
  /** Answers a "Waiting on you" item with one of its options, or the user's own words. */
  | {
      type: 'project.answer';
      requestId: string;
      projectId: string;
      waitingId: string;
      answer: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.worker.continue';
      requestId: string;
      projectId: string;
      workerId: string;
      clientProtocolVersion?: number;
    }
  /** The user accepts a task DROIDEX finished by itself. */
  | {
      type: 'project.task.accept';
      requestId: string;
      projectId: string;
      taskId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.conditions.update';
      requestId: string;
      projectId: string;
      expectedRevision: number;
      conditions: ProjectConditionInput[];
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.evidence.record';
      requestId: string;
      projectId: string;
      conditionId: string;
      evidence: ProjectConditionEvidenceInput;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.merge_proof.verify';
      requestId: string;
      projectId: string;
      conditionId: string;
      mergeProof: ProjectMergeProofInput;
      forTaskId?: string;
      forTaskRevision: number;
      forConditionRevision: number;
      note?: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.task_commit.record';
      requestId: string;
      projectId: string;
      taskId: string;
      commit: string;
      contributor?: ProjectTaskCommitContributorInput;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.restriction.decide';
      requestId: string;
      projectId: string;
      expectedRevision: number;
      restrictionId: string;
      decision: 'confirm-block' | 'narrow' | 'revoke';
      verbatim: string;
      narrowedKinds?: (
        | 'local-only'
        | 'no-cloud'
        | 'no-outbound'
        | 'no-network'
        | 'no-delete'
        | 'no-merge'
        | 'no-publish'
      )[];
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.restriction.retry_save';
      requestId: string;
      projectId: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.plan.read';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      /** A worker's newest to-do list, for one older than the history the window holds. */
      type: 'project.worker.plan.read';
      requestId: string;
      projectId: string;
      appSessionId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.worker.diff.read';
      requestId: string;
      projectId: string;
      workerId: string;
    }
  | {
      type: 'project.environment.read';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.context.read';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
      memoryDraft?: ProjectMemoryDraft;
    }
  | {
      type: 'project.notes.search';
      requestId: string;
      projectId: string;
      query: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.usage.read';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.context.change';
      requestId: string;
      projectId: string;
      change: ProjectContextChange;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.file.read';
      requestId: string;
      projectId: string;
      path: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.file.write';
      requestId: string;
      projectId: string;
      path: string;
      content: string;
      /** The version the edit started from; a newer file refuses the write. */
      baseVersion?: string;
      expectedRevision?: number;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.memory_migration.preview';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.memory_migration.run';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.memory_migration.undo';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    }
  | {
      type: 'project.memory_migration.downgrade';
      requestId: string;
      projectId: string;
      clientProtocolVersion?: number;
    };

export type ProjectEvent = z.infer<typeof projectEventSchema>;
