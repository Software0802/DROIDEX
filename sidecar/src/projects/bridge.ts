import { z } from 'zod/v3';
import {
  PROJECT_HARNESSES,
  PROJECT_MEMORY_CATEGORIES,
  PROJECT_PROTOCOL_VERSION,
  type ProjectEvent,
  type ServerEvent,
} from '@droidex/protocol';
import {
  dispatchSettingsSchema,
  projectMarkSchema,
  projectPreferenceChangeSchema,
  projectConditionEvidenceInputSchema,
  projectMergeProofInputSchema,
  projectTaskCommitContributorSchema,
} from '@droidex/protocol/wire';

import {
  downgradeProjectMemoryToLegacy,
  migrateProjectMemoryToDedicatedRoot,
  previewProjectMemoryMigration,
  toMigrationOutcome,
  undoProjectMemoryMigration,
} from './firstMateMigration.js';
import { effectiveDowngradeProtection } from './projectIsolation.js';
import { changeProjectContext, readProjectContext, searchNotes } from './projectStartPack.js';
import { type ProjectUsagePort, readProjectUsage } from './projectUsage.js';
import type { ProjectRuntime } from './ProjectRuntime.js';
import type { ProjectService } from './ProjectService.js';
import { createTeller, type TellRuntime } from './tellWorkers.js';
import { toProtocolCleanupPreviewEntry } from './projectStateHelpers.js';
import {
  type PersistedLedgerReceipt,
  type ProjectBridgeReply,
  ProjectRequestLedger,
} from './projectRequestLedger.js';

const id = z.string().min(1).max(200);
const optionalVersion = {
  clientProtocolVersion: z.number().int().min(1).max(100).optional(),
};
const optionalRevision = {
  expectedRevision: z.number().int().min(0).optional(),
};
const requestId = { requestId: id, ...optionalVersion };
const project = { ...requestId, projectId: id };
const projectWrite = { ...project, ...optionalRevision };
const path = z.string().min(1).max(200);
const message = z.string().trim().min(1).max(20_000);
const lead = z.object({ provider: z.enum(PROJECT_HARNESSES), modelId: id.optional() }).strict();
const conditionInput = z
  .object({
    id,
    title: z.string().trim().min(1).max(300),
    kind: z.enum([
      'reproduction',
      'fix-verification',
      'independent-review',
      'merge-proof',
      'report-delivery',
      'custom',
    ]),
    boundTaskId: id.nullable().optional(),
    independentOfFixSource: z.boolean().optional(),
    independentOfDoneWhenChange: z.boolean().optional(),
  })
  .strict();

const reach = z.enum(['none', 'read', 'message']);
const accessChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project'), projectId: id, reach }).strict(),
  z.object({ kind: z.literal('bot'), botId: id, reach }).strict(),
  z
    .object({
      kind: z.literal('use'),
      use: z.enum(['personalMemory', 'workspaceMemory', 'library']),
      enabled: z.boolean(),
    })
    .strict(),
]);

const notePath = z.string().regex(/^notes\/[a-z0-9-]{1,64}\.md$/);
const memoryText = z.string().min(1).max(100_000);
const memoryDraft = z
  .object({
    rules: z.string().max(100_000),
    leadRules: z.string().max(100_000),
    decisions: z.string().max(100_000),
    privateEntries: z.array(id).max(2000),
    discardEntries: z.array(id).max(2000),
  })
  .strict();
const contextChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('goal'), text: z.string().trim().min(1).max(20_000) }).strict(),
  z.object({ kind: z.literal('pin'), path: notePath, pinned: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal('note'),
      path: notePath.optional(),
      title: z.string().trim().min(1).max(120),
      body: z.string().trim().min(1).max(100_000),
      baseVersion: id.optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal('instructions'), text: z.string().max(20_000), baseVersion: id })
    .strict(),
  z
    .object({ kind: z.literal('lead-instructions'), text: z.string().max(20_000), baseVersion: id })
    .strict(),
  z
    .object({
      kind: z.literal('first-mate-memory'),
      text: z.string().max(100_000),
      baseVersion: id,
    })
    .strict(),
  z
    .object({
      kind: z.literal('remember'),
      text: memoryText,
      format: z
        .object({
          title: z.string().max(90),
          body: z.string().max(300),
          category: z.enum(PROJECT_MEMORY_CATEGORIES),
        })
        .strict()
        .optional(),
      replaces: memoryText.optional(),
      baseVersion: id.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('forget'), text: memoryText, baseVersion: id.optional() }).strict(),
  z
    .object({
      kind: z.literal('tidy-every'),
      days: z.union([z.literal(1), z.literal(3), z.literal(7), z.null()]),
    })
    .strict(),
  z.object({ kind: z.literal('tidy-now') }).strict(),
  z.object({ kind: z.literal('memory-proposal'), id, approve: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal('memory-cleanup'),
      baseVersion: id,
      libraryVersion: id,
      draft: memoryDraft,
      proposalId: id.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('memory-cleanup-undo'), baseVersion: id }).strict(),
  z.object({ kind: z.literal('tidy-undo') }).strict(),
  z.object({ kind: z.literal('restore'), text: memoryText }).strict(),
]);

const narrowedKind = z.enum([
  'local-only',
  'no-cloud',
  'no-outbound',
  'no-network',
  'no-delete',
  'no-merge',
  'no-publish',
]);

