import {
  DROID_PROFILES,
  PROJECT_HARNESSES,
  PROJECT_MEMORY_CATEGORIES,
  PROJECT_MEMORY_LAYER_KEYS,
  WORK_KINDS,
  WORK_LEVELS,
  WORK_LEVEL_LABELS,
  catalogModel,
  type DroidProfile,
  type ModelInfo,
  type ProjectPlan,
  type ProjectTaskBasis,
  type ProviderKind,
  type ReasoningEffort,
  type WorkerRoute,
} from '@droidex/protocol';
import {
  projectMergeProofInputSchema,
  projectMemoryCleanupTextSchema,
  projectReviewCandidateInputSchema,
  projectTaskCommitContributorSchema,
  reasoningEffortSchema,
} from '@droidex/protocol/wire';
import { z } from 'zod';

import { droidProfileLabel, enabledDroidProfiles } from '../droidProfiles.js';
import { reserveLeadAllowance } from './dispatchQuota.js';
import { WORKER_REPORT_GUIDE } from '../sessionGuidance.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import type { LibraryService } from '../library/LibraryService.js';
import { prWatchTools, type PrWatchPort } from '../pullRequests/prWatchTools.js';
import { comparableBenchmark, type ModelBenchmarkEntry } from './modelBenchmark.js';
import { workerFolder } from './projectFolder.js';
import {
  buildingNote,
  designsUnder,
  drawingBrief,
  keepDesignWaits,
  type ProjectDesigns,
} from './designTasks.js';
import { parsePlan, PROJECT_PROSE_GUIDE, type Brief } from './formats.js';
import {
  levelEffort,
  levelFor,
  matchesName,
  nextLevelUp,
  type Named,
  type Offering,
  type RouteResult,
  type WorkShape,
} from './dispatchRouting.js';
import { addStop, placeWork, stopFor } from './dispatchStops.js';
import { shipsChange, stepLine } from './workSteps.js';
import type { MemberGate } from './gateApproval.js';
import type { PullRequestPort } from './pullRequests.js';
import { failureOffer, moveChoices, moveTargets } from './failureOffers.js';
import { effortFor } from './sessions.js';
import {
  isBlocked,
  checkReview,
  MAX_WAKE_MINUTES,
  reviewConflict,
  unsettledStartText,
  type ProjectService,
} from './ProjectService.js';
import { projectModel } from './projectPreferences.js';
import type { MergeProofInput } from './projectProofs.js';
import { otherProjectTools } from './otherProjects.js';
import type { LEAD_TOOL_NAMES } from './projectMcpPolicy.js';
import { tidyLines, tidyMemory } from './projectTidy.js';
import { makeMemory, MEMORY_GUIDE } from './projectMemory.js';
import {
  bounded,
  artifactKind,
  defaultWorkerLabel,
  text,
  WORKER_LABEL_LIMIT,
  workerId,
} from './projectInputs.js';
import { localTime } from './localTime.js';
import type { WorkerLaunchBenchmarkMeta } from './modelBenchmark.js';
import { cut, errorMessage, minutesAgo, projectTool, tooSoon } from './projectTools.js';
import { EMPTY_FIRST_MATE_VERSION } from './firstMateMemory.js';
import { noteList, openNote, readProjectStart } from './projectStartPack.js';
import type {
  EarlierRun,
  ProjectRecord,
  ProjectTask,
  ProjectWorker,
  QueuedWorkerLaunch,
  WakeRequest,
  WorktreeRegistration,
} from './types.js';
import { harnessNames as names } from '../providers/harnessNames.js';

type Pending = { requestId: string; summary: string } & (
  | { kind: 'permission'; gate: Exclude<MemberGate, 'none'> }
  | { kind: 'permission'; gate: 'none'; inspect(): unknown }
  | { kind: 'question'; options: string[] }
);

interface Worker {
  harness: ProviderKind;
  model: string;
  branch: string;
  worktree: string;
  ports?: string;
  activity: 'busy' | 'idle' | 'stopped';
  pending: readonly Pending[];
}

interface WorktreeChanges {
  lastCommitAt?: number;
  lastUncommittedChangeAt?: number;
}

interface Assignment {
  worktree?: string;
  branch?: string;
  baseCommit?: string;
  worktreeRegistration?: WorktreeRegistration;
  ports: string | null;
  appSessionId?: string;
  removeUnstartedWorktree?: () => Promise<void>;
}

type Answer = { option: string } | { text: string } | { decision: 'allow' | 'deny' };

interface HarnessLimit {
  resetAt?: number;
  overLimit: boolean;
}

/** Bound to the launching Project and lead generation, never to a model-supplied session. */
export interface LeadToolPort {
  readonly turn?: { readonly identity: symbol; readonly autoFix: boolean; announce(): void };
  prWatch?: PrWatchPort;
  designs?: ProjectDesigns;
  library?: Pick<
    LibraryService,
    'searchArtifacts' | 'readArtifact' | 'requireReachable' | 'resolveObjectFile'
  > & {
    memory: Pick<LibraryService['memory'], 'search' | 'sharesGlobal'>;
  };
  benchmarkEntries?(): readonly ModelBenchmarkEntry[];
  /** What a Project's lead last told the user. */
  leadSaid(appSessionId: string): Promise<string>;
  isCurrent(): boolean;
  userMessages(): readonly { id: string; text: string }[];
  limits: HarnessLimits['read'];
  /** Every model a signed-in account can run now, with what that account has left. */
  offerings(): Promise<Offering[]>;
  /** Whether this turn began with the user's own words. */
  userTurn(): boolean;
  limit(provider: ProviderKind, profile?: DroidProfile): Promise<HarnessLimit>;
  harness(
    provider: ProviderKind,
    profile?: DroidProfile,
  ): Promise<
    HarnessLimit &
      (
        | { available: false; reason?: string }
        | { available: true; models: readonly ModelInfo[]; defaultModel: string }
      )
  >;
  worker(workerId: string, appSessionId?: string): Worker | undefined;
  workerChanges(worktree: string): Promise<WorktreeChanges | undefined>;
  /** Bind before the first turn, without a session id for a queued workspace.
   * Reuse the task's workspace on restart. A refusal or throw must not leave
   * a worker able to start or run; 'unknown' means one may be running. */
  startWorker: (
    input: QueuedWorkerLaunch & {
      taskId: string;
      workerId: string;
      label: string;
      reviewBase?: string;
      queue: boolean;
      actionText?: string;
      executionLocation?: 'local' | 'cloud' | 'remote';
      benchmark?: WorkerLaunchBenchmarkMeta;
    },
    bind: (assignment: Assignment) => Promise<string>,
  ) => Promise<Assignment | null | undefined | 'unknown'>;
  onWorkerCancelled?(taskId: string, worker: ProjectWorker): void;
  messageWorker(appSessionId: string, message: string): Promise<'now' | 'next-turn' | 'unknown'>;
  answeredRequest(
    appSessionId: string,
    requestId: string,
  ): { by: 'user' | 'lead'; at: number } | undefined;
  answerWorker(appSessionId: string, requestId: string, answer: Answer): void | Promise<void>;
  interruptWorker(appSessionId: string, mode: 'turn' | 'end', reason: string): Promise<void>;
  hasTranscript(appSessionId: string): Promise<boolean>;
  /** Starts a read-only rescue agent on the worker's transcript and worktree. */
  rescue(
    taskId: string,
    worker: ProjectWorker,
  ): Promise<{ harness: ProviderKind; model: string; appSessionId: string }>;
  updatesThisWake(): number;
  postUpdate(kind: 'result' | 'blocker' | 'summary', text: string, taskId?: string): number;
}

const task = z.string().regex(/^T[1-9][0-9]*$/, 'Use a task id such as T1.');
const line = (max: number) =>
  bounded(max)
    .min(1)
    .refine((value) => /^(?=.*\S)[^\r\n\u2028\u2029]+$/.test(value), 'Write one line.');
const harness = z.enum(PROJECT_HARNESSES);
const profileInput = z.enum(['main', ...DROID_PROFILES]).optional();
const worker = workerId.optional();
const startInput = z.object({
  task,
  worker: worker.describe('Restart a paused or done worker in place. Omit for a new worker.'),
  title: line(80)
    .optional()
    .describe(
      'Give this worker a two- to four-word title that makes sense on a button, like "Add auth tests", with no IDs or role names such as "T2 tests" or "tester".',
    ),
  role: line(WORKER_LABEL_LIMIT).optional(),
  kind: z
    .enum(WORK_KINDS)
    .optional()
    .describe(
      'What the work is, required for a new worker. plan, retrieval, research and reproduce find something out and ship nothing; implement, fix and chore ship a change; operation is a named effect. DROIDEX picks the model from it.',
    ),
  basis: task
    .optional()
    .describe(
      'The finished task whose report specifies this work, or whose reproduction it fixes. Its report goes into this worker’s brief. Name it only when that task carries it.',
    ),
  design: z
    .boolean()
    .optional()
    .describe(
      'A plan worker that draws the screens on a Design canvas. The user edits and approves them, and tasks that depend on this one wait for that approval.',
    ),
  skipped_plan_because: line(200)
    .optional()
    .describe(
      'For a direct build without a basis: which of the tests for skipping a plan passed. The user sees it.',
    ),
  level: z
    .enum(WORK_LEVELS)
    .optional()
    .describe(
      'Only when this work is clearly harder or simpler than its kind. premium counts only in a turn where the user asked for the strongest model for it.',
    ),
  escalate_from: worker.describe(
    'Replace an unsatisfactory attempt one level above the model it used. First ask the same worker to redo the work, or use this when the user asks for a stronger model.',
  ),
  rework: z
    .literal(true)
    .optional()
    .describe(
      'Set on a restart with worker when the earlier work was unsatisfactory and this worker should redo it.',
    ),
  harness: harness
    .optional()
    .describe(
      'Only when the user asked for this harness. Otherwise leave it out and DROIDEX picks.',
    ),
  review_of: worker.describe(
    'Review a worker on this task in a fresh checkout from its branch head.',
  ),
  model: bounded(120)
    .optional()
    .describe(
      'Only a model the user asked for, as its id or harness/id. It is used or waited for, never swapped. Otherwise leave it out.',
    ),
  effort: reasoningEffortSchema
    .optional()
    .describe(
      'The reasoning level. When the user named one for this model or this kind of work, pass exactly that, for small steps such as opening or merging a pull request too. Leave it out otherwise; the work’s level sets it. check_limits with a harness lists each model’s levels.',
    ),
  ultracode: z
    .boolean()
    .optional()
    .describe(
      'Ultracode on top of the effort, which uses limits faster. Pass true only when the user asked for it. check_limits with a harness lists the models that run it.',
    ),
  profile: profileInput,
  // A model can't count characters, so each field takes more than it advises.
  task_text: text(1_000).describe('Keep it under 600 characters.'),
  context: bounded(1_200).optional().describe('Keep it under 800 characters.'),
  already_decided: bounded(1_200).optional().describe('Keep it under 800 characters.'),
  temporary_rule: z
    .object({
      until_task: task,
      text: text(1_200),
    })
    .optional()
    .describe(
      'A rule for this brief that ends once the named task is accepted. Use the existing approval system for permissions.',
    ),
  may_touch: z.array(line(200)).max(20).describe('Globs relative to the repository.'),
  difficulty: z
    .object({
      scope: z.number().int().min(0).max(3).optional(),
      cross_process: z.number().int().min(0).max(3).optional(),
      unknown: z.number().int().min(0).max(3).optional(),
      risk: z.number().int().min(0).max(3).optional(),
    })
    .strict()
    .optional()
    .describe('Optional 0-3 difficulty scores for scope, cross_process, unknown, and risk.'),
  your_words: bounded(4_000)
    .optional()
    .describe('Exact excerpt of one user message on this goal. Omit for the goal.'),
});
/** What the lead says was merged. The service reads everything else from Git, and a flat
 *  schema keeps the nullable fields Codex cannot take out of the tool. */
