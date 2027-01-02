import { z } from 'zod/v3';
import { PROJECT_MEMORY_CATEGORIES } from '../projectMemory.js';
import {
  PROJECT_HUES,
  PROJECT_ICONS,
  PROJECT_TASK_STATES,
  PROJECT_WAITING_KINDS,
  PROJECT_WORKER_STATES,
  WORK_KINDS,
  WORK_LEVELS,
} from '../projects.js';
import {
  computerAccessSchema,
  finiteNum,
  nonEmptyStr,
  nonNegInt,
  reasoningEffortSchema,
} from './primitives.js';
import { providerKindSchema } from './providers.js';

const workerId = z.string().regex(/^W[1-9]\d*$/);

/** What a login had left when a model was weighed. `left` is a percentage. */
const routeAllowanceSchema = z.object({
  state: z.enum(['room', 'conserve', 'near-floor', 'spent', 'extra-usage', 'unknown']),
  left: finiteNum.optional(),
  resetsAt: finiteNum.optional(),
});

export const workerRouteSchema = z.object({
  kind: z.enum(WORK_KINDS),
  level: z.enum(WORK_LEVELS),
  levelBy: z.enum(['kind', 'lead', 'strongest-asked', 'named-model', 'redo']),
  /** `levelBy` as one sentence. */
  levelWhy: nonEmptyStr,
  /** The model's name. Its id and harness are the worker's own. */
  model: nonEmptyStr,
  modelBy: z.enum([
    'level',
    'other-level',
    'unplaced',
    'named-model',
    'named-harness',
    'stop-choice',
    'moved',
  ]),
  /** `modelBy` and what decided between the models there, as one or two sentences. */
  modelWhy: nonEmptyStr,
  /** The level the model came from, when `level` itself had none to take the work. */
  servedLevel: z.enum(WORK_LEVELS).optional(),
  allowance: routeAllowanceSchema.optional(),
  /** The other models weighed, and why each lost. */
  others: z.array(
    z.object({
      model: nonEmptyStr,
      harness: providerKindSchema,
      allowance: routeAllowanceSchema,
      why: nonEmptyStr,
    }),
  ),
  /** Signed-in models that are in no level. */
  unplaced: nonNegInt,
  basis: nonEmptyStr.optional(),
  /** Why the lead built this without a plan first, in its own words. */
  skippedPlan: nonEmptyStr.optional(),
  /** Set on a redo with a stronger model: the attempt it replaces, and 1 for the first redo. */
  redo: z.object({ of: workerId, count: nonNegInt }).optional(),
  at: finiteNum,
});

const levelModels = z.array(nonEmptyStr).max(100);
export const dispatchSettingsSchema = z.object({
  /** The user changed the levels, so only newer versions of what is in them join. */
  own: z.boolean(),
  /** Whether finished work gets a review step. */
  review: z.boolean(),
  levels: z.object({
    premium: levelModels,
    high: levelModels,
    medium: levelModels,
    low: levelModels,
  }),
});

export const projectRemoteCleanupSchema = z
  .object({
    state: z.enum(['checking', 'deleted', 'restored', 'kept']),
    repository: nonEmptyStr,
    branch: nonEmptyStr,
    head: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    reason: nonEmptyStr.optional(),
  })
  .strict();

export const projectWorkerViewSchema = z.object({
  id: workerId,
  title: nonEmptyStr,
  label: nonEmptyStr,
  harness: providerKindSchema,
  modelId: nonEmptyStr.optional(),
  appSessionId: nonEmptyStr.optional(),
  state: z.enum(PROJECT_WORKER_STATES),
  pullRequestUrl: nonEmptyStr.optional(),
  pauseReason: nonEmptyStr.optional(),
  canContinue: z.literal(true).optional(),
  lastReport: z.string().optional(),
  missingReport: nonEmptyStr.optional(),
  reportedAt: finiteNum.optional(),
  changedFiles: nonNegInt.optional(),
  baseCommit: nonEmptyStr.optional(),
  route: workerRouteSchema.optional(),
  remoteCleanup: projectRemoteCleanupSchema.optional(),
  cleanup: z
    .discriminatedUnion('state', [
      z.object({ state: z.literal('kept'), reason: nonEmptyStr }),
      z.object({ state: z.literal('removed'), bytes: finiteNum }),
    ])
    .optional(),
});

/** A spec document or design canvas this task explicitly builds on. */
export const projectTaskBasisSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('artifact'),
      artifactId: nonEmptyStr,
      title: nonEmptyStr,
      taskId: nonEmptyStr.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('canvas'),
      canvasId: nonEmptyStr,
      title: nonEmptyStr,
      taskId: nonEmptyStr.optional(),
      appSessionId: nonEmptyStr.optional(),
    })
    .strict(),
]);

