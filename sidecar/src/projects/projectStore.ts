import { leadSegmentSchema } from './leadSegment.js';
import type { Dirent } from 'node:fs';
import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  DROID_PROFILES,
  PROJECT_TASK_STATES,
  PROJECT_WORKER_STATES,
  PROVIDER_KINDS,
  WORK_KINDS,
  WORK_LEVELS,
} from '@droidex/protocol';
import {
  computerAccessSchema,
  projectAccessSchema,
  projectModelsSchema,
  projectNotifySchema,
  projectRemoteCleanupSchema,
  projectUnattendedSchema,
  projectMarkSchema,
  projectMemoryProposalSchema,
  projectTaskBasisSchema,
  reasoningEffortSchema,
  workerRouteSchema,
} from '@droidex/protocol/wire';

import { writeFileAtomically } from './atomicWrite.js';
import {
  assertSafeProjectId,
  DowngradeProtectionError,
  effectiveDowngradeProtection,
  PROJECT_STORAGE_FORMAT_VERSION,
  recordFingerprint,
  sha256Hex,
  UnrecoverableProjectStoreError,
} from './projectIsolation.js';
import type { ProjectDowngradeProtection, ProjectRecord } from './types.js';
import { parsePortRange } from './portRanges.js';
import { gateInput, WORKER_LABEL_LIMIT, workerId, text as boundedText } from './projectInputs.js';

const text = z.string().min(1);
const time = z.number().int().nonnegative();
const waitingItem = { id: text, text, createdAt: time };
const gate = z
  .object({
    ...waitingItem,
    kind: z.literal('gate'),
    taskId: text.regex(/^T[1-9]\d*$/),
    workerId,
    options: z.tuple([z.literal('Approve'), z.literal('Deny')]),
    appSessionId: text,
    assignmentId: text,
    step: z.union([
      // A gate saved by 1.7.17 or earlier has no detail. Loading drops every saved
      // gate, so the default can go once no such store is left to open.
      z
        .object({
          requestId: text,
          detail: z.string().default(''),
          diff: z.string().optional(),
          access: computerAccessSchema.optional(),
        })
        .strict(),
      gateInput,
    ]),
  })
  .strict();
const failureChoice = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('move'),
      harness: z.enum(PROVIDER_KINDS),
      model: text,
      profile: z.enum(DROID_PROFILES).optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal('restart-lead'), harness: z.enum(PROVIDER_KINDS), model: text })
    .strict(),
  z.object({ kind: z.literal('wait'), at: time }).strict(),
  z.object({ kind: z.literal('keep-paused') }).strict(),
]);
const assignment = {
  appSessionId: text.optional(),
  modelId: text.optional(),
  queuedAt: time.optional(),
  assignmentId: text.optional(),
  ports: text.refine((value) => parsePortRange(value) !== undefined).optional(),
  queuedLaunch: z
    .object({
      harness: z.enum(PROVIDER_KINDS),
      model: text,
      profile: z.enum(DROID_PROFILES).optional(),
      effort: reasoningEffortSchema.optional(),
      ultracode: z.boolean().optional(),
      restart: z.boolean(),
      moved: z.union([z.literal(true), z.literal('automatic')]).optional(),
      rework: z.literal(true).optional(),
    })
    .strict()
    .optional(),
};

const workerFailure = z
  .object({
    harness: z.enum(PROVIDER_KINDS),
    summary: text,
    resetsAt: time.optional(),
    wakeAt: time.optional(),
    recovery: z.enum(['allowance', 'retry', 'stronger']).optional(),
  })
  .strict();

const worker = z
  .object({
    id: workerId,
    title: text.optional(),
    label: boundedText(WORKER_LABEL_LIMIT),
    started: z.literal(true).optional(),
    failure: workerFailure.optional(),
    crashRetried: z.literal(true).optional(),
    reworks: z.number().int().positive().optional(),
    harness: z.enum(PROVIDER_KINDS),
    state: z.enum(PROJECT_WORKER_STATES),
    resumeState: z.enum(['working', 'queued', 'paused']).optional(),
    worktree: text.optional(),
    branch: text.optional(),
    baseCommit: text.regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
    changeCommits: z
      .object({
        base: text.regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
        head: text.regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      })
      .strict()
      .optional(),
    cleanup: z
      .discriminatedUnion('state', [
        z.object({ state: z.literal('kept'), reason: text }).strict(),
        z.object({ state: z.literal('removing'), head: text, bytes: z.number().min(0) }).strict(),
        z
          .object({ state: z.literal('removed'), head: text, bytes: z.number().min(0), at: time })
          .strict(),
      ])
      .optional(),
    remoteCleanup: projectRemoteCleanupSchema.optional(),
    ...assignment,
    commandGrants: z
      .array(
        z.object({ command: text, worktree: text, assignmentId: text, expiresAt: time }).strict(),
      )
      .optional(),
    pendingStart: z
      .object({
        clearCheckout: z.literal(true).optional(),
        previous: z
          .object({
            ...assignment,
            harness: z.enum(PROVIDER_KINDS),
            title: text.optional(),
            state: z.enum(['paused', 'queued', 'done']),
          })
          .strict()
          .optional(),
        previousCanonical: z.string().optional(),
        previousBriefFrom: workerId.optional(),
        previousBrief: z.string().optional(),
        previousBasis: z.array(projectTaskBasisSchema).optional(),
        previousRoute: workerRouteSchema.nullable().optional(),
        rework: z.literal(true).optional(),
        briefVersion: text,
      })
      .strict()
      .optional(),
    handoffUpdatedAt: time.optional(),
    pauseReason: text.optional(),
    lastReport: text.optional(),
    reportedAt: time.optional(),
    changedFiles: z.number().int().nonnegative().optional(),
    pendingQuestion: z
      .object({
        requestId: text,
        summary: text,
        options: z.array(text).max(4),
        createdAt: time,
      })
      .strict()
      .optional(),
    pullRequestUrl: text.optional(),
  })
  .strict();

const downgradeProtectionSchema = z
  .object({
    minWriterVersion: z.number().int().min(1),
    reasons: z.array(text),
    ruleRevision: z.number().int().nonnegative(),
    activeRestrictions: z.number().int().nonnegative(),
    pendingIntents: z.number().int().nonnegative(),
    updatedAt: time,
  })
  .strict();

const copiedProvenanceSchema = z
  .object({
    sourceProjectId: z.string().uuid(),
    sourcePath: text,
    sourceVersion: text,
    targetPath: text,
    targetVersion: text,
    copiedAt: time,
    readOnly: z.literal(true),
    inheritedPermissions: z.tuple([]),
  })
  .strict();

const trustedUserSourceSchema = z.enum([
  'project.create',
  'project.message',
  'project.answer',
  'session.send',
  'structured',
]);

const restrictionScopeSchema = z.union([
  z.literal('project'),
  z.custom<`task:${string}`>(
    (value): value is `task:${string}` =>
      typeof value === 'string' && /^task:T[1-9]\d*$/.test(value),
  ),
]);

const restrictionKindSchema = z.enum([
  'local-only',
  'no-cloud',
  'no-outbound',
  'no-network',
  'no-delete',
  'no-merge',
  'no-publish',
  'ambiguous-restriction',
]);

const restrictionStatusSchema = z.enum([
  'active',
  'pending-clarification',
  'superseded',
  'revoked',
]);

const restrictionSchema = z
  .object({
    id: text,
    verbatim: text,
    messageId: text,
    source: trustedUserSourceSchema,
    scope: restrictionScopeSchema,
    kind: restrictionKindSchema,
    ruleRevision: z.number().int().nonnegative(),
    status: restrictionStatusSchema,
    supersedesId: text.optional(),
    clarificationPrompt: text.optional(),
    createdAt: time,
    updatedAt: time,
  })
  .strict();

const userDecisionSchema = z
  .object({
    id: text,
    verbatim: text,
    messageId: text,
    source: trustedUserSourceSchema,
    scope: restrictionScopeSchema,
    kind: z.enum(['restriction', 'clarification', 'revocation', 'note']),
    ruleRevision: z.number().int().nonnegative(),
    status: restrictionStatusSchema,
    supersedesId: text.optional(),
    restrictionIds: z.array(text).optional(),
    createdAt: time,
    updatedAt: time,
  })
  .strict();

const actionOutcomeSchema = z
  .object({
    id: text,
    action: text,
    taskId: text.optional(),
    workerId: text.optional(),
    ruleRevision: z.number().int().nonnegative(),
    outcome: z.enum(['blocked', 'already-sent', 'unknown', 'unconfirmed-stop']),
    reason: text,
    at: time,
  })
  .strict();

const leadDeliveryKeySchema = z
  .object({
    recipientAppSessionId: text,
    leadGeneration: z.number().int().nonnegative(),
    compactionSeq: z.number().int().nonnegative(),
    deliveredMessageId: text,
    ruleRevision: z.number().int().nonnegative(),
    eventSeqHighWater: z.number().int().nonnegative(),
  })
  .strict();

const leadStateEventSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    kind: z.enum([
      'goal',
      'user-message',
      'restriction',
      'decision',
      'plan',
      'task',
      'compaction',
      'lead-replaced',
    ]),
    summary: text,
    messageId: text.optional(),
    ruleRevision: z.number().int().nonnegative(),
    at: time,
  })
  .strict();

const leadDeliveryStateSchema = z
  .object({
    leadGeneration: z.number().int().nonnegative(),
    compactionSeq: z.number().int().nonnegative(),
    eventSeqHighWater: z.number().int().nonnegative(),
    taskRevision: z.number().int().nonnegative(),
    invalidatedReason: z
      .enum([
        'initial',
        'compaction',
        'cold-start',
        'session-file-lost',
        'lead-replaced',
        'lost-notification',
        'budget-exceeded',
      ])
      .optional(),
    pendingKey: leadDeliveryKeySchema.optional(),
    pendingFitHardRestrictions: z.boolean().optional(),
    confirmed: leadDeliveryKeySchema.optional(),
    deliveredUserMessageIds: z.array(text).optional(),
    signalReliability: z.enum(['reliable', 'unreliable']).optional(),
    recentEvents: z.array(leadStateEventSchema).optional(),
    updatedAt: time,
  })
  .strict();

const contributorIdentitySchema = z
  .object({
    step: z.number().int().positive().optional(),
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
    actorId: text,
    tool: text,
    vendor: text.optional(),
    model: text.optional(),
    modelFamily: text,
    commit: text.optional(),
    objectVersion: text.optional(),
    recordedAt: time.optional(),
  })
  .strict();

const conditionEvidenceSchema = z
  .object({
    id: text,
    kind: z.enum([
      'verified-repro',
      'verified-before-after-test',
      'independent-review',
      'verified-merge-proof',
      'library-report',
      'check-run',
      'package-receipt',
      'release-receipt',
      'self-report',
    ]),
    forTaskId: text.optional(),
    forTaskRevision: z.number().int().positive(),
    forConditionRevision: z.number().int().positive(),
    sourceCommit: text.optional(),
    libraryObjectId: text.optional(),
    libraryObjectVersion: z.number().int().positive().optional(),
    contentSha256: text.optional(),
    readPermissionRevoked: z.boolean().optional(),
    isSyntheticSimulation: z.boolean().optional(),
    heads: z.array(text).optional(),
    reviewer: z
      .object({
        workerId: text,
        actorId: text,
        tool: text,
        model: text.optional(),
        modelFamily: text,
      })
      .strict()
      .optional(),
    merge: z.object({ commit: text, parent: text, targetRef: text }).strict().optional(),
    verified: z.boolean(),
    note: text.optional(),
    recordedAt: time,
  })
  .strict();

const staleConditionRecordSchema = z
  .object({
    conditionRevision: z.number().int().positive(),
    taskRevision: z.number().int().positive(),
    invalidatedAt: time,
    reason: text,
    evidence: z.array(conditionEvidenceSchema),
  })
  .strict();

const acceptanceConditionSchema = z
  .object({
    id: text,
    title: text,
    kind: z.enum([
      'reproduction',
      'fix-verification',
      'independent-review',
      'merge-proof',
      'report-delivery',
      'custom',
    ]),
    conditionRevision: z.number().int().positive(),
    status: z.enum(['pending', 'satisfied', 'stale', 'needs-check']),
    boundTaskId: text.optional(),
    boundTaskRevision: z.number().int().positive().optional(),
    independentOfFixSource: z.boolean().optional(),
    independentOfDoneWhenChange: z.boolean().optional(),
    evidence: z.array(conditionEvidenceSchema),
    staleHistory: z.array(staleConditionRecordSchema).optional(),
    invalidatedReason: text.optional(),
    updatedAt: time,
  })
  .strict();

const deliveryStageEntrySchema = z
  .object({
    status: text,
    summary: text.optional(),
    commit: text.optional(),
    targetRef: text.optional(),
    updatedAt: time,
  })
  .strict();

const deliveryStagesStateSchema = z
  .object({
    check: deliveryStageEntrySchema.optional(),
    merge: deliveryStageEntrySchema.optional(),
    package: deliveryStageEntrySchema.optional(),
    release: deliveryStageEntrySchema.optional(),
  })
  .strict();

const worktreeRegistrationSchema = z
  .object({
    id: text,
    projectId: z.string().uuid(),
    taskId: text.optional(),
    workerId: workerId.optional(),
    assignmentId: text.optional(),
    originDeviceId: text,
    repoRoot: text,
    gitCommonDir: text,
    canonicalPath: text,
    directoryIdentity: text,
    directoryBirthtimeMs: z.number().finite().optional(),
    creationEpoch: z.number().int().positive(),
    branch: text,
    sourceHead: text,
    mergeProofRef: text.optional(),
    lockfileEnvDigest: text.optional(),
    managedManifest: z.array(text).optional(),
    resourceRoot: z.object({ path: text, identity: text, token: text }).strict().optional(),
    borrowingRelations: z
      .array(
        z
          .object({
            borrowerPath: text,
            linkKind: text,
            targetSubpath: text,
          })
          .strict(),
      )
      .optional(),
    registeredAt: time,
  })
  .strict();

const named = {
  model: text.optional(),
  profile: z.enum(['main', ...DROID_PROFILES]).optional(),
};
const earlierRun = z.object({
  ...named,
  harness: z.enum(PROVIDER_KINDS),
  effort: reasoningEffortSchema.optional(),
  ultracode: z.boolean().optional(),
});
const stoppedStart = z.object({
  id: text,
  queued: z.literal(true).optional(),
  level: z.enum(WORK_LEVELS),
  shape: z.object({
    kind: z.enum(WORK_KINDS),
    basis: text.optional(),
    design: z.literal(true).optional(),
    level: z.enum(WORK_LEVELS).optional(),
    asked: z.boolean().optional(),
    redo: z
      .object({ of: workerId, count: z.number().int().positive(), level: z.enum(WORK_LEVELS) })
      .optional(),
  }),
  named: z
    .object({
      ...named,
      harness: z.enum(PROVIDER_KINDS).optional(),
      project: z.literal(true).optional(),
    })
    .optional(),
  harness: z.enum(PROVIDER_KINDS),
  resetsAt: time.optional(),
  tasks: z.array(text),
  room: z.array(z.object({ harness: z.enum(PROVIDER_KINDS), model: text, name: text })),
  answer: z
    .union([z.literal('wait'), z.object({ harness: z.enum(PROVIDER_KINDS), model: text })])
    .optional(),
  back: z.literal(true).optional(),
  createdAt: time,
});