const mergeClaim = projectMergeProofInputSchema
  .pick({
    actualTargetRef: true,
    expectedSourceCommit: true,
    expectedTargetParent: true,
    mergeMethod: true,
  })
  .extend({ mergeCommit: z.string().min(1) })
  // Anything else a caller claims about the merge is read from Git instead.
  .strip();

function claimedMerge(cwd: string, claim: z.infer<typeof mergeClaim>): MergeProofInput {
  return {
    ...claim,
    expectedRepo: cwd,
    actualRepo: cwd,
    expectedTargetRef: claim.actualTargetRef,
    actualFirstParent: null,
    actualSecondParent: null,
    resultTree: null,
    reachableOnCurrentTarget: false,
    revertedOnCurrentTarget: false,
  };
}
const answerInput = z.object({
  task,
  worker,
  request_id: bounded(64),
  decision: z.enum(['allow', 'deny']).optional(),
  option: bounded(200).optional(),
  text: bounded(2_000).optional().describe(PROJECT_PROSE_GUIDE),
});
const planInput = z.object({
  base_version: z
    .string()
    .length(16)
    .regex(/^[0-9a-f]{16}$/i, 'Use the version from list_agents.')
    .optional(),
  reason: text(200),
  tasks: z
    .array(
      z
        .object({
          id: task,
          title: line(80).describe(
            'Give this task a plain title that makes sense on a button, like "Add auth tests", with no IDs or role names such as "T2 tests" or "tester".',
          ),
          owner: text(WORKER_LABEL_LIMIT),
          order: z
            .number()
            .int()
            .min(1)
            .max(Number.MAX_SAFE_INTEGER)
            .describe(
              'Queue priority: 1 for work affecting use, 2 for new features; equal numbers start in arrival order.',
            ),
          depends_on: z
            .array(task)
            .optional()
            .describe(
              'Only tasks whose verified results this task needs. Required for a new task; [] declares none. Omit to keep an existing task’s dependencies.',
            ),
          harness: harness
            .optional()
            .describe(
              'Only when the user asked for this harness for the task. Omit it otherwise; a task keeps the one it has.',
            ),
          reviews: task.optional().describe('Omit to keep what an existing task reviews.'),
          done_when: text(300),
          assumptions: z.array(line(200)).max(10),
        })
        .strict(),
    )
    .min(1),
  remove: z
    .array(task)
    .optional()
    .describe('Tasks to drop from the plan. One that is done or has a worker stays.'),
});
const wakeInput = z.object({
  kind: z.enum(['time', 'pull-request', 'limit-reset']),
  at: bounded(64)
    .optional()
    .describe('Time wakes only: ISO 8601 or local YYYY-MM-DD HH:MM. Give this or in_minutes.'),
  in_minutes: z.number().int().min(5).max(MAX_WAKE_MINUTES).optional().describe('Time wakes only.'),
  task: task.optional().describe('The task to look at.'),
  worker: worker.describe('Pull-request wakes only.'),
  harness: harness.optional().describe('Limit-reset wakes only.'),
  profile: profileInput,
  note: text(200).describe(PROJECT_PROSE_GUIDE),
});

function launchProfile(provider: ProviderKind, profile: z.infer<typeof profileInput>) {
  if (profile && provider !== 'droid') throw new Error('profile: only Droid has profiles.');
  if (profile === 'main') return undefined;
  if (profile && !enabledDroidProfiles().includes(profile))
    throw new Error('profile: choose main or an enabled Droid profile.');
  return profile;
}

/** A start that names nothing itself runs where its task's plan entry says, as 1.8.4 set it up. */
function withPlanned(
  input: z.infer<typeof startInput>,
  shape: WorkShape,
  {
    spec,
    label,
    earlier,
  }: { spec: ProjectPlan['tasks'][number]; label: string; earlier: EarlierRun | undefined },
): z.infer<typeof startInput> {
  const { harness } = spec;
  const named = input.model ?? input.profile ?? (input.harness !== harness && input.harness);
  // A reviewer may not run where the builder does, so the plan's harness is not for it.
  const isReviewer = (role: string) => role.toLowerCase() === 'reviewer';
  if (!harness || named || (isReviewer(label) && !isReviewer(spec.owner))) return input;
  if (!earlier || earlier.harness !== harness) return { ...input, harness };
  // A stronger model was asked for, so only the harness and its login stay.
  if (shape.asked || shape.redo) return { ...input, harness, profile: earlier.profile };
  return { ...earlier, ...input };
}

type RecordSnapshot = Readonly<ProjectRecord>;
type LeadToolName = (typeof LEAD_TOOL_NAMES)[number];

/**
 * Whether what a lead tool read is still true. A wake queued meanwhile only
 * changes the inbox, so it must not refuse the tool. Every save rebuilds the
 * task and waiting lists but keeps each unchanged entry, so entries compare by identity.
 */
function sameLeadState(a: RecordSnapshot, b: RecordSnapshot): boolean {
  const sameItems = <T>(x: readonly T[], y: readonly T[]) =>
    x === y || (x.length === y.length && x.every((item, i) => item === y[i]));
  return (
    a === b ||
    (a.goal === b.goal &&
      a.cwd === b.cwd &&
      a.lead === b.lead &&
      sameItems(a.tasks, b.tasks) &&
      sameItems(a.waiting, b.waiting))
  );
}