export const projectTaskViewSchema = z.object({
  id: nonEmptyStr,
  title: nonEmptyStr,
  workers: z.array(projectWorkerViewSchema),
  resolvedSummary: nonEmptyStr.optional(),
  resolvedAt: finiteNum.optional(),
  /** Done only in that it is closed: the work will not be made. */
  cancelled: z.literal(true).optional(),
  /** DROIDEX finished it from its merged pull request; the user has not accepted it. */
  unaccepted: z.literal(true).optional(),
  state: z.enum(PROJECT_TASK_STATES),
  /** The tasks this one builds on, by id, and those of them still unfinished. */
  dependsOn: z.array(nonEmptyStr).optional(),
  waitsFor: z.array(nonEmptyStr).optional(),
  /** Explicit spec documents or design canvases this task builds on. */
  basis: z.array(projectTaskBasisSchema).optional(),
  /** Set on a task that draws the screens the user approves before they are built. */
  design: z
    .object({
      workerId: nonEmptyStr,
      canvasId: nonEmptyStr.optional(),
      approvedAt: finiteNum.optional(),
    })
    .optional(),
});

/** What tapping an option does. `label` is the answer to send back. */
export const projectChoiceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('run'),
    label: nonEmptyStr,
    harness: providerKindSchema,
    model: nonEmptyStr,
    /** Set when the choice moves the lead rather than a task's work. */
    lead: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal('wait'), label: nonEmptyStr, until: finiteNum.optional() }),
  z.object({ kind: z.literal('keep-paused'), label: nonEmptyStr }),
]);

/** Tasks one spent allowance keeps from starting. */
export const projectStoppedStartSchema = z.object({
  /** Also the id of the waiting item, while the user is being asked. */
  id: nonEmptyStr,
  tasks: z.array(nonEmptyStr),
  level: z.enum(WORK_LEVELS),
  harness: providerKindSchema,
  resetsAt: finiteNum.optional(),
  decision: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('asking') }),
    z.object({ kind: z.literal('wait') }),
    z.object({ kind: z.literal('run'), harness: providerKindSchema, model: nonEmptyStr }),
  ]),
});

export const projectWaitingSchema = z
  .object({
    id: nonEmptyStr,
    kind: z.enum(PROJECT_WAITING_KINDS),
    taskId: nonEmptyStr.optional(),
    workerId: workerId.optional(),
    text: z.string(),
    options: z.array(z.string()),
    /** What each option does, in the same order, when DROIDEX carries it out. */
    choices: z.array(projectChoiceSchema).optional(),
    /** The worker's own request a gate holds, so whoever sees the gate can read it. */
    request: z
      .object({
        requestId: nonEmptyStr,
        detail: z.string(),
        diff: z.string().optional(),
        access: computerAccessSchema.optional(),
      })
      .optional(),
    command: nonEmptyStr.optional(),
    createdAt: finiteNum,
  })
  .refine((item) => item.command === undefined || item.kind === 'gate');

export const projectPlanTaskSchema = z.object({
  id: nonEmptyStr,
  title: z.string(),
  owner: z.string(),
  /** Named for this task, as every plan up to 1.8.4 did. Without it, DROIDEX chooses. */
  harness: providerKindSchema.optional(),
  order: finiteNum,
  dependsOn: z.array(nonEmptyStr).optional(),
  reviews: nonEmptyStr.optional(),
  doneWhen: z.string(),
  assumptions: z.array(z.string()),
});

export const projectPlanSchema = z.object({
  goal: z.string(),
  tasks: z.array(projectPlanTaskSchema),
});

export const projectLeadSchema = z.object({
  provider: providerKindSchema,
  modelId: nonEmptyStr.optional(),
  appSessionId: nonEmptyStr.optional(),
});

export const startedLeadSchema = projectLeadSchema.extend({ appSessionId: nonEmptyStr });

export const projectOverviewEvidenceSchema = z.object({
  conditionId: nonEmptyStr,
  kind: nonEmptyStr,
  summary: z.string(),
  openRef: nonEmptyStr.optional(),
  recordedAt: finiteNum,
});

export const projectOverviewNextWaitSchema = z.object({
  kind: z.enum(['user', 'worker', 'reviewer', 'wake', 'none']),
  label: z.string(),
  etaMs: finiteNum.nullable(),
  etaUnknown: z.boolean(),
});

export const projectOverviewSchema = z.object({
  protocolVersion: nonNegInt,
  conditionsSatisfied: nonNegInt,
  conditionsTotal: nonNegInt,
  projectLevelConditionsCount: nonNegInt.optional(),
  projectLevelConditionsSatisfied: nonNegInt.optional(),
  latestVerifiedEvidence: projectOverviewEvidenceSchema.optional(),
  nextWaitTarget: projectOverviewNextWaitSchema,
  needsUserDecision: z.boolean(),
  activeRestrictionCount: nonNegInt,
  ruleRevision: nonNegInt,
  unsavedRestrictionHold: nonEmptyStr.optional(),
  hasNewCommitsAfterVerification: z.boolean(),
  cleanupPreviewSummary: z
    .object({
      eligibleCount: nonNegInt,
      retainCount: nonNegInt,
      unverifiableCount: nonNegInt,
    })
    .optional(),
  quarantinedCount: nonNegInt,
  downgradeProtected: z.boolean(),
});