const recordShape = {
  id: z.string().uuid(),
  name: text,
  goal: text,
  cwd: text,
  hasGit: z.boolean().optional(),
  integrationBranch: text.optional(),
  autoCleanup: z.literal(false).optional(),
  cleanupAuthorization: z
    .object({ id: text, repository: text, branch: text, remote: z.literal(true).optional() })
    .strict()
    .optional(),
  autoApprove: z.literal(false).optional(),
  unattended: projectUnattendedSchema.optional(),
  access: projectAccessSchema.optional(),
  pinned: z.literal(true).optional(),
  mark: projectMarkSchema.optional(),
  pinnedNotes: z.array(text).optional(),
  memoryProposal: projectMemoryProposalSchema.optional(),
  models: projectModelsSchema.optional(),
  notify: projectNotifySchema.optional(),
  tidy: z
    .object({
      everyDays: z.union([z.literal(1), z.literal(3), z.literal(7)]).optional(),
      dueAt: time.optional(),
      askedAt: time.optional(),
      lastAt: time.optional(),
      team: z.array(text).optional(),
      seen: z.array(text).optional(),
      removed: z
        .array(
          z
            .object({
              text,
              at: time,
              stored: text.optional(),
              reason: z.enum(['expired', 'duplicate']).optional(),
            })
            .strict(),
        )
        .optional(),
      undo: z
        .object({ removed: z.array(text), added: z.array(text) })
        .strict()
        .optional(),
    })
    .strict()
    .optional(),
  baseBranch: text.optional(),
  extraFolders: z.array(text).optional(),
  lead: z
    .object({
      provider: z.enum(PROVIDER_KINDS),
      modelId: text.optional(),
      appSessionId: text.optional(),
    })
    .strict(),
  earlierLeads: z
    .array(
      z
        .object({
          provider: z.enum(PROVIDER_KINDS),
          modelId: text.optional(),
          appSessionId: text,
        })
        .strict(),
    )
    .optional(),
  reportFollowUps: z
    .record(
      workerId,
      z.discriminatedUnion('state', [
        z
          .object({ state: z.enum(['requested', 'reported']), assignmentId: text.optional() })
          .strict(),
        z
          .object({ state: z.literal('failed'), assignmentId: text.optional(), note: text })
          .strict(),
      ]),
    )
    .optional(),
  tasks: z.array(
    z
      .object({
        id: z.string().regex(/^T[1-9]\d*$/),
        title: text.optional(),
        order: z.number().int().positive().optional(),
        dependsOn: z.array(text).optional(),
        basis: z.array(projectTaskBasisSchema).optional(),
        design: z
          .object({
            workerId,
            canvasId: text.optional(),
            approval: z
              .object({
                at: time,
                revisions: z.record(z.string(), z.string()),
                files: z.array(z.object({ title: text, path: text }).strict()),
              })
              .strict()
              .optional(),
          })
          .strict()
          .optional(),
        state: z.enum(PROJECT_TASK_STATES),
        workers: z.array(worker),
        briefFrom: workerId.optional(),
        handoffFrom: workerId.optional(),
        resolvedSummary: boundedText(400).optional(),
        resolvedAt: time.optional(),
        cancelled: z.literal(true).optional(),
        unaccepted: z.literal(true).optional(),
        pendingQuestion: text.optional(),
        rescue: z
          .object({
            appSessionId: text,
            workerId,
            workerAppSessionId: text,
            workerAssignmentId: text.optional(),
            failure: workerFailure.optional(),
          })
          .strict()
          .optional(),
        taskRevision: z.number().int().positive().optional(),
        doneWhenSnapshot: z.string().optional(),
        assumptionsSnapshot: z.array(z.string()).optional(),
        currentSourceCommit: text.optional(),
        verifiedAtTaskRevision: z.number().int().positive().optional(),
        verifiedAtSourceCommit: text.optional(),
        newCommitsAfterVerification: z.boolean().optional(),
        verificationStatus: z
          .enum(['unverified', 'verified', 'stale-revision', 'new-commits-after-verification'])
          .optional(),
        authorChain: z.array(contributorIdentitySchema).optional(),
      })
      .strict(),
  ),
  dispatch: z
    .object({
      routes: z.record(workerId, workerRouteSchema),
      stops: z.array(stoppedStart),
      earlier: z.record(text, earlierRun).optional(),
    })
    .optional(),
  conditionRevision: z.number().int().nonnegative().optional(),
  conditions: z.array(acceptanceConditionSchema).optional(),
  deliveryStages: deliveryStagesStateSchema.optional(),
  wakes: z.array(
    z.discriminatedUnion('kind', [
      z
        .object({
          id: text,
          kind: z.literal('time'),
          at: time,
          note: z.string(),
          resumes: text.optional(),
        })
        .strict(),
      z
        .object({
          id: text,
          kind: z.literal('pull-request'),
          url: text,
          note: z.string(),
          seen: z
            .object({ checks: z.enum(['pending', 'passed', 'failed']), review: z.string() })
            .strict()
            .optional(),
        })
        .strict(),
    ]),
  ),
  inbox: z.array(
    z
      .object({
        id: text,
        kind: z.enum(['message', 'bot', 'report', 'time', 'pull-request']),
        text,
        at: time,
        nativeRequest: z.object({ appSessionId: text, requestId: text }).strict().optional(),
        chatInput: z
          .object({
            attachments: z
              .array(z.object({ artifactId: text, version: z.number().int().positive() }))
              .optional(),
            mentions: z
              .array(
                z.object({
                  kind: z.enum(['skill', 'app', 'plugin']),
                  name: z.string(),
                  path: z.string().optional(),
                }),
              )
              .optional(),
            fileBlock: z
              .object({ paths: z.array(z.string()), after: z.number().int().nonnegative() })
              .optional(),
            steerId: z.string().optional(),
          })
          .optional(),
        dispatch: z
          .object({ id: text, state: z.enum(['started', 'accepted', 'unknown']) })
          .optional(),
      })
      .strict(),
  ),
  heldLead: text.optional(),
  waiting: z.array(
    z.union([
      gate,
      z
        .object({
          ...waitingItem,
          kind: z.literal('question'),
          taskId: text.optional(),
          workerId: workerId.optional(),
          options: z.array(z.string()),
        })
        .strict(),
      z
        .object({
          ...waitingItem,
          kind: z.literal('failure'),
          taskId: text.optional(),
          workerId: workerId.optional(),
          workerAppSessionId: text.optional(),
          workerAssignmentId: text.optional(),
          requiresChoice: z.literal(true).optional(),
          options: z.array(z.string()),
          choices: z.array(failureChoice).optional(),
        })
        .strict(),
    ]),
  ),
  ruleRevision: z.number().int().nonnegative().optional(),
  userDecisions: z.array(userDecisionSchema).optional(),
  restrictions: z.array(restrictionSchema).optional(),
  actionOutcomes: z.array(actionOutcomeSchema).optional(),
  leadDelivery: leadDeliveryStateSchema.optional(),
  leadSegment: leadSegmentSchema.optional(),
  downgradeProtection: downgradeProtectionSchema.optional(),
  copiedProvenance: z.array(copiedProvenanceSchema).optional(),
  worktreeRegistrations: z.array(worktreeRegistrationSchema).optional(),
  createdAt: time,
  updatedAt: time,
  archivedAt: time.optional(),
  paused: z.literal(true).optional(),
};

const KNOWN_RECORD_KEYS = new Set<string>(Object.keys(recordShape));
const RETIRED_RECORD_KEYS = new Set<string>(['goalWakes']);

const singleRecordSchema = z
  .object(recordShape)
  .strict()
  .refine((record) => {
    const ids = record.tasks.flatMap((task) => task.workers.map((entry) => entry.id));
    return new Set(ids).size === ids.length;
  }, 'Worker ids must be unique within a Project.');

const indexEntrySchema = z
  .object({
    updatedAt: time,
    savedAt: time,
    formatVersion: z.number().int().min(1),
    recordHash: text,
    downgradeProtected: z.boolean(),
    downgradeReasons: z.array(text).optional(),
  })
  .strict();

const indexSchema = z
  .object({
    formatVersion: z.number().int().min(1),
    mode: z.literal('per-project'),
    switchedAt: time,
    legacyMirrorHash: text.optional(),
    legacyBackupPath: text.optional(),
    downgradeProtectedIds: z.array(text),
    order: z.array(text).optional(),
    projects: z.record(z.string(), indexEntrySchema),
  })
  .strict();

const handoffUndo = z.object({
  projectId: z.string().uuid(),
  taskId: z.string().regex(/^T[1-9]\d*$/),
  workerId,
  previousCanonical: z.object({ content: z.string(), updatedAt: time }).optional(),
  priorReportAt: time.optional(),
  version: text,
  previous: z.object({ content: z.string(), updatedAt: time }).optional(),
});

type QuarantineReason =
  | 'invalid-json'
  | 'invalid-schema'
  | 'duplicate-id'
  | 'id-mismatch'
  | 'unsupported-version'
  | 'unreadable-file';

export interface QuarantinedProject {
  projectId?: string;
  sourcePath: string;
  reason: QuarantineReason;
  detail: string;
  rawPayload?: unknown;
  unknownFields?: Record<string, unknown>;
  detectedAt: number;
}

interface StoredProjectEnvelope {
  formatVersion: number;
  projectId: string;
  savedAt: number;
  recordHash: string;
  preservedUnknownFields?: Record<string, unknown>;
  downgradeGuard?: ProjectDowngradeProtection;
  record: ProjectRecord;
}

interface ProjectStoreIndex {
  formatVersion: number;
  mode: 'per-project';
  switchedAt: number;
  legacyMirrorHash?: string;
  legacyBackupPath?: string;
  downgradeProtectedIds: string[];
  order?: string[];
  projects: Record<
    string,
    {
      updatedAt: number;
      savedAt: number;
      formatVersion: number;
      recordHash: string;
      downgradeProtected: boolean;
      downgradeReasons?: string[];
    }
  >;
}

export interface ProjectReconciliationRow {
  projectId: string;
  name: string;
  source: 'per-project' | 'legacy' | 'per-project-snapshot';
  formatVersion: number;
  recordHash: string;
  taskIds: string[];
  inFlightWorkers: number;
  waitingCount: number;
  preservedUnknownKeys: string[];
  downgradeProtected: boolean;
  downgradeReasons: string[];
  savedAt?: number;
  updatedAt: number;
}

export interface ProjectStoreInspection {
  root: string;
  legacyPath: string;
  storageMode: 'empty' | 'legacy-only' | 'migrating' | 'per-project';
  indexState: 'present' | 'missing' | 'corrupted';
  legacyState: 'absent' | 'valid' | 'truncated-or-corrupt';
  recoveredFromSnapshots: boolean;
  recoveryCutoffAt?: number;
  unrecoverable: boolean;
  unrecoverableReason?: string;
  records: ProjectRecord[];
  envelopes: StoredProjectEnvelope[];
  quarantinedProjects: QuarantinedProject[];
  downgradeProtectedIds: string[];
  downgradeBlockedLegacyOverrides: string[];
  reconciliation: ProjectReconciliationRow[];
}

export type MigrationStage =
  | { stage: 'before-backup' }
  | { stage: 'after-backup'; backupPath: string; backupHash: string }
  | { stage: 'after-project-staged'; projectId: string; index: number; total: number }
  | { stage: 'before-switch'; stagedIds: string[] }
  | { stage: 'after-switch'; switchedAt: number };