export function leadTools(
  projectId: string,
  projects: ProjectService,
  port: LeadToolPort,
  pullRequests: PullRequestPort,
) {
  const define = projectTool<LeadToolName, RecordSnapshot>(current, () => port.turn?.identity);
  function currentTurn(identity?: symbol) {
    const turn = port.turn;
    if (identity !== turn?.identity) throw new Error('This turn ended. Try on the next wake.');
    return turn;
  }

  function current(expected?: RecordSnapshot) {
    const record = projects.leadRecord(projectId);
    if (!port.isCurrent()) throw new Error('This lead session is no longer active.');
    if (expected && !sameLeadState(record, expected))
      throw new Error('This Project changed. Check list_agents and try again.');
    return record;
  }

  async function planFor(record?: RecordSnapshot) {
    const file = await projects.readPlan(projectId);
    current(record);
    if (!file) return undefined;
    return { version: file.version, parsed: parsePlan(file.content) };
  }

  async function taskFor(record: RecordSnapshot | undefined, id: string) {
    const file = await planFor(record);
    record ??= current();
    if (!file) throw new Error('There is no PLAN.md yet. Write it with update_plan first.');
    if (!file.parsed.ok) throw new Error(file.parsed.problems.join('\n'));
    const plan = { ...file.parsed.value, version: file.version };
    const spec = plan.tasks.find((entry) => entry.id === id);
    if (!spec) throw new Error(`${id} is not in PLAN.md. Add it with update_plan first.`);
    const task: ProjectTask = record.tasks.find((entry) => entry.id === id) ?? {
      id,
      state: 'planned',
      workers: [],
    };
    return { plan, spec, task };
  }

  async function handoffStaleness(
    record: RecordSnapshot,
    worker: ProjectWorker,
    updatedAt: number | undefined,
  ) {
    if (updatedAt === undefined) return staleReason(updatedAt, undefined);
    const changes = worker.worktree ? await port.workerChanges(worker.worktree) : undefined;
    current(record);
    return staleReason(updatedAt, changes);
  }

  /** The worker whose transcript and HANDOFF.md speak for a stopped task: its latest. */
  function lastWorker(task: ProjectTask) {
    return task.workers.findLast((w) => w.appSessionId !== undefined);
  }

  function workerCandidates(task: ProjectTask, id: string | undefined) {
    const candidates = task.workers.filter((worker) => !id || worker.id === id);
    if (id && !candidates.length)
      throw new Error(`${id} is not on ${task.id}. Check list_agents for its worker ids.`);
    return candidates;
  }

  function oneWorker<T extends { worker: ProjectWorker }>(task: ProjectTask, eligible: T[]) {
    if (eligible.length > 1) {
      const choices = eligible
        .map(({ worker }) => `${worker.id} (${names[worker.harness]})`)
        .join(', ');
      throw new Error(`${task.id} has multiple matching workers: ${choices}. Specify worker.`);
    }
    return eligible.at(0);
  }

  function select(
    task: ProjectTask,
    id: string | undefined,
    matches: (worker: ProjectWorker, live: Worker | undefined) => boolean = () => true,
  ) {
    const candidates = workerCandidates(task, id)
      .map((worker) => ({ worker, live: port.worker(worker.id, worker.appSessionId) }))
      .filter(({ worker, live }) => matches(worker, live));
    return oneWorker(task, candidates);
  }

  async function start(input: z.infer<typeof startInput>, initial: RecordSnapshot) {
    const { task: id } = input;
    const known = initial.tasks.find((t) => t.id === id);
    for (const worker of known?.workers ?? []) {
      if (
        worker.pendingStart &&
        (input.worker === worker.id || (!input.worker && !projects.isInterruptedStart(worker)))
      )
        await projects.retryWorkerStartSettlement(projectId, id, worker.id, current);
    }
    const { plan, task, spec } = await taskFor(undefined, id);
    const record = current();
    if (task.state === 'done')
      throw new Error(`${id} is done. Add a new task with update_plan to do more.`);
    if (task.pendingQuestion)
      throw new Error(`${id} is waiting on your question to the user. Start it after the answer.`);
    const previous = input.worker ? select(task, input.worker)?.worker : undefined;
    if (input.rework && !previous) throw new Error('Name the worker to ask for a redo.');
    const profile = previous && launchProfile(input.harness ?? previous.harness, input.profile);
    const label =
      input.role?.trim() ??
      previous?.label ??
      (input.review_of ? 'reviewer' : defaultWorkerLabel(spec.owner));
    if (previous) {
      if (previous.failure)
        throw new Error(
          `${previous.id} is recovering. Wait for it or end it with interrupt_agent.`,
        );
      if (previous.state !== 'paused' && previous.state !== 'done')
        throw new Error(
          `${previous.id} is ${previous.state}. Only a paused or done worker can restart.`,
        );
      if (
        (input.harness && input.harness !== previous.harness) ||
        label !== previous.label ||
        input.review_of ||
        input.escalate_from
      )
        throw new Error(
          `Restart ${previous.id} in its own worktree as ${previous.label} on ${names[previous.harness]}. Omit role, harness, review_of and escalate_from.`,
        );
    }
    const drawing = previous
      ? previous.id === task.design?.workerId
      : input.design === true || stopFor(record, id)?.shape.design === true;
    if (drawing) {
      if (!port.designs) throw new Error('Canvas is unavailable, so nothing can be drawn.');
      if (input.review_of || (!previous && input.kind !== 'plan'))
        throw new Error('design draws screens: start it with kind plan.');
      if (!task.design && task.workers.length)
        throw new Error(`${id} already has other work. Draw the design on a new task.`);
    } else if (task.design && !input.review_of) {
      throw new Error(`${id} draws the design. Build it in a new task that depends_on ${id}.`);
    }
    const basisDesign = record.tasks.find((entry) => entry.id === input.basis)?.design;
    if (
      basisDesign &&
      !designsUnder(record.tasks, spec.dependsOn).some((d) => d.id === input.basis)
    )
      throw new Error(
        `${input.basis ?? ''} is a design. Add it to ${id}'s depends_on, so ${id} waits for the user's approval.`,
      );
    // The switch can change while the new chat opens. Check again at admission.
    const actionText = [
      spec.title,
      input.task_text,
      spec.doneWhen,
      input.context ?? '',
      input.already_decided ?? '',
      input.temporary_rule?.text ?? '',
    ].join('\n');
    function checkStart() {
      current();
      projects.assertActionAllowed(projectId, {
        kind: 'start_agent',
        taskId: id,
        ...(previous ? { workerId: previous.id } : {}),
        text: actionText,
      });
      if (previous?.appSessionId && port.prWatch?.autoFixes(previous.appSessionId))
        throw new Error(
          `Auto-fix is on for ${previous.id}'s pull request and fixes it in ${previous.id}'s chat. Leave the fixes to it, or ask the user to turn Auto-fix off before restarting ${previous.id}.`,
        );
    }
    checkStart();
    let reviewBase: string | undefined;
    let reviewNote: string | undefined;
    if (input.review_of) {
      if (label.toLowerCase() !== 'reviewer')
        throw new Error('review_of starts a reviewer. Omit role or set it to reviewer.');
      const source = task.workers.find((w) => w.id === input.review_of);
      if (!source?.branch || source.pendingStart)
        throw new Error(
          `${input.review_of} has no available branch on ${id}. Choose another worker.`,
        );
      reviewBase = `refs/heads/${source.branch}`;
      // The reviewer's branch starts at the builder's head, so its own diff is empty.
      const diff = source.baseCommit ? `; git diff ${source.baseCommit} shows them` : '';
      reviewNote = `Review ${source.id}'s committed changes read-only${diff}. Report your findings. Do not commit or push.`;
    }
    const words = briefWords(input, record, port);
    const shape: WorkShape | undefined = previous
      ? undefined
      : { ...shapeOf(input, task), ...(drawing && { design: true as const }) };
    const asked = shape
      ? withPlanned(input, shape, { spec, label, earlier: record.dispatch?.earlier?.[id] })
      : input;
    // The Project's own model, only where nothing more specific names one.
    const set = shape && projectModel(record, shape, asked);
    const placed =
      shape &&
      (await place(set ? { ...asked, ...set.named } : asked, shape, {
        task,
        plan,
        spec,
        label,
      }).catch(set?.explain));
    if (placed && !placed.chosen) {
      // A spent allowance waits and asks; anything else is said of the setting that caused it.
      return stopStart(id, placed).catch(placed.spent ? undefined : set?.explain);
    }
    const pullRequestNote =
      record.integrationBranch &&
      (!placed || shipsChange(placed.shape.kind)) &&
      `Open pull requests against ${record.integrationBranch}, the Project's integration branch.`;
    const foldersNote =
      record.extraFolders &&
      `The user also lets you change files in: ${record.extraFolders.join(', ')}.`;
    const provider = placed?.chosen.harness ?? previous?.harness;
    if (!provider) throw new Error(`${id} has no worker to restart.`);
    const login = placed ? placed.chosen.profile : profile;
    const info = await port.harness(provider, login);
    current();
    const model = placed
      ? placed.chosen.model.id
      : workerModel(provider, info, input.model ?? previous?.modelId);
    checkReview(current().tasks, plan, spec, { label, harness: provider, modelId: model });
    // A Codex lead started by 1.7.18 or earlier keeps that version's tool fields,
    // where Claude's Ultracode was the level `ultra`. Remove this when upgrades
    // from those versions are no longer supported.
    const { effort: askedEffort, ultracode } =
      provider === 'claude' && asked.effort === 'ultra'
        ? { effort: 'xhigh' as const, ultracode: true }
        : asked;
    let effort: ReasoningEffort | undefined;
    try {
      effort = workerEffort(
        info,
        model,
        askedEffort ??
          set?.effort(model) ??
          (placed && levelEffort(placed.level, placed.chosen.model)),
        ultracode,
      );
    } catch (error) {
      set?.explain(error);
      throw error;
    }
    const reservation = previous ?? projects.reserveWorkerId(projectId);
    const workerId = reservation.id;
    try {
      const path = `${workerFolder(id, workerId)}/BRIEF.md`;
      const baseVersion = await projects.briefVersion(projectId, id, workerId);
      // A dependency's accepted work may have moved since it was accepted.
      await projects.refreshAcceptance(projectId);
      await port.designs?.revalidate(projectId);
      const latestForQueue = current();
      const queue = isBlocked(latestForQueue.tasks, spec, latestForQueue.conditions);
      const unmark = drawing ? await port.designs?.mark(projectId, id, workerId) : undefined;
      const basisEntries = placed?.shape.basis
        ? collectTaskBasis(projectId, latestForQueue, placed.shape.basis, port.library)
        : undefined;
      if (input.escalate_from) await closeAttempt(task, input.escalate_from);
      const started = await launchWorker(projects, projectId, port.startWorker, {
        settings: {
          taskId: id,
          workerId,
          label,
          harness: provider,
          model,
          profile: login,
          queue,
          restart: !!previous,
          effort,
          ultracode,
          rework: input.rework,
          actionText,
          benchmark: {
            taskTitle: spec.title,
            ...(placed?.shape.kind ? { workKind: placed.shape.kind } : {}),
            ...(placed?.shape.basis ? { basis: placed.shape.basis } : {}),
            ...(placed?.route.redo?.count ? { redoCount: placed.route.redo.count } : {}),
            mayTouch: input.may_touch,
            assumptions: spec.assumptions,
            ...(spec.dependsOn?.length ? { dependsOn: spec.dependsOn } : {}),
            ...(input.difficulty ? { explicitDifficulty: input.difficulty } : {}),
          },
        },
        reviewBase,
        title: input.title?.trim(),
        previous,
        route: placed && {
          ...placed.route,
          ...(input.skipped_plan_because && { skippedPlan: input.skipped_plan_because.trim() }),
          at: Date.now(),
        },
        basis: basisEntries?.length ? basisEntries : undefined,
        planVersion: plan.version,
        baseVersion,
        checkCurrent: checkStart,
        brief: {
          taskId: id,
          title: spec.title,
          fields: {
            goal: record.goal,
            'your words': words,
            task: input.task_text,
            'done when': spec.doneWhen,
            context:
              [
                drawing
                  ? drawingBrief(record.cwd)
                  : placed && stepLine(placed.shape.kind, placed.shape.basis !== undefined),
                reviewNote,
                attemptNote(task, input.escalate_from),
                pullRequestNote,
                foldersNote,
                input.context?.trim(),
                placed?.shape.basis && (await basisNote(placed.shape.basis)),
              ]
                .filter(Boolean)
                .join('\n') || 'none',
            'already decided': input.already_decided?.trim() ? input.already_decided : 'none',
            ...(input.temporary_rule && {
              'until accepted': `${input.temporary_rule.until_task}\n${input.temporary_rule.text}`,
            }),
            'may touch': input.may_touch.map((glob) => `- ${glob}`).join('\n') || 'none',
            'needs a yes': 'merge to main, deploy, delete, spend, send outside, change goal',
            'when done': WORKER_REPORT_GUIDE,
          },
        },
      }).catch(async (error: unknown) => {
        await unmark?.();
        throw error;
      });
      if (!started) {
        await unmark?.();
        throw new Error(`${id} was not admitted. Try starting it again.`);
      }
      const { result, queuePosition, overBudget } = started;
      return {
        task: id,
        worker: workerId,
        state: queuePosition === undefined ? 'working' : 'queued',
        harness: provider,
        model,
        effort,
        ...(placed && { why: `${placed.route.levelWhy} ${placed.route.modelWhy}` }),
        ...(ultracode ? { ultracode: true } : {}),
        worktree: result.worktree,
        branch: result.branch,
        ports: result.ports,
        brief_path: path,
        ...(overBudget && {
          memory_warning:
            'Project memory is over budget. Review cleanup options in Project Settings → Memory.',
        }),
        ...(queuePosition === undefined
          ? { app_session_id: result.appSessionId }
          : { queue_position: queuePosition }),
      };
    } finally {
      if ('release' in reservation) reservation.release();
    }
  }

  /** What the lead said this work is, checked against what the user and the Project say. */
  function shapeOf(input: z.infer<typeof startInput>, task: ProjectTask): WorkShape {
    const record = current();
    const waiting = stopFor(record, task.id)?.shape;
    const basis = record.tasks.find((entry) => entry.id === input.basis);
    const rests =
      basis?.state === 'done' ||
      basis?.workers.some((w) => w.state === 'done') === true ||
      basis?.design?.approval !== undefined;
    const attempt = task.workers.find((w) => w.id === input.escalate_from);
    const route = attempt && record.dispatch?.routes[attempt.id];
    const kind = input.review_of ? 'review' : (input.kind ?? route?.kind);
    if (!kind)
      throw new Error(
        'Nothing was started. Name its kind: plan, retrieval, research or reproduce for work that finds something out and ships nothing; implement, fix or chore for work that ships a change; operation for a named effect.',
      );
    const shape: WorkShape = {
      kind,
      ...(basis && rests && { basis: basis.id }),
      ...(input.level && { level: input.level }),
      ...(input.level === 'premium' && (port.userTurn() || waiting?.asked) && { asked: true }),
    };
    if (!input.escalate_from) return shape;
    if (waiting?.redo?.of === input.escalate_from) return waiting;
    if (!attempt?.started)
      throw new Error(
        `${input.escalate_from} never ran on ${task.id}, so there is nothing to redo.`,
      );
    if (!port.userTurn() && !attempt.reworks)
      throw new Error(
        'Ask the same worker to redo the work once before requesting a stronger model.',
      );
    const count = (route?.redo?.count ?? 0) + 1;
    if (count > 2)
      throw new Error(
        `${task.id} was already redone twice with stronger models. Try another approach.`,
      );
    const level = nextLevelUp(route?.servedLevel ?? route?.level ?? 'high');
    if (!level) throw new Error(`${attempt.id} already ran at the strongest level.`);
    return {
      kind: route?.kind ?? kind,
      ...(route?.basis && { basis: route.basis }),
      redo: { of: attempt.id, count, level },
    };
  }

  async function place(
    { model, harness, profile, project }: Named,
    shape: WorkShape,
    {
      task,
      plan,
      spec,
      label,
    }: Pick<Awaited<ReturnType<typeof taskFor>>, 'task' | 'plan' | 'spec'> & { label: string },
  ) {
    // Only Droid has profiles, so naming one alone names Droid.
    const only = harness ?? (profile && 'droid');
    const named =
      model || only ? { model, harness: only, profile, ...(project && { project }) } : undefined;
    let reachable: Offering[] = [];
    if (only) {
      // Says why this harness or model cannot be used here; a spent allowance waits below instead.
      const info = await port.harness(only, launchProfile(only, profile));
      const bare = model?.startsWith(`${only}/`) ? model.slice(only.length + 1) : model;
      workerModel(only, { ...info, overLimit: false }, bare);
      if (info.available)
        reachable = info.models.map((entry) => ({
          harness: only,
          ...(profile && profile !== 'main' && { profile }),
          model: entry,
          isDefault: entry.id === info.defaultModel,
          allowance: {
            band: 'unknown',
            spent: info.overLimit,
            priority: 0,
            ...(info.resetAt !== undefined && { resetsAt: info.resetAt }),
          },
        }));
    }
    const listed = await port.offerings();
    const settings = await projects.dispatch.read(listed);
    // A login nobody can read yet takes no work by itself, but it does when the user names it.
    const offerings = listed.some((entry) => matchesName(entry, { harness: only, profile }))
      ? listed
      : [...listed, ...reachable];
    if (model && !offerings.some((offering) => matchesName(offering, { model, harness: only })))
      throw new Error(
        `No signed-in harness offers ${model}. check_limits lists each one’s models.`,
      );
    const record = current();
    const workers = new Map(
      record.tasks.flatMap(({ workers }) => workers.map((worker) => [worker.id, worker] as const)),
    );
    const placed = placeWork(record, {
      taskId: task.id,
      shape,
      named,
      settings,
      offerings: named
        ? offerings
        : reserveLeadAllowance(record.lead, levelFor(shape).level, offerings),
      lastUsed: projects.modelsLastUsed(),
      performance: (offering, level) => {
        const entries = (port.benchmarkEntries?.() ?? []).filter((entry) => {
          const route = entry.workerId ? record.dispatch?.routes[entry.workerId] : undefined;
          const worker = entry.workerId ? workers.get(entry.workerId) : undefined;
          if (worker && (worker.harness !== entry.agent || worker.modelId !== entry.model))
            return false;
          return comparableBenchmark(
            entry,
            route && { ...route, assignmentId: worker?.assignmentId },
            shape.kind,
            level,
            offering.harness,
            offering.model.id,
          );
        });
        return {
          total: entries.length,
          success: entries.filter(
            (entry) =>
              entry.outcome === 'success' && (entry.qualityReworkCount ?? entry.reworkCount) === 0,
          ).length,
        };
      },
      refuse: ({ harness, model }) =>
        reviewConflict(record.tasks, plan, spec, { label, harness, modelId: model.id }),
    });
    return { ...placed, shape, named };
  }

  /** What a finished step established, for the worker that builds on it. */
  async function basisNote(id: string) {
    const task = current().tasks.find((entry) => entry.id === id);
    const worker = task?.workers.findLast((w) => w.state === 'done' || w.lastReport);
    const handoff = worker && (await projects.readHandoff(projectId, id, worker.id));
    const record = current();
    const docs = (port.library?.searchArtifacts({ projectId, includeArchived: false }) ?? [])
      .filter(({ appSessionId }) => appSessionId && appSessionId === worker?.appSessionId)
      .flatMap(({ id: doc, title }) => {
        const file = port.library?.resolveObjectFile(doc);
        return file ? [`- ${title}: ${file.path}`] : [];
      });
    return [
      `This work is grounded in ${id} "${task?.title ?? id}", whose answer is the spec for it. What that task established:`,
      task?.resolvedSummary,
      handoff && cut(handoff.content, 6_000),
      docs.length > 0 && `Read the files it saved whole before you start:\n${docs.join('\n')}`,
      worker?.branch &&
        shipsChange(record.dispatch?.routes[worker.id]?.kind) &&
        `Its work is on branch ${worker.branch} in this repository (worktrees share refs: git log ${worker.branch}); start from it when the task builds on it.`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  /** A start with no model to run on: a spent allowance waits, and anything else is said at once. */
  async function stopStart(
    id: string,
    stopped: Extract<RouteResult, { chosen?: undefined }> & { shape: WorkShape; named?: Named },
  ) {
    const words = WORK_LEVEL_LABELS[stopped.level].toLowerCase();
    if (stopped.cause === 'none-placed')
      throw new Error(
        `The user has no model in the level for ${words} work, and no reset changes that. Ask them to add one to their work levels, or start it at another level if they agree.`,
      );
    if (!stopped.spent)
      throw new Error(
        `No model for ${words} work can take ${id} now: ${levelFor(stopped.shape).levelWhy} check_limits shows which harnesses are signed in. For a review, the builder’s own harness does not count.`,
      );
    await projects.changeStops(
      projectId,
      (record) => ({
        record: addStop(record, {
          taskId: id,
          shape: stopped.shape,
          named: stopped.named,
          result: stopped,
          now: Date.now(),
        }),
      }),
      current,
    );
    const { harness: by, resetsAt } = stopped.spent;
    const stop = stopFor(current(), id);
    const asked = current().waiting.some((item) => item.id === stop?.id);
    let next = 'DROIDEX tells you when it is back. Do not start it again before that.';
    if (asked)
      next =
        'The user was asked whether to wait or use another model. DROIDEX tells you what they chose.';
    return {
      task: id,
      state: 'waiting for allowance',
      reason: `The ${names[by]} allowance for ${words} work is spent${resetsAt === undefined ? '' : ` until ${localTime(resetsAt)}`}.`,
      next,
    };
  }

  /** The replaced attempt stops, with its worktree, branch and handoff kept. */
  async function closeAttempt(task: ProjectTask, id: string) {
    const attempt = current()
      .tasks.find((entry) => entry.id === task.id)
      ?.workers.find((w) => w.id === id);
    if (!attempt || attempt.state === 'stopped') return;
    if (attempt.failure || attempt.pendingStart)
      throw new Error(`${attempt.id} is still changing. Wait for its current start or recovery.`);
    if (canMessage(attempt) && attempt.appSessionId)
      await port.interruptWorker(attempt.appSessionId, 'end', 'Replaced by a stronger model.');
    else port.onWorkerCancelled?.(task.id, attempt);
    await projects.releaseWorker(projectId, attempt.id, 'stopped', attempt, {
      checkCurrent: () => {
        current();
      },
    });
  }

  async function modelLevels(provider: ProviderKind, profile: DroidProfile | 'main' | null) {
    const info = await port.harness(provider, launchProfile(provider, profile ?? undefined));
    if (!info.available) return [];
    return info.models.map((model) => ({
      id: model.id,
      levels: model.supportedReasoningEfforts,
      default: model.defaultReasoningEffort,
      ...(model.supportsUltracode ? { ultracode: true } : {}),
    }));
  }

  async function answer(input: z.infer<typeof answerInput>, record: RecordSnapshot, turn?: symbol) {
    const { task: id, request_id: requestId } = input;
    const { task } = await taskFor(record, id);
    const target = select(
      task,
      input.worker,
      (w, live) =>
        (canMessage(w) || w.state === 'done') &&
        pendingRequests(w, live).some((p) => p.requestId === requestId),
    );
    const session = target?.worker.appSessionId;
    const request =
      target && pendingRequests(target.worker, target.live).find((p) => p.requestId === requestId);
    if (!target || !session || !request) {
      const prior = task.workers
        .filter((w) => !input.worker || w.id === input.worker)
        .map((w) => (w.appSessionId ? port.answeredRequest(w.appSessionId, requestId) : undefined))
        .find(Boolean);
      if (prior) {
        const ago = minutesAgo(prior.at);
        throw new Error(`That request was already answered by the ${prior.by} ${ago}.`);
      }
      throw new Error(`${id} has no request ${requestId}.`);
    }
    const reply = workerAnswer(input, request, () => currentTurn(turn));
    const result = { task: id, request_id: requestId, kind: request.kind, answered_by: 'lead' };
    if (record.waiting.some((item) => item.id === requestId))
      throw new Error(`${id} has no request ${requestId}.`);
    if (
      !('decision' in reply) &&
      canMessage(target.worker) &&
      target.worker.pendingQuestion?.requestId === requestId
    ) {
      const answer = 'option' in reply ? reply.option : reply.text;
      if ('text' in reply && !answer.trim())
        throw new Error('This is a question; give option or text.');
      await projects.answerWorkerQuestion(projectId, target.worker, () => {
        current();
        return port.messageWorker(session, `From the lead:\n\n${answer}`);
      });
      return result;
    }
    await port.answerWorker(session, requestId, reply);
    return result;
  }

  async function pullRequest(
    record: RecordSnapshot,
    id: string,
    worker: ProjectWorker | undefined,
    details = false,
  ) {
    projects.assertActionAllowed(projectId, {
      kind: 'external_pr',
      taskId: id,
      ...(worker ? { workerId: worker.id } : {}),
      touchesNetwork: true,
      touchesOutbound: true,
      text: worker?.branch ?? id,
    });
    if (!worker?.branch) throw new Error(`${id} has no branch yet. Start it with start_agent.`);
    const pr = await pullRequests.view(worker.branch, record.cwd, details);
    current();
    projects.assertActionAllowed(projectId, {
      kind: 'external_pr',
      taskId: id,
      workerId: worker.id,
      touchesNetwork: true,
      touchesOutbound: true,
      text: worker.branch,
    });
    if (pr.status === 'ok') {
      if (!('number' in pr)) throw new Error('gh did not return the pull request details.');
      return pr;
    }
    if (pr.status === 'no-gh')
      throw new Error(
        'GitHub CLI (gh) was not found on this computer. Ask the user to install it and sign in.',
      );
    if (pr.status === 'signed-out')
      throw new Error('gh is not signed in. Ask the user to run gh auth login.');
    throw new Error(`${id}'s branch ${worker.branch} has no pull request yet.`);
  }

  async function timedWake(input: z.infer<typeof wakeInput>): Promise<WakeRequest> {
    const { kind, harness, at, in_minutes: minutes, note } = input;
    if (kind === 'limit-reset') {
      if (!harness || input.task || input.worker || at !== undefined || minutes !== undefined)
        throw new Error(
          'harness: give a harness, note and optional Droid profile for a limit-reset wake.',
        );
      const profile = launchProfile(harness, input.profile);
      const name = profile ? `Droid ${droidProfileLabel(profile)}` : names[harness];
      const { resetAt } = await port.limit(harness, profile);
      current();
      if (resetAt === undefined)
        throw new Error(`${name} reports no reset time. Set a time wake instead.`);
      return timeWake(resetAt + 60_000, `${name} limit reset: ${note}`, 'limit-reset');
    }
    if (input.worker || harness)
      throw new Error('worker: leave worker and harness out of a time wake.');
    if ((at === undefined) === (minutes === undefined))
      throw new Error('at: give either at or in_minutes for a time wake.');
    const now = Date.now();
    return timeWake(
      minutes === undefined ? wakeTime(at ?? '') : now + minutes * 60_000,
      input.task && !note.includes(input.task) ? `${input.task}: ${note}` : note,
      'time',
      now,
    );
  }

  async function setWake(input: z.infer<typeof wakeInput>, record: RecordSnapshot) {
    const { kind, at, in_minutes: minutes, harness, task: id, worker: workerId, note } = input;
    if (input.profile && kind !== 'limit-reset')
      throw new Error('profile: only a Droid limit-reset wake takes a profile.');
    let request: WakeRequest;
    if (kind === 'pull-request') {
      if (!id || at !== undefined || minutes !== undefined || harness)
        throw new Error('task: give a task, note and optional worker for a pull-request wake.');
      const { task } = await taskFor(record, id);
      const branches = new Set<string>();
      const worker = select(task, workerId, (w) => {
        if (!w.branch || branches.has(w.branch)) return false;
        branches.add(w.branch);
        return true;
      })?.worker;
      const { url } = await pullRequest(record, id, worker);
      request = { kind, url, note };
    } else request = await timedWake(input);
    const wake = await projects.setWake(projectId, request, current, kind === 'limit-reset');
    return {
      wake_id: wake.id,
      kind,
      at: wake.kind === 'time' ? new Date(wake.at).toISOString() : null,
      url: wake.kind === 'pull-request' ? wake.url : null,
    };
  }

  const rawPrWatch = port.prWatch;
  const guardedPrWatch: PrWatchPort | undefined = rawPrWatch
    ? {
        set(input, caller, assertCurrent) {
          if (input.mode !== 'off') {
            projects.assertActionAllowed(projectId, {
              kind: 'external_pr',
              touchesNetwork: true,
              touchesOutbound: true,
              text: `${input.mode} ${input.prUrl ?? (input.prNumber !== undefined ? `PR #${String(input.prNumber)}` : 'pr_watch_set')}`,
            });
          }
          return rawPrWatch.set(input, caller, assertCurrent);
        },
        check() {
          projects.assertActionAllowed(projectId, {
            kind: 'external_pr',
            touchesNetwork: true,
            touchesOutbound: true,
            text: 'pr_watch_status check_now',
          });
          return rawPrWatch.check();
        },
        status: (appSessionId) => rawPrWatch.status(appSessionId),
        autoFixes: (...args) => rawPrWatch.autoFixes(...args),
      }
    : undefined;

  return [
    ...prWatchTools(
      () => {
        const id = current().lead.appSessionId;
        if (!id) throw new Error('This lead session is no longer active.');
        return id;
      },
      undefined,
      guardedPrWatch,
    ),
    define(
      'library_search',
      'Search this Project’s Library artifacts and non-personal memory, and those of the Projects the user opened to it. Kind filters artifacts only.',
      z.object({
        query: z.string().trim().min(1).max(200),
        scope: z.enum(['artifacts', 'memory', 'both']).default('both'),
        kind: artifactKind.optional(),
        limit: z.number().int().min(1).max(8).default(5),
      }),
      ({ query, scope, kind, limit }, record) => {
        const { library } = port;
        if (!library) throw new Error('The Library is unavailable.');
        const reach = projects.libraryReach({ by: 'project', projectId });
        const search = { query, limit };
        const artifacts =
          scope === 'memory'
            ? []
            : library
                .searchArtifacts({
                  ...search,
                  reach,
                  ...(kind ? { kind } : {}),
                  includeArchived: false,
                })
                .map(({ id, title, kind, createdAt, provider, threadTitle, previewText }) => ({
                  id,
                  title,
                  kind,
                  created_at: createdAt,
                  source: [provider && names[provider], threadTitle].filter(Boolean).join(' · '),
                  snippet: previewText.slice(0, 300),
                }));
        const memory =
          scope === 'artifacts'
            ? []
            : library.memory
                .search(
                  {
                    ...search,
                    projectIds: reach.projectIds,
                    personal: false,
                    shareGlobal: reach.personalMemory && library.memory.sharesGlobal({ projectId }),
                    ...(reach.workspaceMemory && { workspaceKey: record.cwd }),
                    appSessionId: record.lead.appSessionId,
                    sessionTitle: record.name,
                    provider: record.lead.provider,
                  },
                  { recordReads: false },
                )
                .map(({ id, scope, kind, text }) => ({ id, scope, kind, text }));
        return Promise.resolve({ artifacts, memory });
      },
    ),
    define(
      'start_agent',
      `Start a worker in a fresh checkout, review another worker’s branch, or restart a paused or done worker. Start independent work in parallel. A task with unresolved dependencies queues until resolve_task completes them. ${PROJECT_PROSE_GUIDE}`,
      startInput,
      start,
    ),
    define(
      'resolve_task',
      'Finish a task after verifying its done-when check and ending all active workers. With cancelled, close a task that will not be done.',
      z.object({
        task,
        summary: line(600).describe(`Keep it under 400 characters. ${PROJECT_PROSE_GUIDE}`),
        cancelled: z
          .boolean()
          .optional()
          .describe(
            'The task is dropped, not done. It needs no worker, done-when or dependency; tasks that depend on it do not start.',
          ),
      }),
      async ({ task: id, summary, cancelled }, record) => {
        projects.assertActionAllowed(projectId, {
          kind: 'resolve_task',
          taskId: id,
          text: summary,
        });
        const { plan } = await taskFor(record, id);
        await port.designs?.revalidate(projectId);
        return projects.resolveTask(projectId, id, summary.trim(), plan.version, current, {
          cancelled,
        });
      },
    ),
    define(
      'record_condition_evidence',
      'Record acceptance evidence. It is checked before it counts: source_commit must hold the task\u2019s latest committed work, a Library version must belong to this Project with the given sha256, and reviewer_candidate.actorId must be the worker id of a reviewer that reported done.',
      z.object({
        condition_id: bounded(200),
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
        for_task_id: task.optional(),
        for_task_revision: z.number().int().min(1),
        for_condition_revision: z.number().int().min(1),
        source_commit: bounded(128).optional(),
        candidate_tree: bounded(128).optional(),
        library_object_id: bounded(200).optional(),
        library_object_version: z.number().int().min(1).optional(),
        content_sha256: z
          .string()
          .regex(/^[a-f0-9]{64}$/i)
          .optional(),
        note: z.string().max(1_000).optional(),
        reviewer_candidate: projectReviewCandidateInputSchema.optional(),
        merge_proof: mergeClaim.optional(),
      }),
      async (input, record) => {
        const guard = () => {
          current();
          projects.assertActionAllowed(projectId, {
            kind: 'record_condition_evidence',
            ...(input.for_task_id ? { taskId: input.for_task_id } : {}),
            ...(input.note ? { text: input.note } : {}),
          });
        };
        guard();
        const result = await projects.recordConditionEvidence(
          projectId,
          input.condition_id,
          {
            kind: input.kind,
            ...(input.for_task_id ? { forTaskId: input.for_task_id } : {}),
            forTaskRevision: input.for_task_revision,
            forConditionRevision: input.for_condition_revision,
            ...(input.source_commit ? { sourceCommit: input.source_commit } : {}),
            ...(input.candidate_tree ? { candidateTree: input.candidate_tree } : {}),
            ...(input.library_object_id ? { libraryObjectId: input.library_object_id } : {}),
            ...(input.library_object_version !== undefined
              ? { libraryObjectVersion: input.library_object_version }
              : {}),
            ...(input.content_sha256 ? { contentSha256: input.content_sha256 } : {}),
            ...(input.note !== undefined ? { note: input.note } : {}),
            ...(input.reviewer_candidate ? { reviewerCandidate: input.reviewer_candidate } : {}),
            ...(input.merge_proof
              ? { mergeProofInput: claimedMerge(record.cwd, input.merge_proof) }
              : {}),
            // The service checks every anchor before it counts.
            verified: true,
          },
          guard,
        );
        return {
          condition_id: input.condition_id,
          evidence_id: result.evidence.id,
          status: 'satisfied',
          ...(result.mergeVerification ? { merge_verification: result.mergeVerification } : {}),
          ...(result.reviewVerification ? { review_verification: result.reviewVerification } : {}),
        };
      },
    ),
    define(
      'verify_merge_proof',
      'Verify a real Git merge proof against the repository and record it on a merge-proof condition.',
      z.object({
        condition_id: bounded(200),
        merge_proof: mergeClaim,
        for_task_id: task.optional(),
        for_task_revision: z.number().int().min(1),
        for_condition_revision: z.number().int().min(1),
        note: z.string().max(1_000).optional(),
      }),
      async (input, record) => {
        const guard = () => {
          current();
          projects.assertActionAllowed(projectId, {
            kind: 'verify_merge_proof',
            ...(input.for_task_id ? { taskId: input.for_task_id } : {}),
            ...(input.note ? { text: input.note } : {}),
          });
        };
        guard();
        const verification = await projects.verifyMergeProofForCondition(
          projectId,
          input.condition_id,
          { ...claimedMerge(record.cwd, input.merge_proof), verificationMode: 'real-git' },
          {
            ...(input.for_task_id ? { forTaskId: input.for_task_id } : {}),
            forTaskRevision: input.for_task_revision,
            forConditionRevision: input.for_condition_revision,
            ...(input.note !== undefined ? { note: input.note } : {}),
          },
          guard,
        );
        if (!verification.allowed) {
          throw new Error(
            `${verification.errorCode ?? 'MERGE_PROOF_REJECTED'}: ${verification.visibleSummary}`,
          );
        }
        return {
          condition_id: input.condition_id,
          allowed: true,
          verdict: verification.verdict,
          merge_proof_status: verification.mergeProofStatus,
          check_coverage_status: verification.checkCoverageStatus,
          package_status: verification.packageStatus,
          release_status: verification.releaseStatus,
          visible_summary: verification.visibleSummary,
        };
      },
    ),
    define(
      'record_task_commit',
      'Record a new source commit and contributor on a task, invalidating prior commit-bound verification if changed.',
      z.object({
        task,
        commit: bounded(128),
        contributor: projectTaskCommitContributorSchema.optional(),
      }),
      async (input, record) => {
        const guard = () => {
          current();
          projects.assertActionAllowed(projectId, {
            kind: 'record_task_commit',
            taskId: input.task,
            text: input.commit,
          });
        };
        guard();
        await taskFor(record, input.task);
        const updated = await projects.recordTaskCommit(
          projectId,
          input.task,
          input.commit,
          input.contributor
            ? {
                ...input.contributor,
                modelFamily: input.contributor.modelFamily ?? 'unknown',
              }
            : undefined,
          guard,
        );
        return {
          task: updated.id,
          commit: updated.currentSourceCommit ?? input.commit,
          verification_status: updated.verificationStatus ?? 'unverified',
          new_commits_after_verification: updated.newCommitsAfterVerification === true,
        };
      },
    ),
    define(
      'check_limits',
      'Check sign-in, usage windows and reset times for one or all harnesses, including each enabled Droid login. With a harness, also list its models and their reasoning levels.',
      z.object({ harness: harness.optional() }),
      async ({ harness }) => {
        const result = await port.limits(harness);
        current();
        if (!harness) return result;
        const harnesses = await Promise.all(
          result.harnesses.map(async (row) => ({
            ...row,
            models: await modelLevels(harness, row.profile),
          })),
        );
        current();
        return { harnesses };
      },
    ),
    define(
      'message_agent',
      'Send direction as lead, or forward one whole user message unchanged.',
      z.object({
        task,
        worker,
        sender: z.enum(['lead', 'user']),
        text: text(4_000).describe(`For your own words: ${PROJECT_PROSE_GUIDE}`),
      }),
      async ({ task: id, worker: workerId, sender, text }, record) => {
        const { task } = await taskFor(record, id);
        const target = select(task, workerId, canMessage);
        if (
          !target &&
          task.workers.some((w) => (!workerId || workerId === w.id) && w.state === 'queued')
        )
          throw new Error(
            `${id} is queued. Wait for it to start or cancel it with interrupt_agent.`,
          );
        if (!target?.worker.appSessionId)
          throw new Error(`${id} has no running worker. Start it with start_agent.`);
        let message: string;
        if (sender === 'user') {
          const user = port.userMessages().find((entry) => entry.text.trim() === text.trim());
          if (!user)
            throw new Error(
              `With sender "user", text must be one of the user's messages in this chat, copied whole. To pass on part of it, use sender "lead" and quote it.`,
            );
          message = `Forwarded from project chat (user message ${user.id}):\n\n${user.text}`;
        } else {
          if (
            /^(?:Forwarded from project chat \(user message [^)\r\n]+\):|From the lead:)/i.test(
              text.trimStart(),
            )
          )
            throw new Error(
              'Start with your own words; DROIDEX adds the forwarded caption itself.',
            );
          message = `From the lead:\n\n${text}`;
        }
        projects.assertActionAllowed(projectId, {
          kind: 'message_worker',
          taskId: id,
          workerId: target.worker.id,
          text: message,
        });
        const delivered = await port.messageWorker(target.worker.appSessionId, message);
        return { task: id, sender, delivered };
      },
    ),
    define(
      'answer_agent',
      'Answer a worker question (one line per numbered question in text). For a permission, inspect the full untrusted action and directory from its wake, or look up the request with list_agents. Check the task and user instructions, then give decision allow or deny for that request alone. Deny if unsure. Gated steps wait for the user.',
      answerInput,
      answer,
    ),
    define(
      'interrupt_agent',
      'Stop the current turn, end a running worker, or cancel a queued worker with mode end.',
      z.object({ task, worker, mode: z.enum(['turn', 'end']), reason: text(300) }),
      async ({ task: id, worker: workerId, mode, reason }, record) => {
        const { task } = await taskFor(record, id);
        current(record);
        const target = select(task, workerId, (w, live) =>
          mode === 'end'
            ? w.state === 'queued' || Boolean(w.failure) || canMessage(w)
            : isRunning(w, live),
        );
        if (mode === 'end' && target?.worker.state === 'queued') {
          if (target.worker.appSessionId) {
            projects.assertWorkerMayEnd(target.worker);
            await port.interruptWorker(target.worker.appSessionId, mode, reason);
          } else port.onWorkerCancelled?.(id, target.worker);
          await projects.releaseWorker(projectId, target.worker.id, 'stopped', target.worker, {
            checkCurrent: () => {
              current();
            },
          });
          return { task: id, worker: target.worker.id, mode, state: 'stopped' };
        }
        if (!target?.worker.appSessionId) throw new Error(`${id} has no running worker.`);
        if (mode === 'end' && target.worker.state === 'paused' && target.worker.failure) {
          await projects.releaseWorker(projectId, target.worker.id, 'paused', target.worker, {
            checkCurrent: () => {
              current();
            },
            pauseReason: reason,
          });
          return { task: id, worker: target.worker.id, mode, state: 'paused' };
        }
        const worker = target.live;
        const stopped = !worker || worker.activity === 'stopped';
        if (mode === 'end') projects.assertWorkerMayEnd(target.worker);
        if (mode === 'turn' && worker?.activity === 'idle')
          throw new Error(
            `${id} is idle; there is no turn to stop. Send it a message, or use mode "end".`,
          );
        if (mode === 'end' || !stopped) {
          await port.interruptWorker(target.worker.appSessionId, mode, reason);
          current();
        }
        if (mode === 'end')
          await projects.releaseWorker(projectId, target.worker.id, 'paused', target.worker, {
            checkCurrent: () => {
              current();
            },
            pauseReason: reason,
          });
        return {
          task: id,
          mode,
          state: mode === 'end' ? 'paused' : target.worker.state,
          ...(stopped && { message: `${id}'s worker was already stopped.` }),
        };
      },
    ),
    define(
      'rescue',
      "Start a read-only rescue agent that rewrites a stopped worker's stale HANDOFF.md from its transcript.",
      z.object({ task }),
      async ({ task: id }, record) => {
        const { task } = await taskFor(record, id);
        if (task.workers.some(canMessage))
          throw new Error(
            `${id}'s worker is still running. End it with interrupt_agent mode "end" first.`,
          );
        const worker = lastWorker(task);
        if (worker) {
          const updatedAt = await projects.handoffTime(projectId, id, worker.id);
          if (
            updatedAt !== undefined &&
            (await handoffStaleness(record, worker, updatedAt)) === null
          )
            throw new Error(
              `${id}'s HANDOFF.md is current (updated ${minutesAgo(updatedAt)}, after the last commit). Read it with read_handoff.`,
            );
        }
        if (task.rescue) throw new Error(`A rescue for ${id} is already running.`);
        if (!worker?.appSessionId || !(await port.hasTranscript(worker.appSessionId)))
          throw new Error(`${id} has no transcript, so there is nothing to rescue.`);
        current(record);
        const { harness, model, appSessionId } = await port.rescue(id, worker);
        return { task: id, harness, model, app_session_id: appSessionId };
      },
    ),
    define(
      'move_task',
      'Offer the user a one-tap move of a paused task to another harness, on models DROIDEX picks. Nothing moves until they tap.',
      z.object({ task, note: text(300).describe(PROJECT_PROSE_GUIDE) }),
      async ({ task: id, note }, record, turn) => {
        const owner = currentTurn(turn);
        const { task, plan, spec } = await taskFor(record, id);
        const running = task.workers.find((w) => canMessage(w) || w.state === 'queued');
        if (running)
          throw new Error(
            `${id} is still working on ${names[running.harness]}. A move needs it paused: interrupt_agent with mode "end" first.`,
          );
        const worker = task.workers.findLast((w) => w.state === 'paused');
        if (!worker) throw new Error(`${id} has no paused worker to move.`);
        const updatedAt = await projects.handoffTime(projectId, id, worker.id);
        if (task.rescue || (await handoffStaleness(record, worker, updatedAt)) !== null)
          throw new Error(
            `${id}'s HANDOFF.md is stale. Run rescue first; offer the move once it is fresh.`,
          );
        const offerings = await port.offerings();
        const settings = await projects.dispatch.read(offerings);
        current(record);
        const offer = failureOffer(
          moveChoices(moveTargets(record, { plan, spec, worker, settings, offerings })),
        );
        const waitingId = await projects.offerFailure(
          projectId,
          {
            taskId: id,
            workerId: worker.id,
            text: `${spec.title} (${id}): ${note.trim()}`,
            ...offer,
          },
          () => {
            current();
            currentTurn(turn);
          },
        );
        owner?.announce();
        return { task: id, waiting_id: waitingId, options: offer.options };
      },
    ),
    define(
      'list_agents',
      'List unfinished tasks and pending request indexes, 12 per page. Use after_task for the next page, task for full details including completed tasks, or request_id for the exact action of a permission request.',
      z.object({
        task: task.optional(),
        request_id: bounded(100).optional(),
        after_task: bounded(100).optional(),
      }),
      async ({ task: onlyTask, request_id: onlyRequest, after_task: afterTask }, record) => {
        if (onlyRequest) {
          for (const task of record.tasks) {
            if (onlyTask && task.id !== onlyTask) continue;
            for (const worker of task.workers) {
              const request = pendingRequests(
                worker,
                port.worker(worker.id, worker.appSessionId),
              ).find(({ requestId }) => requestId === onlyRequest);
              if (!request) continue;
              return {
                task: task.id,
                worker: worker.id,
                request_id: onlyRequest,
                kind: request.kind,
                summary: cut(request.summary, 200),
                ...('inspect' in request && { untrusted_action: request.inspect() }),
                gated: request.kind === 'permission' && request.gate !== 'none',
              };
            }
          }
          throw new Error('That request is no longer waiting.');
        }
        const plan = await planFor(record);
        const { running, queued } = projects.workerCounts(projectId, record.tasks);
        const all = plan?.parsed.ok ? plan.parsed.value.tasks : [];
        const listed = onlyTask
          ? all
          : all.filter(({ id }) => record.tasks.find((task) => task.id === id)?.state !== 'done');
        const cursor = afterTask?.startsWith('open:')
          ? listed.findIndex(({ id }) => id === afterTask.slice(5))
          : -1;
        if (afterTask && !onlyTask && cursor < 0)
          throw new Error('Page cursor is no longer valid. Start again without after_task.');
        const start = cursor + 1;
        const page = onlyTask
          ? listed.filter(({ id }) => id === onlyTask)
          : listed.slice(start, start + 12);
        let actionBudget = 8_000;
        const tasks = await Promise.all(
          page.map(async ({ id, title }) => {
            const task = record.tasks.find((t) => t.id === id);
            const workers = await Promise.all(
              (task?.workers ?? [])
                .filter((worker, index, all) => {
                  if (index >= all.length - 2 || canMessage(worker) || worker.state === 'queued')
                    return true;
                  const live = port.worker(worker.id, worker.appSessionId);
                  return live?.activity === 'busy' || !!live?.pending.length;
                })
                .map(async (worker) => {
                  const live = port.worker(worker.id, worker.appSessionId);
                  const pending = pendingRequests(worker, live);
                  if (!onlyTask)
                    return {
                      worker: worker.id,
                      state: worker.state,
                      ...(worker.state === 'queued'
                        ? { queue_position: queued.indexOf(worker.id) + 1 || null }
                        : {}),
                      ...(pending.length
                        ? {
                            pending: pending.map((request) => ({
                              request_id: request.requestId,
                              kind: request.kind,
                              gated: request.kind === 'permission' && request.gate !== 'none',
                            })),
                          }
                        : {}),
                    };
                  const updatedAt = await projects.handoffTime(projectId, id, worker.id);
                  current(record);
                  // A done task's checkouts no longer matter: no git reads, and no staleness to report.
                  const stale =
                    task?.state === 'done'
                      ? undefined
                      : (await handoffStaleness(record, worker, updatedAt)) !== null;
                  current(record);
                  const currentLive = port.worker(worker.id, worker.appSessionId);
                  return {
                    worker: worker.id,
                    title: worker.title ?? title,
                    role: worker.label,
                    harness: worker.harness,
                    model: worker.modelId ?? null,
                    state: worker.state,
                    activity: currentLive?.activity ?? null,
                    app_session_id: worker.appSessionId ?? null,
                    queue_position: queued.indexOf(worker.id) + 1 || null,
                    worktree: worker.worktree ?? null,
                    pending: pendingRequests(worker, currentLive)
                      .slice(0, 5)
                      .map((request) => {
                        const action =
                          'inspect' in request && actionBudget > 0 ? request.inspect() : undefined;
                        if (action) actionBudget -= Buffer.byteLength(JSON.stringify(action));
                        return {
                          request_id: request.requestId,
                          kind: request.kind,
                          summary: cut(request.summary, 200),
                          ...(action !== undefined && { untrusted_action: action }),
                          gated: request.kind === 'permission' && request.gate !== 'none',
                        };
                      }),
                    last_report: worker.lastReport ? cut(worker.lastReport, 200) : null,
                    handoff_updated_at: isoTime(updatedAt),
                    handoff_stale: stale,
                    pull_request: worker.pullRequestUrl ?? null,
                    ports: currentLive?.ports ?? worker.ports ?? null,
                  };
                }),
            );
            return {
              task: id,
              title,
              state: task?.state ?? 'planned',
              depends_on: task?.dependsOn ?? [],
              workers,
            };
          }),
        );
        const { review } = await projects.dispatch.read([]);
        current(record);
        const delivery = projects.leadDeliveryState(projectId);
        const confirmed = projects.isLeadStateConfirmed(projectId, record.lead.appSessionId);
        return {
          plan_version: plan?.version ?? null,
          running,
          limit: null,
          review_step: review ? 'on' : 'off',
          rule_revision: projects.effectiveRuleRevision(projectId),
          unsaved_restriction_hold: projects.unsavedRestrictionHold(projectId) ?? null,
          delivery_state: delivery
            ? {
                confirmed: confirmed.confirmed,
                invalidated_reason: delivery.invalidatedReason ?? null,
                compaction_seq: delivery.compactionSeq,
                lead_generation: delivery.leadGeneration,
                event_seq_high_water: delivery.eventSeqHighWater,
                signal_reliability: delivery.signalReliability ?? null,
              }
            : null,
          active_restrictions: projects.activeRestrictions(projectId).map((rule) => ({
            id: rule.id,
            kind: rule.kind,
            status: rule.status,
            scope: rule.scope,
            rule_revision: rule.ruleRevision,
            verbatim: rule.verbatim,
          })),
          tasks: onlyTask
            ? tasks
            : tasks.map((task) => ({
                ...task,
                workers: task.workers.filter(
                  (worker) =>
                    ['working', 'queued', 'paused'].includes(worker.state) ||
                    ('pending' in worker && worker.pending?.length),
                ),
              })),
          ...(onlyTask || start + page.length >= listed.length
            ? {}
            : { next_after_task: `open:${page[page.length - 1].id}` }),
        };
      },
    ),
    define(
      'read_handoff',
      'Read a task’s HANDOFF.md and check for newer work in its worktree.',
      z.object({ task, worker }),
      async ({ task: id, worker: workerId }, record) => {
        const { task } = await taskFor(record, id);
        const handoffs = await Promise.all(
          workerCandidates(task, workerId).map(async (worker) => {
            const file = await projects.readHandoff(projectId, id, worker.id);
            return file && { worker, file };
          }),
        );
        current(record);
        const selected = oneWorker(
          task,
          handoffs.filter((handoff) => handoff !== undefined),
        );
        if (!selected)
          throw new Error(`${id} has no HANDOFF.md yet. Its worker writes it with report.`);
        const { worker, file } = selected;
        const reason = await handoffStaleness(record, worker, file.updatedAt);
        current(record);
        return {
          task: id,
          path: file.path,
          updated_at: isoTime(file.updatedAt),
          stale: reason !== null,
          stale_reason: reason,
          content: cut(file.content, 16_000),
        };
      },
    ),
    define(
      'update_plan',
      'Add or change tasks in PLAN.md; omitted tasks stay, remove drops one. Returns the version, changed tasks and removed IDs. After the first plan, use base_version from list_agents. If the saved plan cannot be read, changes are checked against the Project record only.',
      planInput,
      async (input, record) => {
        const planSummary = [
          input.reason,
          ...input.tasks
            .filter((entry) => record.tasks.find((task) => task.id === entry.id)?.state !== 'done')
            .map((entry) => `${entry.id} ${entry.title} ${entry.done_when}`),
        ].join('\n');
        projects.assertActionAllowed(projectId, { kind: 'update_plan', text: planSummary });
        const undeclared = input.tasks.find(
          ({ id, depends_on: needs }) => !needs && !record.tasks.some((entry) => entry.id === id),
        );
        if (undeclared)
          throw new Error(
            `Nothing was changed. ${undeclared.id} is new, so declare its depends_on in this call; [] declares none.`,
          );
        keepDesignWaits(record.tasks, input.tasks);
        const result = await projects.updatePlan(
          projectId,
          input.base_version,
          current,
          input.tasks.map(({ done_when: doneWhen, depends_on: dependsOn, ...task }) => ({
            ...task,
            doneWhen,
            dependsOn,
          })),
          input.remove,
        );
        return {
          version: result.version,
          tasks: result.tasks.map(({ id, state }) => ({ id, state })),
          removed: result.removed,
        };
      },
    ),
    define(
      'remember',
      `Propose one lasting entry for the user to approve in Project Memory, or update your private firstMateMemory (strictly <= 2,000 Unicode characters). Never store secrets. ${MEMORY_GUIDE}`,
      z.object({
        section: z.enum([...PROJECT_MEMORY_LAYER_KEYS, 'firstMateMemory']),
        text: bounded(4_000).describe(PROJECT_PROSE_GUIDE),
        category: z.enum(PROJECT_MEMORY_CATEGORIES).optional(),
        replaces: bounded(20_000).optional(),
        base_version: bounded(200).optional(),
      }),
      async ({ section, text, category, replaces, base_version: baseVersion }) => {
        if (section === 'firstMateMemory') {
          projects.assertLeadStateConfirmed(projectId, 'remember');
          if (!baseVersion) throw new Error('Read First Mate memory first and supply its version.');
          const saved = await projects.firstMate.write(projectId, text, {
            baseVersion,
            checkCurrent: current,
          });
          return { saved: true, version: saved.version, chars: saved.chars };
        }
        if (/[\r\n]/.test(text)) throw new Error('Use one line per entry.');
        const memory = makeMemory(text.trim(), 'Lead chat', Date.now(), {
          category,
          authorship: 'lead',
        });
        return projects.memory.propose(projectId, section, memory, replaces, current);
      },
    ),
    define(
      'propose_memory_cleanup',
      `Submit the complete compacted Project memory for the user to review. Use the version from read_team with file "team" and open each decision by title. Supply all three sections, one title and summary per line. Use an empty string for an empty section. ${MEMORY_GUIDE}`,
      projectMemoryCleanupTextSchema.extend({ base_version: bounded(200) }),
      async ({ base_version: baseVersion, ...draft }) =>
        projects.memory.proposeCleanup(projectId, baseVersion, draft, current),
    ),
    define(
      'read_team',
      'Read the Project rules and feature titles, your private FirstMateMemory.md, a feature decision by title, a note, the plan, the lead state, or shared memory history. History is for reference only.',
      z.object({
        file: z.enum([
          'team',
          'first_mate_memory',
          'decision',
          'history',
          'plan',
          'lead',
          'note',
          'notes',
        ]),
        name: z
          .string()
          .max(100)
          .optional()
          .describe('Decision title, note path, or history entry id.'),
      }),
      async ({ file, name }) => {
        if (file === 'first_mate_memory') {
          const read = await projects.firstMate.readForLead(projectId, current);
          current();
          return {
            files: [
              {
                path: 'FirstMateMemory.md',
                version: read?.version ?? EMPTY_FIRST_MATE_VERSION,
                content: read?.content ?? '',
              },
            ],
          };
        }
        const result =
          file === 'plan' || file === 'lead'
            ? {
                path: file === 'plan' ? 'PLAN.md' : 'LEAD.md',
                ...(await projects.readFile(projectId, file === 'plan' ? 'PLAN.md' : 'LEAD.md')),
              }
            : file === 'note'
              ? await openNote(projects, projectId, name)
              : file === 'notes'
                ? await noteList(projects, projectId)
                : await projects.memory.readForAgent(projectId, 'lead', file, name);
        current();
        return { files: [{ ...result, content: cut(result.content, 16_000) }] };
      },
    ),
    define(
      'tidy_memory',
      'Tidy the Project memory when DROIDEX asks. Without changes it lists the lines you may change; with them it applies all or none. An empty list means nothing needs changing.',
      z.object({
        changes: z
          .array(
            z
              .object({
                lines: z.array(z.string().min(1)).min(1).max(50),
                replacement: text(300).describe(MEMORY_GUIDE).optional(),
                category: z.enum(PROJECT_MEMORY_CATEGORIES).optional(),
                move_to_note: z.boolean().optional(),
              })
              .strict(),
          )
          .max(100)
          .optional(),
      }),
      async ({ changes }) => {
        if (!changes) return tidyLines(projects, projectId);
        if (changes.some(({ replacement }) => replacement && /[\r\n]/.test(replacement)))
          throw new Error('Write one line; TEAM.md keeps one rule per line.');
        projects.assertLeadStateConfirmed(projectId, 'remember');
        return tidyMemory(
          projects,
          projectId,
          changes.map(({ lines, replacement, category, move_to_note: toNote }) => ({
            lines,
            replacement: replacement?.trim(),
            category,
            toNote,
          })),
          current,
        );
      },
    ),
    define(
      'pr_status',
      'Check the pull request on this task’s branch, its checks and review decision.',
      z.object({ task, worker }),
      async ({ task: id, worker: workerId }, record) => {
        const { task, plan } = await taskFor(record, id);
        const worker = select(task, workerId, (w) => !!w.branch)?.worker;
        const pr = await pullRequest(record, id, worker, true);
        if (worker && worker.pullRequestUrl !== pr.url)
          await projects.recordPullRequest(projectId, worker, plan.version, pr.url, current);
        return {
          task: id,
          number: pr.number,
          url: pr.url,
          state: pr.state.toLowerCase(),
          draft: pr.isDraft,
          headRefOid: pr.headRefOid,
          author: pr.author,
          checks: pr.counts,
          ...('failures' in pr && {
            failures: pr.failures,
            comments: pr.comments,
            reviews: pr.reviews,
            threads: pr.threads,
          }),
          review: pr.review.toLowerCase().replace('_', ' ') || 'none',
          mergeable: { MERGEABLE: 'yes', CONFLICTING: 'no', UNKNOWN: 'unknown' }[pr.mergeable],
        };
      },
    ),
    define(
      'set_wake',
      'Set a wake for a time, pull request change or harness limit reset. Use only the fields for that kind.',
      wakeInput,
      setWake,
    ),
    define(
      'ask_user',
      `Ask a decision only the user can make, with two to four options. Never ask whether to fix a confirmed bug, request secrets, or approve a worker gate. ${PROJECT_PROSE_GUIDE}`,
      z.object({
        question: text(300),
        options: z.array(text(60)).min(2).max(4),
        only_user_for: z.enum(['choice', 'consent', 'sign-in', 'money', 'device']).optional(),
        task: task.optional(),
      }),
      async ({ question, options, only_user_for, task: id }, record, turn) => {
        if (record.unattended && record.unattended.endedAt === undefined) {
          if (!only_user_for) throw new Error('Say what only the user can give in only_user_for.');
          if (only_user_for === 'choice')
            throw new Error(
              'The user is away. Choose the most reversible option within the goal and record it.',
            );
        }
        const secretReminder =
          /\b(?:passwords?|passphrases?|secrets?|credentials?|api[ _-]?keys?|private keys?|(?:access |auth |bearer )tokens?|recovery codes?)\b/i;
        if ([question, ...options].some((line) => secretReminder.test(line)))
          throw new Error(
            'Do not ask for a secret in Project chat. Ask the user to configure it outside the chat.',
          );
        const owner = currentTurn(turn);
        const { waitingId, item } = await projects.askQuestion(
          projectId,
          question,
          options,
          id,
          () => {
            current();
            currentTurn(turn);
          },
        );
        if (item) owner?.announce();
        return { waiting_id: waitingId };
      },
    ),
    define(
      'close_question',
      'Close a question you asked once the user has answered it in chat, so its card leaves their screen.',
      z.object({ waiting_id: bounded(64) }),
      async ({ waiting_id: id }, record) => {
        if (!record.waiting.some((item) => item.id === id && item.kind === 'question'))
          throw new Error('No question of yours is open with that waiting_id. LEAD.md lists them.');
        await projects.settleWaiting(projectId, id);
        return { closed: id };
      },
    ),
    define(
      'notify_user',
      'Post a result, blocker or summary to Project chat. At most three per wake.',
      z.object({
        kind: z.enum(['result', 'blocker', 'summary']),
        text: text(1_200).describe(PROJECT_PROSE_GUIDE),
        task: task.optional(),
      }),
      async ({ kind, text, task: id }, record, turn) => {
        if (id) await taskFor(record, id);
        if (port.updatesThisWake() >= 3)
          throw new Error("You've posted 3 updates in this wake; put the rest in your summary.");
        const owner = currentTurn(turn);
        const posted = port.postUpdate(kind, text, id);
        owner?.announce();
        return { posted_at: new Date(posted).toISOString() };
      },
    ),
    ...otherProjectTools(projectId, projects, port, define),
  ];
}

export async function launchWorker(
  projects: ProjectService,
  projectId: string,
  start: LeadToolPort['startWorker'],
  {
    settings,
    reviewBase,
    title,
    previous,
    route,
    basis,
    planVersion,
    baseVersion,
    checkCurrent,
    brief,
  }: {
    settings: Omit<Parameters<LeadToolPort['startWorker']>[0], 'reviewBase'>;
    /** Where a reviewer's new checkout starts; a queued one keeps the checkout it already has. */
    reviewBase?: string;
    title?: string;
    previous?: ProjectWorker;
    /** Why this model; a worker that restarts on its own keeps the one it has. */
    route?: WorkerRoute;
    /** Explicit spec documents or design canvases recorded from the task's basis. */
    basis?: readonly ProjectTaskBasis[];
    planVersion: string;
    baseVersion?: string;
    checkCurrent: () => void;
    brief: Brief;
  },
) {
  const { taskId, queue, workerId, label } = settings;
  const queuedLaunch = {
    harness: settings.harness,
    model: settings.model,
    ...(settings.profile !== undefined ? { profile: settings.profile } : {}),
    ...(settings.effort !== undefined ? { effort: settings.effort } : {}),
    ...(settings.ultracode !== undefined ? { ultracode: settings.ultracode } : {}),
    restart: settings.restart,
    ...(settings.moved !== undefined ? { moved: settings.moved } : {}),
    ...(settings.rework && { rework: true as const }),
  };
  const handoff = settings.moved && (await projects.readHandoff(projectId, taskId, workerId));
  let queuePosition: number | undefined;
  let overBudget = false;
  let settle: ((outcome: 'accepted' | 'refused' | 'unknown') => Promise<void>) | undefined;
  let result: Awaited<ReturnType<LeadToolPort['startWorker']>>;
  let startFailure: { error: unknown } | undefined;
  try {
    result = await start({ ...settings, reviewBase }, async (assignment) => {
      checkCurrent();
      const memory = await readProjectStart(projects, projectId, 'worker');
      overBudget = memory.overBudget;
      checkCurrent();
      const admission = await projects.admitWorker(projectId, taskId, {
        appSessionId: assignment.appSessionId,
        ports: assignment.ports ?? undefined,
        queuedLaunch: queue ? queuedLaunch : undefined,
        brief,
        baseVersion,
        planVersion,
        expectedWorker: previous,
        rework: queue ? undefined : settings.rework,
        workerId,
        title,
        label,
        worktree: assignment.worktree,
        branch: assignment.branch,
        baseCommit: assignment.baseCommit,
        worktreeRegistration: assignment.worktreeRegistration,
        removeUnstartedWorktree: assignment.removeUnstartedWorktree,
        harness: settings.harness,
        model: settings.model,
        moved: settings.moved,
        route,
        basis,
        checkCurrent,
      });
      settle = admission.settle;
      if (admission.state === 'queued') queuePosition = admission.position;
      checkCurrent();
      const lead = settings.moved
        ? `You are continuing ${taskId} from another agent. Read HANDOFF.md, then run git status and the done-when check before you change anything.`
        : settings.restart &&
          `You are continuing ${taskId}/${workerId}. Use read_team with file "handoff" to read any prior handoff, then run git status and the done-when check before you change anything.`;
      return [
        lead,
        admission.brief,
        handoff && `HANDOFF.md:\n\n${handoff.content}`,
        buildingNote(projects.leadRecord(projectId), taskId),
        memory.text,
      ]
        .filter(Boolean)
        .join('\n\n');
    });
  } catch (error) {
    startFailure = { error };
  }
  let outcome: 'accepted' | 'refused' | 'unknown' = 'refused';
  if (result === 'unknown') outcome = 'unknown';
  else if (result) outcome = 'accepted';
  try {
    await settle?.(outcome);
  } catch (error) {
    const problem = {
      accepted: `The start of ${taskId} was accepted, but its confirmation could not be saved.`,
      refused: `The start of ${taskId} was refused, but its reservation could not be withdrawn.`,
      unknown: `The worker for ${taskId} could not be stopped, and that could not be saved.`,
    }[outcome];
    throw new Error(`${problem} ${errorMessage(error)} Retry after storage recovers.`, {
      cause: error,
    });
  }
  if (startFailure) throw startFailure.error;
  if (result === 'unknown')
    throw new Error(unsettledStartText(taskId, workerId, title ?? previous?.title ?? brief.title));
  return result && settle ? { result, queuePosition, overBudget } : undefined;
}

function briefWords(input: z.infer<typeof startInput>, record: RecordSnapshot, port: LeadToolPort) {
  if (
    input.may_touch.some((glob) =>
      /^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(glob.trim()),
    )
  )
    throw new Error('may_touch: use globs relative to the repository.');
  const words = input.your_words?.trim();
  if (
    words !== undefined &&
    (!words || !port.userMessages().some(({ text }) => text.includes(words)))
  )
    throw new Error(
      "your_words must be the user's own words from this chat, copied exactly. Leave it out to use the goal.",
    );
  return words ?? record.goal;
}

export function workerModel(
  provider: ProviderKind,
  info: Awaited<ReturnType<LeadToolPort['harness']>>,
  requested?: string,
) {
  const name = names[provider];
  if (!info.available)
    throw new Error(
      `${name} is ${info.reason ? `unavailable: ${info.reason}` : 'not installed or not signed in here.'} Ask the user which harness to use instead, and name it.`,
    );
  if (info.overLimit) {
    const until = info.resetAt === undefined ? '' : ` until ${localTime(info.resetAt)}`;
    throw new Error(
      `${name} is past its usage limit${until}. Use set_wake for the reset, or offer the user another harness with move_task.`,
    );
  }
  if (requested === undefined || requested === info.defaultModel) return info.defaultModel;
  const model = catalogModel(info.models, requested);
  if (!model) {
    const offered = info.models.map(({ id }) => id).join(', ') || info.defaultModel;
    throw new Error(`${requested} is not a ${name} model here. Models: ${offered}.`);
  }
  return model.id;
}

/** The level a worker runs at. One its model does not list is refused, never swapped. */
export function workerEffort(
  info: Awaited<ReturnType<LeadToolPort['harness']>>,
  model: string,
  asked: ReasoningEffort | undefined,
  ultracode?: boolean,
) {
  const row = info.available ? catalogModel(info.models, model) : undefined;
  if (ultracode && !row?.supportsUltracode)
    throw new Error(`${model} cannot run Ultracode here. Leave ultracode out.`);
  const levels = row?.supportedReasoningEfforts;
  if (asked && levels && !levels.includes(asked))
    throw new Error(
      `${model} has no reasoning level ${asked}. ${
        levels.length ? `Its levels: ${levels.join(', ')}.` : 'It takes none, so leave effort out.'
      } If the user asked for ${asked}, tell them what you use instead.`,
    );
  return effortFor(row, asked);
}

/** What a redo reads about the attempt it replaces. */
function attemptNote(task: ProjectTask, id: string | undefined) {
  const attempt = id && task.workers.find((w) => w.id === id);
  if (!attempt) return undefined;
  return [
    `This redoes ${attempt.id}'s attempt, which did not settle the task.`,
    attempt.lastReport && `It reported: ${cut(attempt.lastReport, 300)}`,
    attempt.branch && `Its work is kept on the branch ${attempt.branch}.`,
    attempt.pullRequestUrl && `Its pull request: ${attempt.pullRequestUrl}`,
  ]
    .filter(Boolean)
    .join(' ');
}

function workerAnswer(
  input: z.infer<typeof answerInput>,
  request: Pending,
  currentTurn: () => LeadToolPort['turn'],
): Answer {
  if (request.kind === 'question') {
    if (input.decision !== undefined) throw new Error('This is a question. Give option or text.');
    return questionAnswer(input, request.options);
  }
  const { gate } = request;
  if (gate === 'none') {
    // Resumed Codex threads can still have the schema with just option and text.
    const decision = input.decision ?? input.option;
    if (
      (decision !== 'allow' && decision !== 'deny') ||
      (input.decision !== undefined && input.option !== undefined) ||
      input.text !== undefined
    )
      throw new Error('Give only decision allow or deny for this permission.');
    if (currentTurn()?.autoFix)
      throw new Error('This turn cannot answer permissions. Answer on your next wake.');
    return { decision };
  }
  if (gate === 'unreadable')
    throw new Error(
      `DROIDEX can't read what ${input.task}'s harness is asking, so it waits for the user.`,
    );
  throw new Error(
    `This is a gated step (${gate.kind}: \`${gate.detail}\`). It waits for the user in Waiting on you.`,
  );
}

function questionAnswer({ option, text }: z.infer<typeof answerInput>, options: string[]): Answer {
  if (option !== undefined && text !== undefined)
    throw new Error('This is a question; give option or text, not both.');
  if (option !== undefined) {
    if (!options.includes(option))
      throw new Error(
        `"${option}" is not one of the options: ${options.join(', ')}. Use text for another answer.`,
      );
    return { option };
  }
  if (text === undefined) throw new Error('This is a question; give option or text.');
  return { text };
}

function pendingRequests(
  task: ProjectWorker | undefined,
  worker: Worker | undefined,
): readonly Pending[] {
  const pending = worker?.pending ?? [];
  return task?.pendingQuestion && task.state !== 'done'
    ? [{ kind: 'question', ...task.pendingQuestion }, ...pending]
    : pending;
}

/** Why HANDOFF.md is behind the worktree, or null when it is current. */
export function staleReason(
  updatedAt: number | undefined,
  changes: WorktreeChanges | undefined,
): string | null {
  if (updatedAt === undefined) return 'HANDOFF.md is missing.';
  if (!changes) return 'Worktree could not be checked against HANDOFF.md.';
  if (changes.lastCommitAt !== undefined && changes.lastCommitAt > updatedAt)
    return 'The last commit is newer than HANDOFF.md.';
  if (changes.lastUncommittedChangeAt !== undefined && changes.lastUncommittedChangeAt > updatedAt)
    return 'An uncommitted change is newer than HANDOFF.md.';
  return null;
}

function isoTime(time?: number) {
  return time === undefined ? null : new Date(time).toISOString();
}

function timeWake(
  at: number,
  note: string,
  kind: 'time' | 'limit-reset',
  now = Date.now(),
): WakeRequest {
  const delay = at - now;
  if (kind === 'time' && delay < 5 * 60_000) throw new Error(tooSoon);
  if (delay <= 0) throw new Error('The wake must be in the future.');
  return { kind: 'time', at, note };
}

function isRunning(task: ProjectWorker, worker: Worker | undefined) {
  return (
    (task.resumeState ?? task.state) === 'working' &&
    worker !== undefined &&
    worker.activity !== 'stopped'
  );
}

export function canMessage(worker: ProjectWorker) {
  return worker.appSessionId !== undefined && (worker.resumeState ?? worker.state) === 'working';
}

function wakeTime(value: string) {
  const local = /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value);
  const iso = local ? value.replace(' ', 'T') : value;
  const time = Date.parse(iso);
  if (
    !z.string().datetime({ offset: true, local: true }).safeParse(iso).success ||
    !Number.isFinite(time)
  )
    throw new Error('at: use ISO 8601 or local YYYY-MM-DD HH:MM.');
  return time;
}