const grantSchema = z.enum(['read', 'message']);

/** Who outside a Project may reach it, and what it may use itself. */
export const projectAccessSchema = z.object({
  /** By Project id. One that is not named reaches nothing. */
  projects: z.record(nonEmptyStr, grantSchema),
  bots: z.record(nonEmptyStr, grantSchema),
  /** What a Bot not named here reaches, also one added later: set on a Project a Bot started. */
  otherBots: grantSchema.optional(),
  /** The Bots the user shut out of a Project whose `otherBots` would let them in. */
  closedBots: z.array(nonEmptyStr).optional(),
  personalMemory: z.boolean(),
  /** What other chats in the same folder noted. */
  workspaceMemory: z.boolean(),
  /** Library files that belong to no Project. */
  library: z.boolean(),
});

export const projectMarkSchema = z
  .object({ icon: z.enum(PROJECT_ICONS), hue: z.enum(PROJECT_HUES) })
  .strict();

/** A model the Project's own settings put a role on. */
export const projectRoleModelSchema = z
  .object({
    provider: providerKindSchema,
    modelId: nonEmptyStr,
    /** Absent, the work's level sets it. */
    effort: reasoningEffortSchema.optional(),
  })
  .strict();

/** A role the Project names no model for is placed as every Project's work is. */
export const projectModelsSchema = z
  .object({
    workers: projectRoleModelSchema.optional(),
    reviewers: projectRoleModelSchema.optional(),
    design: projectRoleModelSchema.optional(),
  })
  .strict();

/** When a Project notifies the user. Absent, on every update. */
export const projectNotifySchema = z.enum(['needs', 'done', 'off']);

export const projectUnattendedSchema = z.object({
  startedAt: finiteNum,
  endedAt: finiteNum.optional(),
  approved: z.array(z.string()).max(5),
  approvalCount: nonNegInt,
});

/** One setting changed; null goes back to the default. */
export const projectPreferenceChangeSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('model'),
      role: z.enum(['workers', 'reviewers', 'design']),
      model: projectRoleModelSchema.nullable(),
    })
    .strict(),
  z.object({ kind: z.literal('notify'), notify: projectNotifySchema.nullable() }).strict(),
  z.object({ kind: z.literal('unattended'), enabled: z.boolean() }).strict(),
  /** Whether a member's steps run without the lead, apart from those that wait for the user. */
  z.object({ kind: z.literal('auto-approve'), enabled: z.boolean() }).strict(),
  /** A full ref new tasks start from. Null goes back to the Project branch. */
  z.object({ kind: z.literal('base'), branch: nonEmptyStr.nullable() }).strict(),
  z.object({ kind: z.literal('add-folder'), path: nonEmptyStr }).strict(),
  z.object({ kind: z.literal('remove-folder'), path: nonEmptyStr }).strict(),
]);

export const projectEnvironmentSchema = z.object({
  /** The Project's own folder. */
  folder: nonEmptyStr,
  /** The Project branch, where its pull requests merge. */
  branch: nonEmptyStr.optional(),
  /** The full ref new tasks start from, where it is not the Project branch. */
  base: nonEmptyStr.optional(),
  baseMissing: z.boolean().optional(),
  branches: z.array(nonEmptyStr),
  folders: z.array(z.object({ path: nonEmptyStr, missing: z.boolean() })),
  /** The checkouts of unfinished tasks. */
  copies: z.array(z.object({ taskId: nonEmptyStr, title: z.string(), path: nonEmptyStr })),
});