export interface MigrateLegacyOptions {
  onStage?: (event: MigrationStage) => void | Promise<void>;
}

export interface MigrationResult {
  migratedIds: string[];
  quarantinedProjects: QuarantinedProject[];
  backupPath?: string;
  backupHash?: string;
  switchedAt: number;
  reconciliation: ProjectReconciliationRow[];
}

interface DowngradeHeldProject {
  projectId: string;
  name: string;
  recordPath: string;
  reasons: string[];
  ruleRevision: number;
  activeRestrictions: number;
  pendingIntents: number;
}

export interface DowngradeReconciliationReport {
  canLegacyTakeOver: boolean;
  compatibleRecords: ProjectRecord[];
  heldReadOnlyProjects: DowngradeHeldProject[];
  quarantinedProjects: QuarantinedProject[];
  legacyBackupPath: string;
}

export interface ProjectStoreOptions {
  /** Format version of this writer; defaults to current (v2). Legacy v1 writers are blocked by downgrade guards. */
  writerVersion?: number;
  now?: () => number;
}

// Records from 1.7.18 and earlier can queue a Claude worker at `ultra`; it reads as
// xhigh with Ultracode on. Remove this when upgrades from those versions are no
// longer supported.
function withoutUltraLevel(launch: unknown): unknown {
  if (!launch || typeof launch !== 'object') return launch;
  if (!('harness' in launch) || launch.harness !== 'claude') return launch;
  if (!('effort' in launch) || launch.effort !== 'ultra') return launch;
  return { ...launch, effort: 'xhigh', ultracode: true };
}

function migrateLegacyValue(raw: unknown): unknown {
  if (raw === undefined || raw === null || typeof raw !== 'object') return raw;
  const json = JSON.stringify(raw);
  return JSON.parse(json, (key, value: unknown) => {
    if (key === 'goalWakes' || key === 'sharedWorktreeFrom') return undefined;
    if (key === 'queuedLaunch') return withoutUltraLevel(value);
    if (key !== 'waiting' || !Array.isArray(value)) return value;
    const items: unknown[] = value;
    return items.filter(
      (item) => !(item && typeof item === 'object' && 'kind' in item && item.kind === 'wake-cap'),
    );
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseSingleRecord(raw: unknown):
  | {
      ok: true;
      record: ProjectRecord;
      preservedUnknownFields?: Record<string, unknown>;
    }
  | {
      ok: false;
      projectId?: string;
      detail: string;
      unknownFields?: Record<string, unknown>;
    } {
  if (!isPlainRecord(raw)) {
    return { ok: false, detail: 'Project entry is not a JSON object.' };
  }
  const candidateId = typeof raw.id === 'string' && raw.id.trim() ? raw.id : undefined;
  const migrated = migrateLegacyValue(raw);
  if (!isPlainRecord(migrated)) {
    return { ok: false, projectId: candidateId, detail: 'Project entry could not be normalized.' };
  }

  const knownPart: Record<string, unknown> = {};
  const unknownFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(migrated)) {
    if (RETIRED_RECORD_KEYS.has(key)) continue;
    if (KNOWN_RECORD_KEYS.has(key)) knownPart[key] = value;
    else unknownFields[key] = value;
  }

  const parsed = singleRecordSchema.safeParse(knownPart);
  const hasUnknown = Object.keys(unknownFields).length > 0;
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    return {
      ok: false,
      projectId: candidateId,
      detail,
      ...(hasUnknown ? { unknownFields } : {}),
    };
  }
  return {
    ok: true,
    record: parsed.data,
    ...(hasUnknown ? { preservedUnknownFields: unknownFields } : {}),
  };
}

function mergeUnknownFields(
  a?: Record<string, unknown>,
  b?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!a && !b) return undefined;
  const merged = { ...a, ...b };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function inFlightWorkers(record: Readonly<ProjectRecord>): number {
  let count = 0;
  for (const task of record.tasks) {
    for (const entry of task.workers) {
      if (
        entry.pendingStart ||
        entry.state === 'working' ||
        entry.state === 'queued' ||
        entry.state === 'waiting on you'
      )
        count += 1;
    }
  }
  return count;
}

function buildReconciliationRow(
  envelope: StoredProjectEnvelope,
  source: ProjectReconciliationRow['source'],
): ProjectReconciliationRow {
  const guard = envelope.downgradeGuard ?? effectiveDowngradeProtection(envelope.record);
  return {
    projectId: envelope.record.id,
    name: envelope.record.name,
    source,
    formatVersion: envelope.formatVersion,
    recordHash: envelope.recordHash,
    taskIds: envelope.record.tasks.map((task) => task.id),
    inFlightWorkers: inFlightWorkers(envelope.record),
    waitingCount: envelope.record.waiting.length,
    preservedUnknownKeys: Object.keys(envelope.preservedUnknownFields ?? {}).sort(),
    downgradeProtected: guard !== undefined,
    downgradeReasons: guard ? [...guard.reasons] : [],
    savedAt: envelope.savedAt,
    updatedAt: envelope.record.updatedAt,
  };
}

function toLegacyCompatiblePendingStart(
  pendingStart: NonNullable<ProjectRecord['tasks'][number]['workers'][number]['pendingStart']>,
) {
  return {
    ...(pendingStart.clearCheckout !== undefined
      ? { clearCheckout: pendingStart.clearCheckout }
      : {}),
    ...(pendingStart.previous !== undefined ? { previous: pendingStart.previous } : {}),
    ...(pendingStart.previousBrief !== undefined
      ? { previousBrief: pendingStart.previousBrief }
      : {}),
    ...(pendingStart.previousCanonical !== undefined
      ? { previousCanonical: pendingStart.previousCanonical }
      : {}),
    ...(pendingStart.previousBriefFrom !== undefined
      ? { previousBriefFrom: pendingStart.previousBriefFrom }
      : {}),
    briefVersion: pendingStart.briefVersion,
  };
}

function toLegacyCompatibleWorker(entry: ProjectRecord['tasks'][number]['workers'][number]) {
  return {
    id: entry.id,
    ...(entry.title !== undefined ? { title: entry.title } : {}),
    label: entry.label,
    ...(entry.started !== undefined ? { started: entry.started } : {}),
    harness: entry.harness,
    state: entry.state,
    ...(entry.resumeState !== undefined ? { resumeState: entry.resumeState } : {}),
    ...(entry.worktree !== undefined ? { worktree: entry.worktree } : {}),
    ...(entry.branch !== undefined ? { branch: entry.branch } : {}),
    ...(entry.baseCommit !== undefined ? { baseCommit: entry.baseCommit } : {}),
    ...(entry.appSessionId !== undefined ? { appSessionId: entry.appSessionId } : {}),
    ...(entry.modelId !== undefined ? { modelId: entry.modelId } : {}),
    ...(entry.queuedAt !== undefined ? { queuedAt: entry.queuedAt } : {}),
    ...(entry.assignmentId !== undefined ? { assignmentId: entry.assignmentId } : {}),
    ...(entry.ports !== undefined ? { ports: entry.ports } : {}),
    ...(entry.queuedLaunch !== undefined ? { queuedLaunch: entry.queuedLaunch } : {}),
    ...(entry.commandGrants !== undefined ? { commandGrants: entry.commandGrants } : {}),
    ...(entry.pendingStart !== undefined
      ? { pendingStart: toLegacyCompatiblePendingStart(entry.pendingStart) }
      : {}),
    ...(entry.handoffUpdatedAt !== undefined ? { handoffUpdatedAt: entry.handoffUpdatedAt } : {}),
    ...(entry.lastReport !== undefined ? { lastReport: entry.lastReport } : {}),
    ...(entry.reportedAt !== undefined ? { reportedAt: entry.reportedAt } : {}),
    ...(entry.changedFiles !== undefined ? { changedFiles: entry.changedFiles } : {}),
    ...(entry.pendingQuestion !== undefined ? { pendingQuestion: entry.pendingQuestion } : {}),
    ...(entry.pullRequestUrl !== undefined ? { pullRequestUrl: entry.pullRequestUrl } : {}),
  };
}

/**
 * Projects a record strictly to the exact fields recognized by baseline `771d245a`'s
 * `.strict()` schema so legacy versions can open `records.json` without failing on v2 keys.
 */
function toLegacyCompatibleRecord(record: Readonly<ProjectRecord>): Record<string, unknown> {
  return {
    id: record.id,
    name: record.name,
    goal: record.goal,
    cwd: record.cwd,
    ...(record.integrationBranch !== undefined
      ? { integrationBranch: record.integrationBranch }
      : {}),
    lead: {
      provider: record.lead.provider,
      ...(record.lead.modelId !== undefined ? { modelId: record.lead.modelId } : {}),
      ...(record.lead.appSessionId !== undefined ? { appSessionId: record.lead.appSessionId } : {}),
    },
    ...(record.earlierLeads !== undefined
      ? {
          earlierLeads: record.earlierLeads.map((lead) => ({
            provider: lead.provider,
            ...(lead.modelId !== undefined ? { modelId: lead.modelId } : {}),
            appSessionId: lead.appSessionId,
          })),
        }
      : {}),
    tasks: record.tasks.map((task) => ({
      id: task.id,
      ...(task.title !== undefined ? { title: task.title } : {}),
      ...(task.dependsOn !== undefined ? { dependsOn: task.dependsOn } : {}),
      state: task.state,
      workers: task.workers.map(toLegacyCompatibleWorker),
      ...(task.briefFrom !== undefined ? { briefFrom: task.briefFrom } : {}),
      ...(task.handoffFrom !== undefined ? { handoffFrom: task.handoffFrom } : {}),
      ...(task.resolvedSummary !== undefined ? { resolvedSummary: task.resolvedSummary } : {}),
      ...(task.resolvedAt !== undefined ? { resolvedAt: task.resolvedAt } : {}),
      ...(task.pendingQuestion !== undefined ? { pendingQuestion: task.pendingQuestion } : {}),
      ...(task.rescue !== undefined ? { rescue: task.rescue } : {}),
    })),
    wakes: record.wakes,
    inbox: record.inbox.filter((wake) => !wake.dispatch && !wake.chatInput),
    ...(record.heldLead !== undefined ? { heldLead: record.heldLead } : {}),
    waiting: record.waiting,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.archivedAt !== undefined ? { archivedAt: record.archivedAt } : {}),
    // Only an import writes it, and only builds that know it read an import.
    ...(record.paused !== undefined ? { paused: record.paused } : {}),
  };
}