const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('projects.list'), ...optionalVersion }).strict(),
  z
    .object({
      type: z.literal('project.create'),
      ...requestId,
      name: z.string().max(200),
      goal: z.string().max(20_000),
      cwd: z.string().min(1).max(4_096),
      lead,
      mark: projectMarkSchema.optional(),
    })
    .strict(),
  z.object({ type: z.literal('project.read'), ...project }).strict(),
  z.object({ type: z.literal('project.detail.read'), ...project }).strict(),
  z.object({ type: z.literal('project.cleanup.preview'), ...project }).strict(),
  z
    .object({ type: z.literal('project.rename'), ...projectWrite, name: z.string().max(200) })
    .strict(),
  z
    .object({
      type: z.literal('project.look.set'),
      ...projectWrite,
      pinned: z.boolean().optional(),
      mark: projectMarkSchema.optional(),
    })
    .strict(),
  z.object({ type: z.literal('project.dispatch.read'), ...requestId }).strict(),
  z
    .object({
      type: z.literal('project.dispatch.set'),
      ...requestId,
      levels: dispatchSettingsSchema.shape.levels.strict().nullable().optional(),
      review: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.cleanup.set'),
      ...projectWrite,
      enabled: z.boolean(),
      scope: z.enum(['merged-task-resources-v1', 'merged-task-resources-v2']).optional(),
    })
    .strict(),
  z
    .object({ type: z.literal('project.access.set'), ...projectWrite, change: accessChange })
    .strict(),
  z
    .object({
      type: z.literal('project.preferences.set'),
      ...projectWrite,
      change: projectPreferenceChangeSchema,
    })
    .strict(),
  z.object({ type: z.literal('project.lead.set'), ...projectWrite, lead }).strict(),
  z.object({ type: z.literal('project.archive'), ...projectWrite, archived: z.boolean() }).strict(),
  z.object({ type: z.literal('project.delete'), ...projectWrite }).strict(),
  z.object({ type: z.literal('project.files.list'), ...project }).strict(),
  z.object({ type: z.literal('project.message'), ...projectWrite, text: message }).strict(),
  z.object({ type: z.literal('project.worker.continue'), ...projectWrite, workerId: id }).strict(),
  /** The user's yes to a task's drawn screens. No agent can send it. */
  z.object({ type: z.literal('project.design.approve'), ...projectWrite, taskId: id }).strict(),
  z
    .object({
      type: z.literal('project.tell'),
      ...projectWrite,
      messageId: id,
      text: message,
      retry: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.answer'),
      ...projectWrite,
      waitingId: id,
      answer: message,
    })
    .strict(),
  z
    .object({
      type: z.literal('project.conditions.update'),
      ...project,
      expectedRevision: z.number().int().min(0),
      conditions: z.array(conditionInput).max(100),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.evidence.record'),
      ...projectWrite,
      conditionId: id,
      evidence: projectConditionEvidenceInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('project.merge_proof.verify'),
      ...projectWrite,
      conditionId: id,
      mergeProof: projectMergeProofInputSchema,
      forTaskId: id.optional(),
      forTaskRevision: z.number().int().min(1),
      forConditionRevision: z.number().int().min(1),
      note: z.string().max(1_000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.task.accept'),
      ...project,
      taskId: id,
    })
    .strict(),
  z
    .object({
      type: z.literal('project.task_commit.record'),
      ...projectWrite,
      taskId: id,
      commit: z.string().trim().min(4).max(128),
      contributor: projectTaskCommitContributorSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.restriction.decide'),
      ...project,
      expectedRevision: z.number().int().min(0),
      restrictionId: id,
      decision: z.enum(['confirm-block', 'narrow', 'revoke']),
      verbatim: message,
      narrowedKinds: z.array(narrowedKind).min(1).max(7).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.restriction.retry_save'),
      ...projectWrite,
    })
    .strict(),
  z.object({ type: z.literal('project.plan.read'), ...project }).strict(),
  z.object({ type: z.literal('project.worker.plan.read'), ...project, appSessionId: id }).strict(),
  z.object({ type: z.literal('project.worker.diff.read'), ...project, workerId: id }).strict(),
  z
    .object({
      type: z.literal('project.context.read'),
      ...project,
      memoryDraft: memoryDraft.optional(),
    })
    .strict(),
  z
    .object({ type: z.literal('project.notes.search'), ...project, query: z.string().max(200) })
    .strict(),
  z.object({ type: z.literal('project.environment.read'), ...project }).strict(),
  z.object({ type: z.literal('project.usage.read'), ...project }).strict(),
  z
    .object({ type: z.literal('project.context.change'), ...projectWrite, change: contextChange })
    .strict(),
  z.object({ type: z.literal('project.file.read'), ...project, path }).strict(),
  z
    .object({
      type: z.literal('project.file.write'),
      ...projectWrite,
      path,
      content: z.string().max(1_000_000),
      baseVersion: id.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.memory_migration.preview'),
      ...requestId,
      projectId: id.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('project.memory_migration.run'),
      ...requestId,
      projectId: id.optional(),
    })
    .strict(),
  z.object({ type: z.literal('project.memory_migration.undo'), ...requestId }).strict(),
  z
    .object({
      type: z.literal('project.memory_migration.downgrade'),
      ...requestId,
      restoreLeadInstructions: z.boolean().optional(),
    })
    .strict(),
]);

type Command = Exclude<z.infer<typeof commandSchema>, { type: 'projects.list' }>;
type Reply = Exclude<ProjectEvent, { type: 'projects.snapshot' }>;
interface Projects {
  projects: ProjectService;
  runtime: TellRuntime & { designs: Pick<ProjectRuntime['designs'], 'approve'> } & Pick<
      ProjectRuntime,
      | 'answerGate'
      | 'answerFailure'
      | 'continueWorker'
      | 'recordAnswer'
      | 'setLead'
      | 'archive'
      | 'delete'
      | 'reclaimWorktrees'
    >;
}

const READ_ONLY_COMMANDS = new Set<Command['type']>([
  'project.read',
  'project.dispatch.read',
  'project.detail.read',
  'project.cleanup.preview',
  'project.files.list',
  'project.plan.read',
  'project.file.read',
  'project.worker.plan.read',
  'project.worker.diff.read',
  'project.context.read',
  'project.notes.search',
  'project.environment.read',
  'project.usage.read',
  'project.memory_migration.preview',
]);