export const projectViewSchema = z
  .object({
    id: nonEmptyStr,
    name: nonEmptyStr,
    goal: z.string(),
    cwd: nonEmptyStr,
    folder: nonEmptyStr,
    integrationBranch: nonEmptyStr.optional(),
    autoCleanup: z.literal(false).optional(),
    cleanupAuthorized: z.literal(true).optional(),
    cleanupRemoteAuthorized: z.literal(true).optional(),
    /** Absent, it is on. */
    autoApprove: z.literal(false).optional(),
    unattended: projectUnattendedSchema.optional(),
    /** Absent, the Project is closed: `SEALED_PROJECT_ACCESS`. */
    access: projectAccessSchema.optional(),
    pinned: z.literal(true).optional(),
    mark: projectMarkSchema.optional(),
    models: projectModelsSchema.optional(),
    notify: projectNotifySchema.optional(),
    lead: projectLeadSchema,
    earlierLeads: z.array(startedLeadSchema).optional(),
    tasks: z.array(projectTaskViewSchema),
    waiting: z.array(projectWaitingSchema),
    stoppedStarts: z.array(projectStoppedStartSchema).optional(),
    overview: projectOverviewSchema.optional(),
    createdAt: finiteNum,
    updatedAt: finiteNum,
    archivedAt: finiteNum.optional(),
    /** Archived by an import until the user continues it, rather than put away by them. */
    paused: z.literal(true).optional(),
  })
  .refine((project) => {
    const leadIds = (project.earlierLeads ?? []).map((lead) => lead.appSessionId);
    if (project.lead.appSessionId !== undefined) leadIds.push(project.lead.appSessionId);
    const workerIds = project.tasks.flatMap((task) => task.workers.map((worker) => worker.id));
    return new Set(leadIds).size === leadIds.length && new Set(workerIds).size === workerIds.length;
  });

export const projectFileEntrySchema = z.object({
  path: nonEmptyStr,
  version: nonEmptyStr,
  updatedAt: finiteNum,
});

const result = z.object({ requestId: nonEmptyStr });
const success = result.extend({ ok: z.literal(true) });
const failure = result.extend({ ok: z.literal(false), error: nonEmptyStr });

/** A saved Project this version cannot read. Its data stays as it is at `path`. */
export const unreadableProjectSchema = z.object({
  id: nonEmptyStr,
  name: nonEmptyStr,
  reason: nonEmptyStr,
  path: nonEmptyStr,
});

export const projectsSnapshotSchema = z.object({
  type: z.literal('projects.snapshot'),
  projects: z.array(projectViewSchema),
  /** Absent from a laptop older than the browser that Remote shows it in. */
  unreadable: z.array(unreadableProjectSchema).optional(),
});
export const projectToldSchema = z.object({
  workerId: nonEmptyStr,
  title: z.string(),
  /** `maybe`: it may have landed, so it is never sent again. */
  outcome: z.enum(['sent', 'maybe', 'failed']),
  error: z.string().optional(),
});

export const projectResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.result'),
    project: projectViewSchema.optional(),
    dispatch: dispatchSettingsSchema.optional(),
    told: z.array(projectToldSchema).optional(),
  }),
  failure.extend({ type: z.literal('project.result') }),
]);
export const projectFilesResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.files.result'),
    files: z.array(projectFileEntrySchema),
  }),
  failure.extend({ type: z.literal('project.files.result') }),
]);
export const projectPlanResultSchema = z.discriminatedUnion('ok', [
  success.extend({ type: z.literal('project.plan.result'), plan: projectPlanSchema.nullable() }),
  failure.extend({ type: z.literal('project.plan.result') }),
]);
export const projectWorkerPlanResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.worker.plan.result'),
    /** The `todos` snapshot text; null when the worker never listed steps. */
    todos: z.string().nullable(),
  }),
  failure.extend({ type: z.literal('project.worker.plan.result') }),
]);
const gitCommit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const projectWorkerDiffSchema = z.union([
  z.object({ cwd: nonEmptyStr, since: gitCommit }),
  z.object({ cwd: nonEmptyStr, range: z.object({ base: gitCommit, head: gitCommit.optional() }) }),
]);
export const projectWorkerDiffResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.worker.diff.result'),
    diff: projectWorkerDiffSchema.nullable(),
  }),
  failure.extend({ type: z.literal('project.worker.diff.result') }),
]);
export const projectFileResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.file.result'),
    path: nonEmptyStr,
    content: z.string(),
    version: nonEmptyStr,
  }),
  failure.extend({ type: z.literal('project.file.result') }),
]);

/** The Project's memory tidy-up: its schedule, what it took out, and whether one can be undone. */
const projectTidySchema = z.object({
  /** Absent, it tidies only when the user asks. */
  everyDays: nonNegInt.optional(),
  nextAt: finiteNum.optional(),
  lastAt: finiteNum.optional(),
  /** The lead was asked then and has not answered. */
  askedAt: finiteNum.optional(),
  /** The lead had a day to answer and did not. */
  unanswered: z.boolean().optional(),
  canUndo: z.boolean().optional(),
  /** Lines a tidy-up or the lead took out of memory, newest first. */
  removed: z.array(z.object({ text: z.string(), at: finiteNum })),
});

const layerUsage = z.object({ bytes: nonNegInt, entries: nonNegInt });
const memoryUsage = z.object({
  global: nonNegInt,
  projectLibrary: nonNegInt,
  project: nonNegInt,
  total: nonNegInt,
  rules: layerUsage,
  leadRules: layerUsage,
  decisions: layerUsage,
});
const memoryLayer = z.enum(['rules', 'leadRules', 'decisions']);
const memoryCleanupEntry = z.object({
  id: nonEmptyStr,
  layer: memoryLayer,
  text: z.string(),
  source: z.string(),
  original: z.string().optional(),
});
const memoryEntryProposal = z
  .object({
    id: nonEmptyStr,
    baseVersion: nonEmptyStr,
    layer: memoryLayer,
    text: z.string(),
    stored: z.string(),
    replaces: z.string().optional(),
  })
  .strict();