const RECORD_FIELDS_LEGACY_DROPS = [
  'autoCleanup',
  'cleanupAuthorization',
  'autoApprove',
  'access',
  'pinned',
  'mark',
  'pinnedNotes',
  'models',
  'notify',
  'tidy',
  'baseBranch',
  'extraFolders',
  'dispatch',
  'conditionRevision',
  'conditions',
  'deliveryStages',
  'ruleRevision',
  'userDecisions',
  'actionOutcomes',
  'leadDelivery',
  'leadSegment',
  'copiedProvenance',
  'worktreeRegistrations',
] as const;

const TASK_FIELDS_LEGACY_DROPS = [
  'taskRevision',
  'doneWhenSnapshot',
  'assumptionsSnapshot',
  'currentSourceCommit',
  'verifiedAtTaskRevision',
  'verifiedAtSourceCommit',
  'newCommitsAfterVerification',
  'verificationStatus',
  'authorChain',
  'cancelled',
  'unaccepted',
  'design',
  'basis',
] as const;

function copyMissing<T>(to: T, from: T, key: keyof T) {
  if (to[key] === undefined && from[key] !== undefined) to[key] = from[key];
}

/** An older writer's mirror has no room for these, so their absence there is not a deletion. */
function keepWhatLegacyCannotHold(legacy: ProjectRecord, saved: ProjectRecord): ProjectRecord {
  const record: ProjectRecord = {
    ...legacy,
    inbox: [
      ...legacy.inbox,
      ...saved.inbox.filter(
        (wake) =>
          (wake.chatInput !== undefined || wake.dispatch !== undefined) &&
          !legacy.inbox.some(({ id }) => id === wake.id),
      ),
    ],
    tasks: legacy.tasks.map((task) => {
      const before = saved.tasks.find((known) => known.id === task.id);
      const next = { ...task };
      if (before) {
        for (const key of TASK_FIELDS_LEGACY_DROPS) copyMissing(next, before, key);
        next.workers = task.workers.map((worker) => {
          const known = before.workers.find((entry) => entry.id === worker.id);
          const restored = { ...worker };
          if (known) {
            copyMissing(restored, known, 'cleanup');
            if (worker.state === 'paused' && worker.assignmentId === known.assignmentId)
              copyMissing(restored, known, 'pauseReason');
          }
          return restored;
        });
      }
      return next;
    }),
  };
  for (const key of RECORD_FIELDS_LEGACY_DROPS) copyMissing(record, saved, key);
  if (legacy.cwd === saved.cwd) copyMissing(record, saved, 'hasGit');
  return record;
}