/**
 * Answers Projects commands from the window and Remote browsers.
 * Write commands are tracked in a persistent idempotency ledger surviving >128
 * requests and restarts; read commands check live authorization and never replay
 * stale or revoked details from cache.
 */
export function createProjectCommandHandler(
  ready: () => Promise<Projects>,
  emit: (event: ServerEvent) => void,
  options?: {
    ledgerPath?: string;
    /** A chat's newest to-do list from its stored history. */
    readPlan?: (appSessionId: string) => Promise<string | null>;
    usage?: ProjectUsagePort;
  },
): (command: unknown) => Promise<boolean> {
  let ledgerPromise: Promise<ProjectRequestLedger> | undefined;
  const tell = createTeller();

  async function getLedger(): Promise<ProjectRequestLedger> {
    ledgerPromise ??= (async () => {
      if (options?.ledgerPath) return new ProjectRequestLedger(options.ledgerPath);
      try {
        const { projects } = await ready();
        return new ProjectRequestLedger(
          typeof projects.requestLedgerPath === 'function'
            ? projects.requestLedgerPath()
            : undefined,
        );
      } catch {
        return new ProjectRequestLedger(undefined);
      }
    })();
    return ledgerPromise;
  }

  return async (value) => {
    if (!isProjectRequest(value)) return false;
    const parsed = commandSchema.safeParse(value);
    if (!parsed.success) {
      const parsedRequestId = id.safeParse(value.requestId);
      if (parsedRequestId.success)
        emit(failure(value.type, parsedRequestId.data, 'Invalid Projects command.'));
      else
        emit({
          type: 'error',
          code: 'project.invalid_command',
          message: 'Invalid Projects command.',
        });
      return true;
    }
    const command = parsed.data;
    if (command.type === 'projects.list') {
      try {
        const { projects } = await ready();
        emit({
          type: 'projects.snapshot',
          projects: projects.list(),
          unreadable: projects.unreadable(),
        });
      } catch (error) {
        emit({ type: 'error', code: 'project.load_failed', message: errorMessage(error) });
      }
      return true;
    }

    const serialized = JSON.stringify(command);
    const ledger = await getLedger();

    // Read-only queries validate requestId uniqueness across BOTH read and write spaces
    // while always evaluating live authorization (never serving stale/revoked cached details).
    if (READ_ONLY_COMMANDS.has(command.type)) {
      const ok = await ledger.registerReadRequest(command.requestId, serialized);
      if (!ok) {
        emit(
          failure(
            command.type,
            command.requestId,
            'Request identity was reused with different arguments.',
          ),
        );
        return true;
      }
      emit(await runCommand(ready, command, ledger, tell, options));
      return true;
    }

    const projectId = 'projectId' in command ? command.projectId : undefined;
    try {
      const outcome = await ledger.resolve(
        command.requestId,
        serialized,
        () => runCommand(ready, command, ledger, tell, options),
        projectId,
        (receipt, reqId) => hydrateLedgerReceipt(ready, receipt, reqId),
      );
      if (outcome.conflict) {
        emit(
          failure(
            command.type,
            command.requestId,
            'Request identity was reused with different arguments.',
          ),
        );
        return true;
      }
      emit(outcome.reply);
      return true;
    } catch (error) {
      emit(failure(command.type, command.requestId, errorMessage(error)));
      return true;
    }
  };
}

async function hydrateLedgerReceipt(
  ready: () => Promise<Projects>,
  receipt: PersistedLedgerReceipt,
  requestId: string,
): Promise<ProjectBridgeReply> {
  if (!receipt.ok) {
    return failure(receipt.type, requestId, receipt.error ?? 'Projects command failed.');
  }
  const { projects } = await ready();
  if (receipt.type === 'project.file.result') {
    if (receipt.projectId && receipt.path && projects.find(receipt.projectId)) {
      try {
        const liveFile = await projects.readFile(receipt.projectId, receipt.path);
        return {
          type: 'project.file.result',
          requestId,
          ok: true,
          path: receipt.path,
          content: liveFile.content,
          version: receipt.version ?? liveFile.version,
        };
      } catch {
        // Fall through with minimal receipt if file was moved/removed later.
      }
    }
    return {
      type: 'project.file.result',
      requestId,
      ok: true,
      path: receipt.path ?? '',
      content: '',
      version: receipt.version ?? '',
    };
  }
  const liveProject =
    receipt.projectId && projects.find(receipt.projectId)
      ? projects.read(receipt.projectId)
      : undefined;
  return {
    type: 'project.result',
    requestId,
    ok: true,
    ...(liveProject ? { project: liveProject } : {}),
  };
}