export const projectMemoryCleanupTextSchema = z
  .object({
    rules: z.string().max(100_000),
    leadRules: z.string().max(100_000),
    decisions: z.string().max(100_000),
  })
  .strict();
const memoryDraft = projectMemoryCleanupTextSchema.extend({
  privateEntries: z.array(nonEmptyStr).max(2000),
  discardEntries: z.array(nonEmptyStr).max(2000),
});
export const projectMemoryProposalSchema = z.union([
  memoryEntryProposal,
  z
    .object({ id: nonEmptyStr, baseVersion: nonEmptyStr, draft: projectMemoryCleanupTextSchema })
    .strict(),
]);

export const firstMateMemoryViewSchema = z.object({
  content: z.string(),
  version: nonEmptyStr,
  chars: nonNegInt,
  maxChars: nonNegInt,
  displayPath: nonEmptyStr,
  problem: z.string().optional(),
  privateArchiveCount: nonNegInt.optional(),
  canUndoMigration: z.boolean().optional(),
  migrationNeeded: z.boolean().optional(),
});

export const firstMateUncertainEntrySchema = z.object({
  id: nonEmptyStr,
  source: nonEmptyStr,
  reason: nonEmptyStr,
  preview: z.string(),
  text: z.string(),
});

export const firstMateMigrationProjectPreviewSchema = z.object({
  projectId: nonEmptyStr,
  projectName: z.string(),
  targetSegment: nonEmptyStr,
  targetDisplayPath: nonEmptyStr,
  leadRulesCount: nonNegInt,
  privateHandoffNotes: z.array(nonEmptyStr),
  uncertainEntries: z.array(firstMateUncertainEntrySchema),
  candidateMemory: z.string(),
  charCount: nonNegInt,
  maxChars: nonNegInt,
  overLimit: z.boolean(),
  alreadyMigrated: z.boolean(),
});

export const firstMateMigrationPreviewSchema = z.object({
  needed: z.boolean(),
  projectsRoot: nonEmptyStr,
  projects: z.array(firstMateMigrationProjectPreviewSchema),
  unassigned: z.array(firstMateUncertainEntrySchema),
  canUndo: z.boolean(),
});

export const firstMateMigrationOutcomeSchema = z.object({
  status: z.enum([
    'not-needed',
    'already-completed',
    'completed',
    'rolled-back',
    'undone',
    'downgraded',
  ]),
  migratedProjects: nonNegInt,
  skippedOverLimitProjects: nonNegInt,
  preservedUncertainCount: nonNegInt,
  restoredProjects: nonNegInt.optional(),
  backupDisplayPath: nonEmptyStr.optional(),
  error: z.string().optional(),
});

export const projectContextSchema = z.object({
  tidy: projectTidySchema,
  memoryBudget: memoryUsage.optional(),
  memoryProblems: z.array(z.string()).optional(),
  firstMateMemory: firstMateMemoryViewSchema.optional(),
  leadInstructions: z.string().optional(),
  memoryProposal: memoryEntryProposal.omit({ stored: true }).optional(),
  memoryCleanup: z
    .object({
      version: nonEmptyStr,
      libraryVersion: nonEmptyStr,
      entries: z.array(memoryCleanupEntry),
      proposal: z.object({ id: nonEmptyStr, draft: memoryDraft.optional() }).optional(),
      appliedAt: finiteNum.optional(),
    })
    .optional(),
  memoryCleanupPreview: z
    .object({
      usage: memoryUsage,
      problems: z.array(z.string()),
      entries: z.array(
        memoryCleanupEntry.extend({
          action: z.enum(['keep', 'merge', 'archive', 'delete']),
          replacement: z.string().optional(),
          shared: z.boolean(),
        }),
      ),
    })
    .optional(),
  /** The estimate for `every` as it is sent. */
  tokens: nonNegInt,
  /** Absent when TEAM.md cannot be edited here. */
  teamVersion: nonEmptyStr.optional(),
  instructions: z.string(),
  memory: z.array(z.string()),
  memoryDetails: z
    .record(
      z.object({
        category: z.enum(PROJECT_MEMORY_CATEGORIES),
        source: z.string(),
        at: finiteNum,
        original: z.string().optional(),
        authorship: z.enum(['user', 'lead']).optional(),
        lifetime: z.enum(['lasting', '30-days', '7-days']).optional(),
        lastUsedAt: finiteNum.optional(),
      }),
    )
    .optional(),
  /** What every task's worker is sent, in order. An empty `text` sends nothing. */
  every: z.array(
    z.object({
      kind: z.enum(['instructions', 'memory', 'note', 'index', 'global']),
      title: z.string(),
      path: nonEmptyStr.optional(),
      by: z.string().optional(),
      updatedAt: finiteNum.optional(),
      tokens: nonNegInt,
      text: z.string(),
    }),
  ),
  /** PLAN.md and every note. */
  notes: z.array(
    z.object({
      path: nonEmptyStr,
      title: z.string(),
      by: z.string().optional(),
      updatedAt: finiteNum,
      tokens: nonNegInt,
      pinned: z.boolean(),
      /** The user wrote it, so it can be edited. */
      yours: z.boolean(),
      body: z.string().optional(),
      version: nonEmptyStr.optional(),
    }),
  ),
  /** Briefs and handoffs, which only their own task and the lead read. */
  tasks: z.array(
    z.object({
      taskId: nonEmptyStr,
      files: z.array(
        z.object({
          path: nonEmptyStr,
          kind: z.enum(['brief', 'handoff']),
          temporary: z.enum(['active', 'ended']).optional(),
          workerId: workerId.optional(),
          updatedAt: finiteNum,
          tokens: nonNegInt,
        }),
      ),
    }),
  ),
});