function envelopeWriteSignature(
  recordHash: string,
  guard: ProjectDowngradeProtection | undefined,
  unknown: Record<string, unknown> | undefined,
): string {
  return sha256Hex(
    JSON.stringify({
      formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
      recordHash,
      downgradeGuard: guard ?? null,
      preservedUnknownFields: unknown && Object.keys(unknown).length > 0 ? unknown : null,
    }),
  );
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Per-project isolated persistence (`<root>/<projectId>/record.json` + rebuildable `index.json`),
 * fully compatible with legacy `records.json`, read-only inspection, single-project quarantine,
 * truncation recovery from per-project snapshots, and downgrade protection.
 */
export class ProjectStore {
  readonly root: string;
  readonly indexPath: string;
  readonly legacyBackupPath: string;
  readonly downgradeManifestPath: string;
  readonly quarantinedLegacyPath: string;
  private readonly writerVersion: number;
  private readonly now: () => number;
  private readonly preservedUnknown = new Map<string, Record<string, unknown>>();
  private readonly knownHealthyIds = new Set<string>();
  private readonly quarantinedIds = new Set<string>();
  private readonly persistedProjectState = new Map<
    string,
    { signature: string; savedAt: number }
  >();
  private persistedLegacyMirrorHash?: string;
  private persistedDowngradeHeldHash?: string;
  private lastInspection?: ProjectStoreInspection;

  constructor(
    private readonly path: string,
    options: ProjectStoreOptions = {},
  ) {
    this.root = dirname(path);
    this.indexPath = join(this.root, 'index.json');
    this.legacyBackupPath = join(this.root, 'records.legacy.backup.json');
    this.downgradeManifestPath = join(this.root, 'downgrade-reconcile.json');
    this.quarantinedLegacyPath = join(this.root, 'quarantined-legacy.json');
    this.writerVersion = options.writerVersion ?? PROJECT_STORAGE_FORMAT_VERSION;
    this.now = options.now ?? (() => Date.now());
  }

  projectRecordPath(projectId: string): string {
    return join(this.root, assertSafeProjectId(projectId), 'record.json');
  }

  /**
   * Pure read-only inspection of the store on disk.
   * NEVER writes, mutates, migrates, repairs, or deletes any file.
   */
  async inspectReadOnly(): Promise<ProjectStoreInspection> {
    const detectedAt = this.now();
    const quarantinedProjects: QuarantinedProject[] = [];
    const quarantinedPerProjectIds = new Set<string>();
    const downgradeBlockedLegacyOverrides: string[] = [];

    // 1. Read index.json (read-only; rebuildable if absent or corrupt).
    let indexState: ProjectStoreInspection['indexState'] = 'missing';
    let index: ProjectStoreIndex | undefined;
    try {
      const rawIndex = await readFile(this.indexPath, 'utf8');
      const parsedIndex = indexSchema.safeParse(JSON.parse(rawIndex));
      if (parsedIndex.success) {
        index = parsedIndex.data;
        indexState = 'present';
      } else {
        indexState = 'corrupted';
      }
    } catch (error) {
      if (!isEnoent(error)) indexState = 'corrupted';
    }

    // 2. Scan per-project `<root>/<projectId>/record.json` envelopes independently.
    const perProject = new Map<string, StoredProjectEnvelope>();
    let entries: Dirent[] = [];
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const dirName = entry.name;
      const recordPath = join(this.root, dirName, 'record.json');
      let info: Awaited<ReturnType<typeof lstat>>;
      try {
        info = await lstat(recordPath);
      } catch (error) {
        if (isEnoent(error)) continue;
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'unreadable-file',
          detail: formatError(error),
          detectedAt,
        });
        continue;
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'unreadable-file',
          detail: 'Per-project record.json must be a regular file, not a symlink.',
          detectedAt,
        });
        continue;
      }

      let rawText: string;
      try {
        rawText = await readFile(recordPath, 'utf8');
      } catch (error) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'unreadable-file',
          detail: formatError(error),
          detectedAt,
        });
        continue;
      }

      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(rawText);
      } catch (error) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'invalid-json',
          detail: formatError(error),
          rawPayload: rawText,
          detectedAt,
        });
        continue;
      }

      if (!isPlainRecord(parsedRaw)) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'invalid-schema',
          detail: 'Per-project record.json must contain a JSON object.',
          rawPayload: parsedRaw,
          detectedAt,
        });
        continue;
      }

      const envelopeVersion =
        typeof parsedRaw.formatVersion === 'number' ? parsedRaw.formatVersion : undefined;
      if (envelopeVersion !== undefined && envelopeVersion > PROJECT_STORAGE_FORMAT_VERSION) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'unsupported-version',
          detail: `Record formatVersion ${String(envelopeVersion)} is newer than supported version ${String(PROJECT_STORAGE_FORMAT_VERSION)}.`,
          rawPayload: parsedRaw,
          detectedAt,
        });
        continue;
      }

      const isEnvelope = 'record' in parsedRaw && envelopeVersion !== undefined;
      const rawRecord = isEnvelope ? parsedRaw.record : parsedRaw;
      const envelopeProjectId =
        isEnvelope && typeof parsedRaw.projectId === 'string' ? parsedRaw.projectId : undefined;
      const envelopeUnknown =
        isEnvelope && isPlainRecord(parsedRaw.preservedUnknownFields)
          ? parsedRaw.preservedUnknownFields
          : undefined;
      const envelopeGuardParsed =
        isEnvelope && parsedRaw.downgradeGuard !== undefined
          ? downgradeProtectionSchema.safeParse(parsedRaw.downgradeGuard)
          : undefined;
      if (envelopeGuardParsed && !envelopeGuardParsed.success) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'invalid-schema',
          detail: 'Invalid downgradeGuard metadata in per-project envelope.',
          rawPayload: parsedRaw,
          detectedAt,
        });
        continue;
      }

      // A version that did not know a field yet set it aside. This one may know it.
      const parsed = parseSingleRecord(
        isPlainRecord(rawRecord) ? { ...envelopeUnknown, ...rawRecord } : rawRecord,
      );
      if (!parsed.ok) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: parsed.projectId ?? dirName,
          sourcePath: recordPath,
          reason: 'invalid-schema',
          detail: parsed.detail,
          rawPayload: parsedRaw,
          unknownFields: parsed.unknownFields,
          detectedAt,
        });
        continue;
      }

      if (parsed.record.id !== dirName || (envelopeProjectId && envelopeProjectId !== dirName)) {
        quarantinedPerProjectIds.add(dirName);
        quarantinedProjects.push({
          projectId: dirName,
          sourcePath: recordPath,
          reason: 'id-mismatch',
          detail: `Folder "${dirName}" does not match record id "${parsed.record.id}".`,
          rawPayload: parsedRaw,
          detectedAt,
        });
        continue;
      }

      const record = parsed.record;
      if (envelopeGuardParsed?.data && !record.downgradeProtection) {
        record.downgradeProtection = envelopeGuardParsed.data;
      }
      const guard = effectiveDowngradeProtection(record) ?? envelopeGuardParsed?.data;
      const savedAt =
        isEnvelope && typeof parsedRaw.savedAt === 'number' && Number.isInteger(parsedRaw.savedAt)
          ? parsedRaw.savedAt
          : record.updatedAt;
      const { preservedUnknownFields } = parsed;
      perProject.set(record.id, {
        formatVersion: envelopeVersion ?? 1,
        projectId: record.id,
        savedAt,
        recordHash: recordFingerprint(record),
        ...(preservedUnknownFields ? { preservedUnknownFields } : {}),
        ...(guard ? { downgradeGuard: guard } : {}),
        record,
      });
    }

    // Include previously quarantined legacy entries preserved on disk so diagnostics remain visible.
    try {
      const preservedRaw = await readFile(this.quarantinedLegacyPath, 'utf8');
      const parsedPreserved: unknown = JSON.parse(preservedRaw);
      if (Array.isArray(parsedPreserved)) {
        for (const item of parsedPreserved) {
          if (
            isPlainRecord(item) &&
            typeof item.sourcePath === 'string' &&
            typeof item.reason === 'string' &&
            typeof item.detail === 'string' &&
            typeof item.detectedAt === 'number'
          ) {
            quarantinedProjects.push({
              ...(typeof item.projectId === 'string' ? { projectId: item.projectId } : {}),
              sourcePath: item.sourcePath,
              reason: item.reason as QuarantineReason,
              detail: item.detail,
              ...('rawPayload' in item ? { rawPayload: item.rawPayload } : {}),
              ...(isPlainRecord(item.unknownFields) ? { unknownFields: item.unknownFields } : {}),
              detectedAt: item.detectedAt,
            });
          }
        }
      }
    } catch (error) {
      if (!isEnoent(error)) {
        // Leave untouched; read-only inspection never repairs files.
      }
    }

    // 3. Read legacy records.json (read-only) and reconcile with per-project envelopes.
    let legacyState: ProjectStoreInspection['legacyState'] = 'absent';
    let recoveredFromSnapshots = false;
    let recoveryCutoffAt: number | undefined;
    let unrecoverable = false;
    let unrecoverableReason: string | undefined;

    const merged = new Map<
      string,
      { envelope: StoredProjectEnvelope; source: ProjectReconciliationRow['source'] }
    >();
    for (const [id, envelope] of perProject) {
      merged.set(id, { envelope, source: 'per-project' });
    }

    let legacyRaw: string | undefined;
    try {
      legacyRaw = await readFile(this.path, 'utf8');
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }

    if (legacyRaw !== undefined) {
      const legacyHash = sha256Hex(legacyRaw);
      let parsedLegacy: unknown;
      try {
        parsedLegacy = JSON.parse(legacyRaw);
        if (!Array.isArray(parsedLegacy)) throw new Error('records.json must be a JSON array.');
        legacyState = 'valid';
      } catch (error) {
        legacyState = 'truncated-or-corrupt';
        if (perProject.size > 0) {
          recoveredFromSnapshots = true;
          recoveryCutoffAt = Math.max(...[...perProject.values()].map((env) => env.savedAt));
          for (const [id, entry] of merged) {
            merged.set(id, { envelope: entry.envelope, source: 'per-project-snapshot' });
          }
        } else {
          unrecoverable = true;
          unrecoverableReason = `records.json is truncated or corrupted (${formatError(error)}) and no valid per-project snapshot exists.`;
        }
      }

      if (legacyState === 'valid' && Array.isArray(parsedLegacy)) {
        const legacyUnchangedMirror =
          indexState === 'present' && index?.legacyMirrorHash === legacyHash;
        if (!legacyUnchangedMirror) {
          const externalLegacyEdit =
            indexState === 'present' &&
            index?.legacyMirrorHash !== undefined &&
            index.legacyMirrorHash !== legacyHash;

          // Detect duplicate identities within records.json before accepting entries.
          const idCounts = new Map<string, number>();
          for (const item of parsedLegacy) {
            if (isPlainRecord(item) && typeof item.id === 'string' && item.id.trim()) {
              idCounts.set(item.id, (idCounts.get(item.id) ?? 0) + 1);
            }
          }
          const duplicateIds = new Set<string>(
            [...idCounts.entries()].filter(([, count]) => count > 1).map(([id]) => id),
          );

          for (const item of parsedLegacy) {
            const rawId = isPlainRecord(item) && typeof item.id === 'string' ? item.id : undefined;
            if (rawId && duplicateIds.has(rawId)) {
              quarantinedProjects.push({
                projectId: rawId,
                sourcePath: this.path,
                reason: 'duplicate-id',
                detail: `Duplicate Project id "${rawId}" found in records.json; isolated to prevent cross-overwrite.`,
                rawPayload: item,
                detectedAt,
              });
              merged.delete(rawId);
              continue;
            }
            if (rawId && quarantinedPerProjectIds.has(rawId)) {
              // Per-project file on disk is corrupted/quarantined; do not mask it with stale legacy data.
              continue;
            }
            const parsed = parseSingleRecord(item);
            if (!parsed.ok) {
              quarantinedProjects.push({
                projectId: parsed.projectId,
                sourcePath: this.path,
                reason: 'invalid-schema',
                detail: parsed.detail,
                rawPayload: item,
                ...(parsed.unknownFields ? { unknownFields: parsed.unknownFields } : {}),
                detectedAt,
              });
              continue;
            }

            const record = parsed.record;
            const existing = perProject.get(record.id);
            const guard = effectiveDowngradeProtection(record);
            if (existing) {
              const existingProtected =
                existing.downgradeGuard !== undefined ||
                effectiveDowngradeProtection(existing.record) !== undefined;
              if (existingProtected) {
                // Never allow a legacy records.json write to overwrite or weaken a protected v2 project.
                if (recordFingerprint(record) !== existing.recordHash) {
                  downgradeBlockedLegacyOverrides.push(record.id);
                }
                continue;
              }
              if (externalLegacyEdit || record.updatedAt > existing.record.updatedAt) {
                const preservedUnknownFields = mergeUnknownFields(
                  existing.preservedUnknownFields,
                  parsed.preservedUnknownFields,
                );
                const reconciledRecord = keepWhatLegacyCannotHold(record, existing.record);
                merged.set(record.id, {
                  source: 'legacy',
                  envelope: {
                    formatVersion: existing.formatVersion,
                    projectId: reconciledRecord.id,
                    savedAt: reconciledRecord.updatedAt,
                    recordHash: recordFingerprint(reconciledRecord),
                    ...(preservedUnknownFields ? { preservedUnknownFields } : {}),
                    ...(guard ? { downgradeGuard: guard } : {}),
                    record: reconciledRecord,
                  },
                });
              }
            } else {
              merged.set(record.id, {
                source: 'legacy',
                envelope: {
                  formatVersion: 1,
                  projectId: record.id,
                  savedAt: record.updatedAt,
                  recordHash: recordFingerprint(record),
                  ...(parsed.preservedUnknownFields
                    ? { preservedUnknownFields: parsed.preservedUnknownFields }
                    : {}),
                  ...(guard ? { downgradeGuard: guard } : {}),
                  record,
                },
              });
            }
          }
        }
      }
    }

    // Preserve deterministic ordering (matches index order when present, else legacy order or createdAt desc).
    const orderedEntries = [...merged.values()];
    if (index?.order?.length) {
      const rank = new Map(index.order.map((id, idx) => [id, idx]));
      orderedEntries.sort((a, b) => {
        const ra = rank.get(a.envelope.projectId);
        const rb = rank.get(b.envelope.projectId);
        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra !== undefined) return -1;
        if (rb !== undefined) return 1;
        return (
          b.envelope.record.createdAt - a.envelope.record.createdAt ||
          a.envelope.projectId.localeCompare(b.envelope.projectId)
        );
      });
    } else if (perProject.size > 0) {
      orderedEntries.sort(
        (a, b) =>
          b.envelope.record.createdAt - a.envelope.record.createdAt ||
          a.envelope.projectId.localeCompare(b.envelope.projectId),
      );
    }

    const envelopes = orderedEntries.map((entry) => entry.envelope);
    const records = envelopes.map((env) => env.record);
    const reconciliation = orderedEntries.map((entry) =>
      buildReconciliationRow(entry.envelope, entry.source),
    );
    const downgradeProtectedIds = envelopes
      .filter((env) => env.downgradeGuard !== undefined)
      .map((env) => env.projectId);

    let storageMode: ProjectStoreInspection['storageMode'];
    if (
      perProject.size === 0 &&
      legacyState === 'absent' &&
      quarantinedProjects.length === 0 &&
      indexState === 'missing'
    ) {
      storageMode = 'empty';
    } else if (indexState === 'present' && index?.mode === 'per-project') {
      storageMode = 'per-project';
    } else if (perProject.size > 0 && legacyState === 'valid' && indexState !== 'present') {
      storageMode = 'migrating';
    } else if (perProject.size > 0) {
      storageMode = 'per-project';
    } else {
      storageMode = 'legacy-only';
    }

    return {
      root: this.root,
      legacyPath: this.path,
      storageMode,
      indexState,
      legacyState,
      recoveredFromSnapshots,
      ...(recoveryCutoffAt !== undefined ? { recoveryCutoffAt } : {}),
      unrecoverable,
      ...(unrecoverableReason ? { unrecoverableReason } : {}),
      records,
      envelopes,
      quarantinedProjects,
      downgradeProtectedIds,
      downgradeBlockedLegacyOverrides,
      reconciliation,
    };
  }

  /** Loads healthy records and caches unknown fields + diagnostics; throws only when wholly unrecoverable. */
  async loadWithReport(): Promise<ProjectStoreInspection> {
    const inspection = await this.inspectReadOnly();
    if (inspection.unrecoverable) {
      throw new UnrecoverableProjectStoreError(
        inspection.unrecoverableReason ?? 'Project store cannot be recovered.',
      );
    }
    this.preservedUnknown.clear();
    this.knownHealthyIds.clear();
    this.quarantinedIds.clear();
    this.persistedProjectState.clear();
    this.persistedLegacyMirrorHash = undefined;
    this.persistedDowngradeHeldHash = undefined;
    const sourceById = new Map(inspection.reconciliation.map((row) => [row.projectId, row.source]));
    for (const envelope of inspection.envelopes) {
      this.knownHealthyIds.add(envelope.projectId);
      if (envelope.preservedUnknownFields) {
        this.preservedUnknown.set(envelope.projectId, envelope.preservedUnknownFields);
      }
      const source = sourceById.get(envelope.projectId);
      if (
        (source === 'per-project' || source === 'per-project-snapshot') &&
        envelope.formatVersion === PROJECT_STORAGE_FORMAT_VERSION
      ) {
        const guard = envelope.downgradeGuard ?? effectiveDowngradeProtection(envelope.record);
        this.persistedProjectState.set(envelope.projectId, {
          signature: envelopeWriteSignature(
            envelope.recordHash,
            guard,
            envelope.preservedUnknownFields,
          ),
          savedAt: envelope.savedAt,
        });
      }
    }
    for (const item of inspection.quarantinedProjects) {
      if (item.projectId) this.quarantinedIds.add(item.projectId);
    }
    this.lastInspection = inspection;
    return inspection;
  }

  async load(): Promise<ProjectRecord[]> {
    return (await this.loadWithReport()).records;
  }

  lastReport(): ProjectStoreInspection | undefined {
    return this.lastInspection;
  }

  /**
   * Verified legacy-to-per-project migration with atomic index switch.
   * Safe to interrupt at any stage (`before-backup`, `after-backup`, `after-project-staged`,
   * `before-switch`, `after-switch`): re-running finishes cleanly without losing data or double-writing.
   */
  async migrateLegacy(options: MigrateLegacyOptions = {}): Promise<MigrationResult> {
    if (this.writerVersion < PROJECT_STORAGE_FORMAT_VERSION) {
      throw new DowngradeProtectionError(
        [],
        ['Legacy writer cannot perform v2 per-project migration.'],
      );
    }

    const inspection = await this.loadWithReport();
    await options.onStage?.({ stage: 'before-backup' });

    let backupPath: string | undefined;
    let backupHash: string | undefined;
    try {
      // Never overwrite an already-existing initial migration backup (e.g. during corrupt index rebuild).
      const existingBackup = await readFile(this.legacyBackupPath, 'utf8');
      backupPath = this.legacyBackupPath;
      backupHash = sha256Hex(existingBackup);
      await options.onStage?.({ stage: 'after-backup', backupPath, backupHash });
    } catch (error) {
      if (!isEnoent(error)) throw error;
      try {
        const rawLegacy = await readFile(this.path, 'utf8');
        const expectedHash = sha256Hex(rawLegacy);
        await writeFileAtomically(this.legacyBackupPath, rawLegacy);
        const verified = await readFile(this.legacyBackupPath, 'utf8');
        if (sha256Hex(verified) !== expectedHash) {
          throw new Error('Legacy records.json backup verification failed; migration aborted.');
        }
        backupPath = this.legacyBackupPath;
        backupHash = expectedHash;
        await options.onStage?.({ stage: 'after-backup', backupPath, backupHash });
      } catch (legacyError) {
        if (!isEnoent(legacyError)) throw legacyError;
      }
    }

    const now = this.now();
    const stagedIds: string[] = [];
    const indexProjects: ProjectStoreIndex['projects'] = {};
    const total = inspection.envelopes.length;

    for (let i = 0; i < total; i += 1) {
      const env = inspection.envelopes[i];
      const guard = env.downgradeGuard ?? effectiveDowngradeProtection(env.record);
      const nextEnv: StoredProjectEnvelope = {
        formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
        projectId: env.projectId,
        savedAt: now,
        recordHash: recordFingerprint(env.record),
        ...(env.preservedUnknownFields
          ? { preservedUnknownFields: env.preservedUnknownFields }
          : {}),
        ...(guard ? { downgradeGuard: guard } : {}),
        record: env.record,
      };
      const serialized = JSON.stringify(nextEnv);
      const targetPath = this.projectRecordPath(env.projectId);
      await writeFileAtomically(targetPath, serialized);
      const verifyRaw = await readFile(targetPath, 'utf8');
      if (sha256Hex(verifyRaw) !== sha256Hex(serialized)) {
        throw new Error(`Staged record verification failed for Project ${env.projectId}.`);
      }
      stagedIds.push(env.projectId);
      indexProjects[env.projectId] = {
        updatedAt: env.record.updatedAt,
        savedAt: now,
        formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
        recordHash: nextEnv.recordHash,
        downgradeProtected: guard !== undefined,
        ...(guard ? { downgradeReasons: [...guard.reasons] } : {}),
      };
      await options.onStage?.({
        stage: 'after-project-staged',
        projectId: env.projectId,
        index: i,
        total,
      });
    }

    const legacyQuarantined = inspection.quarantinedProjects.filter(
      (item) => item.sourcePath === this.path,
    );
    if (legacyQuarantined.length > 0) {
      await writeFileAtomically(this.quarantinedLegacyPath, JSON.stringify(legacyQuarantined));
    }

    await options.onStage?.({ stage: 'before-switch', stagedIds });

    const compatibleRecords = inspection.records
      .filter((record) => effectiveDowngradeProtection(record) === undefined)
      .map(toLegacyCompatibleRecord);
    const compatibleJson = JSON.stringify(compatibleRecords);
    await writeFileAtomically(this.path, compatibleJson);

    const downgradeProtectedIds = inspection.envelopes
      .filter(
        (env) => (env.downgradeGuard ?? effectiveDowngradeProtection(env.record)) !== undefined,
      )
      .map((env) => env.projectId);

    const switchedAt = this.now();
    const index: ProjectStoreIndex = {
      formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
      mode: 'per-project',
      switchedAt,
      legacyMirrorHash: sha256Hex(compatibleJson),
      ...(backupPath ? { legacyBackupPath: backupPath } : {}),
      downgradeProtectedIds,
      order: stagedIds,
      projects: indexProjects,
    };
    await writeFileAtomically(this.indexPath, JSON.stringify(index));
    await options.onStage?.({ stage: 'after-switch', switchedAt });

    const after = await this.loadWithReport();
    return {
      migratedIds: stagedIds,
      quarantinedProjects: after.quarantinedProjects,
      ...(backupPath ? { backupPath } : {}),
      ...(backupHash ? { backupHash } : {}),
      switchedAt,
      reconciliation: after.reconciliation,
    };
  }

  /**
   * Read-only downgrade reconciliation report: separates compatible records from
   * v2-protected projects whose active restrictions or pending intents must remain
   * read-only and blocked from legacy takeover.
   */
  async prepareDowngrade(): Promise<DowngradeReconciliationReport> {
    const inspection = await this.inspectReadOnly();
    const compatibleRecords: ProjectRecord[] = [];
    const heldReadOnlyProjects: DowngradeHeldProject[] = [];

    for (const envelope of inspection.envelopes) {
      const guard = envelope.downgradeGuard ?? effectiveDowngradeProtection(envelope.record);
      if (guard) {
        heldReadOnlyProjects.push({
          projectId: envelope.projectId,
          name: envelope.record.name,
          recordPath: this.projectRecordPath(envelope.projectId),
          reasons: [...guard.reasons],
          ruleRevision: guard.ruleRevision,
          activeRestrictions: guard.activeRestrictions,
          pendingIntents: guard.pendingIntents,
        });
      } else {
        compatibleRecords.push(envelope.record);
      }
    }

    return {
      canLegacyTakeOver: heldReadOnlyProjects.length === 0,
      compatibleRecords,
      heldReadOnlyProjects,
      quarantinedProjects: inspection.quarantinedProjects,
      legacyBackupPath: this.legacyBackupPath,
    };
  }

  async save(records: ProjectRecord[], checkCurrent?: () => void): Promise<void> {
    checkCurrent?.();

    // Downgrade protection: a legacy writer (v1) must NEVER blindly overwrite a store
    // that holds v2-protected projects (active restrictions or pending intents).
    if (this.writerVersion < PROJECT_STORAGE_FORMAT_VERSION) {
      const existing = await this.inspectReadOnly();
      const protectedEnvelopes = existing.envelopes.filter((env) => {
        const guard = env.downgradeGuard ?? effectiveDowngradeProtection(env.record);
        return guard !== undefined && guard.minWriterVersion > this.writerVersion;
      });
      const futureQuarantined = existing.quarantinedProjects.filter(
        (item) => item.reason === 'unsupported-version',
      );
      if (
        protectedEnvelopes.length > 0 ||
        existing.downgradeProtectedIds.length > 0 ||
        futureQuarantined.length > 0
      ) {
        const ids = [
          ...new Set([
            ...existing.downgradeProtectedIds,
            ...protectedEnvelopes.map((env) => env.projectId),
            ...futureQuarantined.flatMap((item) => (item.projectId ? [item.projectId] : [])),
          ]),
        ];
        const reasons = [
          ...new Set([
            ...protectedEnvelopes.flatMap((env) => {
              const guard = env.downgradeGuard ?? effectiveDowngradeProtection(env.record);
              return guard ? guard.reasons : [];
            }),
            ...futureQuarantined.map((item) => item.detail),
          ]),
        ];
        throw new DowngradeProtectionError(ids, reasons);
      }
      await writeFileAtomically(this.path, JSON.stringify(records), checkCurrent);
      return;
    }

    // Track previously healthy project ids owned by this store so deletions remove
    // only explicitly deleted healthy records, never touching quarantined files on disk.
    const previousHealthy = new Set<string>(this.knownHealthyIds);
    let previousBackupPath: string | undefined;
    try {
      const parsedIndex = indexSchema.safeParse(JSON.parse(await readFile(this.indexPath, 'utf8')));
      if (parsedIndex.success) {
        previousBackupPath = parsedIndex.data.legacyBackupPath;
      }
    } catch (error) {
      if (!isEnoent(error)) {
        // Rebuilding index cleanly on save.
      }
    }

    const now = this.now();
    const nextIds = new Set<string>();
    const indexProjects: ProjectStoreIndex['projects'] = {};
    const downgradeProtectedIds: string[] = [];
    const downgradeHeld: DowngradeHeldProject[] = [];
    const nextPersistedState = new Map<string, { signature: string; savedAt: number }>();

    for (const record of records) {
      nextIds.add(record.id);
      const guard = effectiveDowngradeProtection(record);
      const unknown = this.preservedUnknown.get(record.id);
      const recordHash = recordFingerprint(record);
      const signature = envelopeWriteSignature(recordHash, guard, unknown);
      const previous = this.persistedProjectState.get(record.id);
      let savedAt = now;
      if (previous && previous.signature === signature) {
        savedAt = previous.savedAt;
      } else {
        const envelope: StoredProjectEnvelope = {
          formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
          projectId: record.id,
          savedAt: now,
          recordHash,
          ...(unknown && Object.keys(unknown).length > 0
            ? { preservedUnknownFields: unknown }
            : {}),
          ...(guard ? { downgradeGuard: guard } : {}),
          record,
        };
        await writeFileAtomically(
          this.projectRecordPath(record.id),
          JSON.stringify(envelope),
          checkCurrent,
        );
      }
      nextPersistedState.set(record.id, { signature, savedAt });
      indexProjects[record.id] = {
        updatedAt: record.updatedAt,
        savedAt,
        formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
        recordHash,
        downgradeProtected: guard !== undefined,
        ...(guard ? { downgradeReasons: [...guard.reasons] } : {}),
      };
      if (guard) {
        downgradeProtectedIds.push(record.id);
        downgradeHeld.push({
          projectId: record.id,
          name: record.name,
          recordPath: this.projectRecordPath(record.id),
          reasons: [...guard.reasons],
          ruleRevision: guard.ruleRevision,
          activeRestrictions: guard.activeRestrictions,
          pendingIntents: guard.pendingIntents,
        });
      }
    }

    // Remove per-project record files ONLY for deleted healthy projects (never quarantined ones).
    for (const oldId of previousHealthy) {
      if (!nextIds.has(oldId) && !this.quarantinedIds.has(oldId)) {
        this.preservedUnknown.delete(oldId);
        this.persistedProjectState.delete(oldId);
        await rm(this.projectRecordPath(oldId), { force: true }).catch(() => undefined);
      }
    }

    // Compatible legacy mirror contains ONLY projects safe for a legacy v1 reader,
    // strictly stripped to baseline 771d245a schema fields.
    const compatibleRecords = records
      .filter((record) => effectiveDowngradeProtection(record) === undefined)
      .map(toLegacyCompatibleRecord);
    const compatibleJson = JSON.stringify(compatibleRecords);
    const compatibleHash = sha256Hex(compatibleJson);
    if (this.persistedLegacyMirrorHash !== compatibleHash) {
      await writeFileAtomically(this.path, compatibleJson, checkCurrent);
      this.persistedLegacyMirrorHash = compatibleHash;
    }

    const nextDowngradeHeldHash =
      downgradeHeld.length > 0 ? sha256Hex(JSON.stringify(downgradeHeld)) : 'none';
    if (this.persistedDowngradeHeldHash !== nextDowngradeHeldHash) {
      if (downgradeHeld.length > 0) {
        await writeFileAtomically(
          this.downgradeManifestPath,
          JSON.stringify({
            formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
            updatedAt: now,
            canLegacyTakeOver: false,
            heldReadOnlyProjects: downgradeHeld,
          }),
          checkCurrent,
        );
      } else {
        await rm(this.downgradeManifestPath, { force: true }).catch(() => undefined);
      }
      this.persistedDowngradeHeldHash = nextDowngradeHeldHash;
    }

    const index: ProjectStoreIndex = {
      formatVersion: PROJECT_STORAGE_FORMAT_VERSION,
      mode: 'per-project',
      switchedAt: now,
      legacyMirrorHash: compatibleHash,
      ...(previousBackupPath ? { legacyBackupPath: previousBackupPath } : {}),
      downgradeProtectedIds,
      order: records.map((record) => record.id),
      projects: indexProjects,
    };
    await writeFileAtomically(this.indexPath, JSON.stringify(index), checkCurrent);

    this.knownHealthyIds.clear();
    for (const id of nextIds) this.knownHealthyIds.add(id);
    this.persistedProjectState.clear();
    for (const [id, state] of nextPersistedState) this.persistedProjectState.set(id, state);
  }

  // ProjectService serializes all writes, so at most one handoff can be between renames.
  saveHandoffUndo(undo: z.infer<typeof handoffUndo>) {
    return writeFileAtomically(`${this.path}.handoff`, JSON.stringify(undo));
  }

  async loadHandoffUndo() {
    try {
      return handoffUndo.parse(JSON.parse(await readFile(`${this.path}.handoff`, 'utf8')));
    } catch (error) {
      if (isEnoent(error)) return undefined;
      throw error;
    }
  }

  clearHandoffUndo() {
    return rm(`${this.path}.handoff`, { force: true });
  }
}