function assertClientCompatibleForWrite(
  projects: ProjectService,
  projectId: string,
  clientProtocolVersion: number | undefined,
): void {
  const version = clientProtocolVersion ?? 1;
  if (version >= PROJECT_PROTOCOL_VERSION) return;
  const record = projects.find(projectId);
  if (!record) return;
  const hasProtection =
    effectiveDowngradeProtection(record) !== undefined ||
    projects.activeRestrictions(projectId).length > 0 ||
    projects.unsavedRestrictionHold(projectId) !== undefined;
  if (hasProtection) {
    throw new Error(
      `LEGACY_CLIENT_BLOCKED_BY_ACTIVE_RESTRICTIONS: Client protocol v${String(version)} cannot mutate Project ${projectId} while v${String(PROJECT_PROTOCOL_VERSION)} restrictions or downgrade protection are active. Upgrade client or use read-only views.`,
    );
  }
}

function assertRuleRevisionIfProvided(
  projects: ProjectService,
  projectId: string,
  expectedRevision: number | undefined,
): void {
  if (expectedRevision === undefined) return;
  const current = projects.effectiveRuleRevision(projectId);
  if (expectedRevision !== current) {
    throw new Error(
      `REVISION_CONFLICT: Expected rule revision ${String(expectedRevision)}, but current revision is ${String(current)}.`,
    );
  }
}