export const projectContextResultSchema = z.discriminatedUnion('ok', [
  success.extend({ type: z.literal('project.context.result'), context: projectContextSchema }),
  failure.extend({ type: z.literal('project.context.result') }),
]);

export const projectNotesResultSchema = z.discriminatedUnion('ok', [
  success.extend({ type: z.literal('project.notes.result'), paths: z.array(nonEmptyStr) }),
  failure.extend({ type: z.literal('project.notes.result') }),
]);

export const projectEnvironmentResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.environment.result'),
    environment: projectEnvironmentSchema,
  }),
  failure.extend({ type: z.literal('project.environment.result') }),
]);

/** Tokens the ledger counted; null where nothing was, which is not zero. */
const spent = nonNegInt.nullable();

export const projectUsageSchema = z.object({
  /** Whether the harness logs are all read yet. */
  sync: z.enum(['ready', 'indexing', 'error']),
  total: spent,
  /** Some records lack a count, so the numbers are a minimum. */
  partial: z.boolean(),
  /** Chats with no record at all, which the numbers leave out. */
  unrecorded: nonNegInt,
  agents: z.array(z.object({ harness: providerKindSchema, tokens: spent })),
  models: z.array(
    z.object({ harness: providerKindSchema, model: nonEmptyStr.nullable(), tokens: spent }),
  ),
  /** `lead`, a task id, or `earlier` for chats no task can be named for. They add up to `total`. */
  parts: z.array(z.object({ part: nonEmptyStr, tokens: spent })),
});

export const projectUsageResultSchema = z.discriminatedUnion('ok', [
  success.extend({ type: z.literal('project.usage.result'), usage: projectUsageSchema }),
  failure.extend({ type: z.literal('project.usage.result') }),
]);

export const projectCleanupPreviewEntrySchema = z.object({
  resourceKind: z
    .enum([
      'worktree',
      'local-branch',
      'remote-branch',
      'dependencies',
      'build',
      'temporary',
      'test-instance',
    ])
    .optional(),
  canonicalPath: nonEmptyStr,
  branch: nonEmptyStr,
  verdict: z.enum(['eligible-candidate', 'retain', 'unverifiable-retain']),
  allowedToDeleteInBatch1: z.literal(false),
  missingPermission: z.literal('separate-delete-authorization').nullable(),
  retainReasons: z.array(z.string()),
  evidenceLocations: z.array(z.string()),
  estimatedLogicalBytes: nonNegInt,
  actualReclaimedBytesReported: z.null(),
  recheckTrigger: nonEmptyStr,
  fingerprintsUnchanged: z.boolean(),
  errorCode: nonEmptyStr.nullable(),
});

export const projectDetailConditionSchema = z.object({
  id: nonEmptyStr,
  title: nonEmptyStr,
  kind: z.enum([
    'reproduction',
    'fix-verification',
    'independent-review',
    'merge-proof',
    'report-delivery',
    'custom',
  ]),
  conditionRevision: nonNegInt,
  status: z.enum(['pending', 'satisfied', 'stale', 'needs-check']),
  scope: z.enum(['task', 'project']).optional(),
  scopeNote: z.string().optional(),
  boundTaskId: nonEmptyStr.optional(),
  boundTaskRevision: nonNegInt.optional(),
  invalidatedReason: nonEmptyStr.optional(),
  evidenceCount: nonNegInt,
  staleHistoryCount: nonNegInt,
  revokedEvidencePending: z.boolean(),
  latestEvidence: z
    .object({
      id: nonEmptyStr,
      kind: nonEmptyStr,
      forTaskRevision: nonNegInt,
      forConditionRevision: nonNegInt,
      sourceCommit: nonEmptyStr.optional(),
      libraryObjectId: nonEmptyStr.optional(),
      libraryObjectVersion: nonNegInt.optional(),
      note: z.string().optional(),
      recordedAt: finiteNum,
    })
    .optional(),
  updatedAt: finiteNum,
});