function stripTaskIdPrefix(taskId: string, title: string): string {
  const prefix = `${taskId} `;
  if (!title.startsWith(prefix)) return title;
  const stripped = title.slice(prefix.length).trim();
  return stripped || title;
}

/**
 * Resolves explicit spec documents or design canvases from the finished task
 * named as `basis`. Ordinary `dependsOn` ordering links are never consulted.
 */
function collectTaskBasis(
  projectId: string,
  record: Pick<ProjectRecord, 'tasks'>,
  basisTaskId: string,
  library: Pick<LibraryService, 'searchArtifacts'> | undefined,
): ProjectTaskBasis[] {
  const basisTask = record.tasks.find((entry) => entry.id === basisTaskId);
  if (!basisTask) return [];

  if (basisTask.design) {
    if (!basisTask.design.canvasId) return [];
    const drawer = basisTask.workers.find((w) => w.id === basisTask.design?.workerId);
    return [
      {
        kind: 'canvas',
        canvasId: basisTask.design.canvasId,
        title: basisTask.title ?? basisTask.id,
        taskId: basisTask.id,
        ...(drawer?.appSessionId ? { appSessionId: drawer.appSessionId } : {}),
      },
    ];
  }

  if (!library) return [];
  const primaryWorker = basisTask.workers.findLast((w) => w.state === 'done' || w.lastReport);
  const taskSessions = new Set(
    basisTask.workers.flatMap((w) => (w.appSessionId ? [w.appSessionId] : [])),
  );
  if (taskSessions.size === 0) return [];

  const all = library
    .searchArtifacts({ projectId, includeArchived: false })
    .filter(
      (artifact) =>
        !artifact.changeLink &&
        !(artifact.tags.length === 1 && artifact.tags[0] === 'workspace') &&
        artifact.appSessionId !== undefined &&
        taskSessions.has(artifact.appSessionId),
    );
  const fromPrimary = primaryWorker?.appSessionId
    ? all.filter((artifact) => artifact.appSessionId === primaryWorker.appSessionId)
    : [];
  const candidates = fromPrimary.length > 0 ? fromPrimary : all;

  const docsAndDesigns = candidates.filter(
    (artifact) =>
      artifact.kind === 'doc' || (artifact.kind === 'design' && artifact.designLink?.canvasId),
  );
  const selected =
    docsAndDesigns.length > 0
      ? docsAndDesigns
      : candidates.filter((artifact) => artifact.kind === 'file' || artifact.kind === 'table');

  const entries: ProjectTaskBasis[] = [];
  const seen = new Set<string>();
  for (const artifact of selected) {
    if (artifact.kind === 'design' && artifact.designLink?.canvasId) {
      const key = `canvas:${artifact.designLink.canvasId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        kind: 'canvas',
        canvasId: artifact.designLink.canvasId,
        title: artifact.designLink.frameName || artifact.title,
        taskId: basisTask.id,
        ...(artifact.appSessionId ? { appSessionId: artifact.appSessionId } : {}),
      });
      continue;
    }
    const key = `artifact:${artifact.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      kind: 'artifact',
      artifactId: artifact.id,
      title: stripTaskIdPrefix(basisTask.id, artifact.title),
      taskId: basisTask.id,
    });
  }
  return entries;
}