async function runCommand(
  ready: () => Promise<Projects>,
  command: Command,
  ledger: ProjectRequestLedger,
  tell: ReturnType<typeof createTeller>,
  options?: {
    readPlan?: (appSessionId: string) => Promise<string | null>;
    usage?: ProjectUsagePort;
  },
): Promise<Reply> {
  const { requestId } = command;
  try {
    const { projects, runtime } = await ready();
    switch (command.type) {
      case 'project.create': {
        const { name, goal, cwd, lead, mark } = command;
        const { provider, modelId } = lead;
        const project = await projects.create({
          name,
          goal,
          cwd,
          lead: modelId === undefined ? { provider } : { provider, modelId },
          mark,
        });
        // The goal is the user's first message, and it starts the lead.
        if (goal.trim())
          await projects.queueWake(project.id, {
            kind: 'message',
            text: goal,
            messageId: `goal:${project.id}`,
          });
        return { type: 'project.result', requestId, ok: true, project: projects.read(project.id) };
      }
      case 'project.read':
        return {
          type: 'project.result',
          requestId,
          ok: true,
          project: projects.read(command.projectId),
        };
      case 'project.detail.read': {
        await projects.refreshAcceptance(command.projectId);
        const detail = projects.readDetail(command.projectId);
        return { type: 'project.detail.result', requestId, ok: true, detail };
      }
      case 'project.cleanup.preview': {
        const previews = (await projects.previewWorktreeCleanup(command.projectId)).map(
          toProtocolCleanupPreviewEntry,
        );
        return {
          type: 'project.cleanup.preview.result',
          requestId,
          ok: true,
          projectId: command.projectId,
          readOnly: true,
          sideEffects: { moved: 0, deleted: 0, unregistered: 0, killedProcesses: 0, pruned: 0 },
          previews,
        };
      }
      case 'project.rename': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const project = await projects.rename(command.projectId, command.name);
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.look.set': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const { pinned, mark } = command;
        const project = await projects.setLook(command.projectId, { pinned, mark });
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.dispatch.read': {
        const dispatch = await projects.dispatch.read();
        return { type: 'project.result', requestId, ok: true, dispatch };
      }
      case 'project.dispatch.set': {
        const { levels, review } = command;
        const dispatch = await projects.dispatch.save({ levels, review });
        return { type: 'project.result', requestId, ok: true, dispatch };
      }
      case 'project.cleanup.set': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const project = await projects.setAutoCleanup(
          command.projectId,
          command.enabled,
          command.scope,
        );
        if (project.cleanupAuthorized) runtime.reclaimWorktrees(command.projectId, true);
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.access.set': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const project = await projects.setAccess(command.projectId, command.change);
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.preferences.set': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const project = await projects.setPreferences(command.projectId, command.change);
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.lead.set': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const { provider, modelId } = command.lead;
        const project = await runtime.setLead(
          command.projectId,
          modelId === undefined ? { provider } : { provider, modelId },
        );
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.archive': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const project = await runtime.archive(command.projectId, command.archived);
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.delete':
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await runtime.delete(command.projectId);
        await ledger.purgeProject(command.projectId);
        return { type: 'project.result', requestId, ok: true };
      case 'project.files.list': {
        const files = await projects.files(command.projectId);
        return { type: 'project.files.result', requestId, ok: true, files };
      }
      case 'project.design.approve':
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await runtime.designs.approve(command.projectId, command.taskId);
        return { type: 'project.result', requestId, ok: true };
      case 'project.message':
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await projects.queueWake(command.projectId, {
          kind: 'message',
          text: command.text,
          messageId: `cmd:${requestId}`,
        });
        return { type: 'project.result', requestId, ok: true };
      case 'project.tell': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        const told = await tell(projects, runtime, command);
        return { type: 'project.result', requestId, ok: true, told };
      }
      case 'project.answer': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const { projectId, waitingId, answer } = command;
        const item = projects.find(projectId)?.waiting.find(({ id }) => id === waitingId);
        let prompt = item?.text;
        const options: readonly string[] = item?.options ?? [];
        const tapped = options.includes(answer);
        if (item?.kind === 'failure' && (item.choices || tapped))
          await runtime.answerFailure(projectId, waitingId, answer);
        else if (item?.kind !== 'gate') await projects.answer(projectId, waitingId, answer);
        else if (answer === 'Approve' || answer === 'Deny')
          prompt = await runtime.answerGate(projectId, waitingId, answer);
        else throw new Error('Answer Approve or Deny.');
        if (prompt && tapped && item?.kind !== 'question')
          runtime.recordAnswer(projectId, prompt, answer);
        return { type: 'project.result', requestId, ok: true };
      }
      case 'project.conditions.update': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        const project = await projects.updateConditionsWithRevision(
          command.projectId,
          command.expectedRevision,
          command.conditions,
        );
        return { type: 'project.result', requestId, ok: true, project };
      }
      case 'project.evidence.record': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await projects.recordConditionEvidence(command.projectId, command.conditionId, {
          ...command.evidence,
          verified: true,
          ...(command.evidence.mergeProofInput
            ? {
                mergeProofInput: {
                  ...command.evidence.mergeProofInput,
                  verificationMode: 'real-git' as const,
                },
              }
            : {}),
        });
        return {
          type: 'project.result',
          requestId,
          ok: true,
          project: projects.read(command.projectId),
        };
      }
      case 'project.merge_proof.verify': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const verification = await projects.verifyMergeProofForCondition(
          command.projectId,
          command.conditionId,
          { ...command.mergeProof, verificationMode: 'real-git' },
          {
            ...(command.forTaskId ? { forTaskId: command.forTaskId } : {}),
            forTaskRevision: command.forTaskRevision,
            forConditionRevision: command.forConditionRevision,
            ...(command.note !== undefined ? { note: command.note } : {}),
          },
        );
        if (!verification.allowed) {
          throw new Error(
            `${verification.errorCode ?? 'MERGE_PROOF_REJECTED'}: ${verification.visibleSummary}`,
          );
        }
        return {
          type: 'project.result',
          requestId,
          ok: true,
          project: projects.read(command.projectId),
        };
      }
      case 'project.task_commit.record': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await projects.recordTaskCommit(
          command.projectId,
          command.taskId,
          command.commit,
          command.contributor
            ? {
                ...command.contributor,
                modelFamily: command.contributor.modelFamily ?? 'unknown',
              }
            : undefined,
        );
        return {
          type: 'project.result',
          requestId,
          ok: true,
          project: projects.read(command.projectId),
        };
      }
      case 'project.worker.continue':
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await runtime.continueWorker(command.projectId, command.workerId);
        return { type: 'project.result', requestId, ok: true };
      case 'project.task.accept': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        await projects.acceptTask(command.projectId, command.taskId);
        return { type: 'project.result', requestId, ok: true };
      }
      case 'project.restriction.decide': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await projects.clarifyRestriction(command.projectId, command.restrictionId, {
          decision: command.decision,
          source: 'structured',
          verbatim: command.verbatim,
          messageId: `cmd:${requestId}`,
          ...(command.narrowedKinds ? { narrowedKinds: command.narrowedKinds } : {}),
        });
        return {
          type: 'project.result',
          requestId,
          ok: true,
          project: projects.read(command.projectId),
        };
      }
      case 'project.restriction.retry_save': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        await projects.retryPendingRestrictionSave(command.projectId);
        return {
          type: 'project.result',
          requestId,
          ok: true,
          project: projects.read(command.projectId),
        };
      }
      case 'project.plan.read': {
        const plan = await projects.plan(command.projectId);
        return { type: 'project.plan.result', requestId, ok: true, plan };
      }
      case 'project.worker.plan.read': {
        const { projectId, appSessionId } = command;
        // Only this Project's own workers, so a request never reads another chat.
        const own = projects
          .read(projectId)
          .tasks.some((task) => task.workers.some((w) => w.appSessionId === appSessionId));
        const readPlan = options?.readPlan;
        if (!own || !readPlan) throw new Error('This chat is not a worker of the Project.');
        const todos = await readPlan(appSessionId);
        return { type: 'project.worker.plan.result', requestId, ok: true, todos };
      }
      case 'project.worker.diff.read': {
        const diff = await projects.readWorkerDiff(command.projectId, command.workerId);
        return { type: 'project.worker.diff.result', requestId, ok: true, diff };
      }
      case 'project.environment.read': {
        const environment = await projects.environment(command.projectId);
        return { type: 'project.environment.result', requestId, ok: true, environment };
      }
      case 'project.context.read': {
        const context = await readProjectContext(projects, command.projectId, command.memoryDraft);
        return { type: 'project.context.result', requestId, ok: true, context };
      }
      case 'project.notes.search': {
        const paths = await searchNotes(projects, command.projectId, command.query);
        return { type: 'project.notes.result', requestId, ok: true, paths };
      }
      case 'project.usage.read': {
        if (!options?.usage) throw new Error('Usage cannot be read here.');
        const usage = await readProjectUsage(projects, command.projectId, options.usage);
        return { type: 'project.usage.result', requestId, ok: true, usage };
      }
      case 'project.context.change': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        await changeProjectContext(projects, command.projectId, command.change);
        return { type: 'project.result', requestId, ok: true };
      }
      case 'project.file.read': {
        const file = await projects.readFile(command.projectId, command.path);
        return { type: 'project.file.result', requestId, ok: true, path: command.path, ...file };
      }
      case 'project.file.write': {
        assertClientCompatibleForWrite(projects, command.projectId, command.clientProtocolVersion);
        assertRuleRevisionIfProvided(projects, command.projectId, command.expectedRevision);
        const { projectId, path, content, baseVersion } = command;
        const version = await projects.writeFile(projectId, path, content, baseVersion);
        return { type: 'project.file.result', requestId, ok: true, path, content, version };
      }
      case 'project.memory_migration.preview': {
        const preview = await previewProjectMemoryMigration({
          projectsDataDir: projects.firstMate.projectsDataDir(),
          profileDir: projects.firstMate.directory.resolution.profileDir,
          ...(command.projectId ? { projectId: command.projectId } : {}),
        });
        return {
          type: 'project.memory_migration.preview.result',
          requestId,
          ok: true,
          preview,
        };
      }
      case 'project.memory_migration.run': {
        const lease = projects.firstMate.directory.activeLease();
        const result = await migrateProjectMemoryToDedicatedRoot({
          projectsDataDir: projects.firstMate.projectsDataDir(),
          profileDir: projects.firstMate.directory.resolution.profileDir,
          ...(lease ? { lease } : {}),
          ...(command.projectId ? { projectId: command.projectId } : {}),
          liveProjects: projects.firstMate.liveMigrationPort(),
        });
        return {
          type: 'project.memory_migration.result',
          requestId,
          ok: true,
          outcome: toMigrationOutcome(result),
        };
      }
      case 'project.memory_migration.undo': {
        const lease = projects.firstMate.directory.activeLease();
        const outcome = await undoProjectMemoryMigration({
          projectsDataDir: projects.firstMate.projectsDataDir(),
          profileDir: projects.firstMate.directory.resolution.profileDir,
          ...(lease ? { lease } : {}),
          liveProjects: projects.firstMate.liveMigrationPort(),
        });
        return {
          type: 'project.memory_migration.result',
          requestId,
          ok: true,
          outcome,
        };
      }
      case 'project.memory_migration.downgrade': {
        const lease = projects.firstMate.directory.activeLease();
        const outcome = await downgradeProjectMemoryToLegacy({
          projectsDataDir: projects.firstMate.projectsDataDir(),
          profileDir: projects.firstMate.directory.resolution.profileDir,
          ...(lease ? { lease } : {}),
          ...(command.restoreLeadInstructions !== undefined
            ? { restoreLeadInstructions: command.restoreLeadInstructions }
            : {}),
          liveProjects: projects.firstMate.liveMigrationPort(),
        });
        return {
          type: 'project.memory_migration.result',
          requestId,
          ok: true,
          outcome,
        };
      }
    }
  } catch (error) {
    return failure(command.type, command.requestId, errorMessage(error));
  }
}