export const projectDetailViewSchema = z.object({
  projectId: nonEmptyStr,
  protocolVersion: nonNegInt,
  ruleRevision: nonNegInt,
  conditionRevision: nonNegInt,
  hasGit: z.boolean(),
  conditions: z.array(projectDetailConditionSchema),
  deliveryStages: z.object({
    check: z
      .object({
        status: nonEmptyStr,
        summary: z.string().optional(),
        commit: nonEmptyStr.optional(),
        updatedAt: finiteNum,
      })
      .nullable(),
    merge: z
      .object({
        status: nonEmptyStr,
        summary: z.string().optional(),
        commit: nonEmptyStr.optional(),
        targetRef: nonEmptyStr.optional(),
        updatedAt: finiteNum,
      })
      .nullable(),
    package: z
      .object({ status: nonEmptyStr, summary: z.string().optional(), updatedAt: finiteNum })
      .nullable(),
    release: z
      .object({ status: nonEmptyStr, summary: z.string().optional(), updatedAt: finiteNum })
      .nullable(),
  }),
  decisions: z.array(
    z.object({
      id: nonEmptyStr,
      verbatim: nonEmptyStr,
      messageId: nonEmptyStr,
      source: nonEmptyStr,
      scope: nonEmptyStr,
      kind: z.enum(['restriction', 'clarification', 'revocation', 'note']),
      ruleRevision: nonNegInt,
      status: z.enum(['active', 'pending-clarification', 'superseded', 'revoked']),
      supersedesId: nonEmptyStr.optional(),
      createdAt: finiteNum,
      updatedAt: finiteNum,
    }),
  ),
  restrictions: z.array(
    z.object({
      id: nonEmptyStr,
      verbatim: nonEmptyStr,
      messageId: nonEmptyStr,
      source: nonEmptyStr,
      scope: nonEmptyStr,
      kind: nonEmptyStr,
      ruleRevision: nonNegInt,
      status: z.enum(['active', 'pending-clarification', 'superseded', 'revoked']),
      supersedesId: nonEmptyStr.optional(),
      clarificationPrompt: z.string().optional(),
      createdAt: finiteNum,
      updatedAt: finiteNum,
    }),
  ),
  actionOutcomes: z.array(
    z.object({
      id: nonEmptyStr,
      action: nonEmptyStr,
      taskId: nonEmptyStr.optional(),
      workerId: nonEmptyStr.optional(),
      ruleRevision: nonNegInt,
      outcome: z.enum(['blocked', 'already-sent', 'unknown', 'unconfirmed-stop']),
      reason: z.string(),
      at: finiteNum,
    }),
  ),
  leadDelivery: z
    .object({
      confirmed: z.boolean(),
      leadGeneration: nonNegInt,
      compactionSeq: nonNegInt,
      eventSeqHighWater: nonNegInt,
      invalidatedReason: nonEmptyStr.optional(),
      signalReliability: z.enum(['reliable', 'unreliable']).optional(),
      updatedAt: finiteNum,
    })
    .nullable(),
  routingRationale: z.object({
    summary: z.string(),
    limitReadAt: finiteNum.nullable(),
    limitState: z.enum(['known', 'stale', 'unknown']),
  }),
  diagnostics: z.object({
    quarantinedCount: nonNegInt,
    downgradeProtected: z.boolean(),
    unsavedRestrictionHold: nonEmptyStr.optional(),
  }),
});

export const projectDetailResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.detail.result'),
    detail: projectDetailViewSchema,
  }),
  failure.extend({ type: z.literal('project.detail.result') }),
]);

export const projectCleanupPreviewResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.cleanup.preview.result'),
    projectId: nonEmptyStr,
    readOnly: z.literal(true),
    sideEffects: z.object({
      moved: z.literal(0),
      deleted: z.literal(0),
      unregistered: z.literal(0),
      killedProcesses: z.literal(0),
      pruned: z.literal(0),
    }),
    previews: z.array(projectCleanupPreviewEntrySchema),
  }),
  failure.extend({ type: z.literal('project.cleanup.preview.result') }),
]);

export const projectReviewCandidateInputSchema = z
  .object({
    actorId: nonEmptyStr,
    tool: nonEmptyStr.optional(),
    vendor: nonEmptyStr.optional(),
    model: nonEmptyStr.optional(),
    modelFamily: nonEmptyStr.optional(),
    coveredCommit: nonEmptyStr.optional(),
    coveredTaskRevision: z.number().int().min(1).optional(),
    coveredObjectId: nonEmptyStr.optional(),
    coveredVersion: z.number().int().min(1).optional(),
    coveredSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .optional(),
  })
  .strict();