function failure(commandType: string, requestId: string, error: string): Reply {
  return { type: resultType(commandType), requestId, ok: false, error };
}

function resultType(commandType: string): Reply['type'] {
  switch (commandType) {
    case 'project.files.list':
      return 'project.files.result';
    case 'project.environment.read':
      return 'project.environment.result';
    case 'project.context.read':
      return 'project.context.result';
    case 'project.notes.search':
      return 'project.notes.result';
    case 'project.usage.read':
      return 'project.usage.result';
    case 'project.file.read':
    case 'project.file.write':
      return 'project.file.result';
    case 'project.worker.plan.read':
      return 'project.worker.plan.result';
    case 'project.worker.diff.read':
      return 'project.worker.diff.result';
    case 'project.plan.read':
      return 'project.plan.result';
    case 'project.detail.read':
      return 'project.detail.result';
    case 'project.cleanup.preview':
      return 'project.cleanup.preview.result';
    case 'project.memory_migration.preview':
      return 'project.memory_migration.preview.result';
    case 'project.memory_migration.run':
    case 'project.memory_migration.undo':
    case 'project.memory_migration.downgrade':
      return 'project.memory_migration.result';
    default:
      return 'project.result';
  }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 8_192) || 'Projects command failed.';
}

function isProjectRequest(value: unknown): value is { type: string } & Record<string, unknown> {
  if (!value || typeof value !== 'object' || !('type' in value) || typeof value.type !== 'string')
    return false;
  return value.type.startsWith('project.') || value.type.startsWith('projects.');
}