export const projectMergeProofInputSchema = z
  .object({
    expectedRepo: nonEmptyStr,
    actualRepo: nonEmptyStr,
    expectedTargetRef: nonEmptyStr,
    actualTargetRef: nonEmptyStr,
    expectedSourceCommit: nonEmptyStr,
    expectedTargetParent: nonEmptyStr,
    mergeMethod: z.enum([
      'merge-commit',
      'squash',
      'rebase',
      'cherry-pick',
      'content-match-only',
      'none',
    ]),
    actualFirstParent: nonEmptyStr.nullable(),
    actualSecondParent: nonEmptyStr.nullable(),
    mergeCommit: nonEmptyStr.nullable(),
    resultTree: nonEmptyStr.nullable(),
    contentEqual: z.boolean().optional(),
    provenanceMapping: z
      .object({
        sourceCommit: nonEmptyStr,
        targetCommit: nonEmptyStr,
        trustedReceiptId: nonEmptyStr.optional(),
      })
      .strict()
      .nullable()
      .optional(),
    reconstructionDiffProof: z
      .object({
        rebasedOntoActualParent: nonEmptyStr,
        reconstructedTree: nonEmptyStr,
        exactTreeMatch: z.boolean(),
      })
      .strict()
      .nullable()
      .optional(),
    reachableOnCurrentTarget: z.boolean(),
    revertedOnCurrentTarget: z.boolean(),
    revertCommit: nonEmptyStr.nullable().optional(),
    prState: nonEmptyStr.optional(),
    checkBaselineCommit: nonEmptyStr.nullable().optional(),
    checkCoversMergeCommit: z.boolean().optional(),
    packageReceipt: z
      .object({
        id: nonEmptyStr,
        verified: z.boolean().optional(),
        version: nonEmptyStr.optional(),
      })
      .strict()
      .nullable()
      .optional(),
    releaseReceipt: z
      .object({
        id: nonEmptyStr,
        verified: z.boolean().optional(),
        version: nonEmptyStr.optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();

export const projectConditionEvidenceInputSchema = z
  .object({
    kind: z.enum([
      'verified-repro',
      'verified-before-after-test',
      'independent-review',
      'verified-merge-proof',
      'library-report',
      'check-run',
      'package-receipt',
      'release-receipt',
    ]),
    forTaskId: nonEmptyStr.optional(),
    forTaskRevision: z.number().int().min(1),
    forConditionRevision: z.number().int().min(1),
    sourceCommit: nonEmptyStr.optional(),
    candidateTree: nonEmptyStr.optional(),
    libraryObjectId: nonEmptyStr.optional(),
    libraryObjectVersion: z.number().int().min(1).optional(),
    contentSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i)
      .optional(),
    note: z.string().max(1_000).optional(),
    reviewerCandidate: projectReviewCandidateInputSchema.optional(),
    mergeProofInput: projectMergeProofInputSchema.optional(),
  })
  .strict();

export const projectTaskCommitContributorSchema = z
  .object({
    actorId: nonEmptyStr,
    role: z.enum([
      'initial-author',
      'author',
      'handoff-continuation',
      'conflict-resolver',
      'old-draft-author',
      'integrator-edit',
      'reviewer',
      'worker',
    ]),
    tool: nonEmptyStr,
    vendor: nonEmptyStr.optional(),
    model: nonEmptyStr.optional(),
    modelFamily: nonEmptyStr.optional(),
  })
  .strict();

export const projectMemoryMigrationPreviewResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.memory_migration.preview.result'),
    preview: firstMateMigrationPreviewSchema,
  }),
  failure.extend({ type: z.literal('project.memory_migration.preview.result') }),
]);

export const projectMemoryMigrationResultSchema = z.discriminatedUnion('ok', [
  success.extend({
    type: z.literal('project.memory_migration.result'),
    outcome: firstMateMigrationOutcomeSchema,
  }),
  failure.extend({ type: z.literal('project.memory_migration.result') }),
]);

export const projectEventSchema = z.union([
  projectsSnapshotSchema,
  projectResultSchema,
  projectFilesResultSchema,
  projectPlanResultSchema,
  projectWorkerPlanResultSchema,
  projectWorkerDiffResultSchema,
  projectFileResultSchema,
  projectContextResultSchema,
  projectNotesResultSchema,
  projectEnvironmentResultSchema,
  projectUsageResultSchema,
  projectDetailResultSchema,
  projectCleanupPreviewResultSchema,
  projectMemoryMigrationPreviewResultSchema,
  projectMemoryMigrationResultSchema,
]);
