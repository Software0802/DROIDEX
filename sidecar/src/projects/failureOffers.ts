import {
  catalogModel,
  type DispatchSettings,
  type ModelInfo,
  type ProjectPlan,
  type ProviderKind,
  type WorkerRoute,
} from '@droidex/protocol';

import { harnessNames as names } from '../providers/harnessNames.js';
import { reserveLeadAllowance } from './dispatchQuota.js';
import {
  levelFor,
  nextLevelUp,
  offeringKey,
  roomFor,
  routeWork,
  type Offering,
  type WorkShape,
} from './dispatchRouting.js';
import { addStop, moveOffers } from './dispatchStops.js';
import { fromProject } from './projectPreferences.js';
import { MAX_WAKE_MINUTES, reviewConflict } from './ProjectService.js';
import { localTime } from './localTime.js';
import type { FailureChoice, ProjectRecord, ProjectWorker } from './types.js';

interface WorkerRouting {
  plan: ProjectPlan;
  spec: ProjectPlan['tasks'][number];
  worker: ProjectWorker;
  settings: DispatchSettings;
  offerings: readonly Offering[];
}

export function keepsWorkerModel(route: WorkerRoute | undefined) {
  return (
    !route ||
    route.modelBy === 'named-model' ||
    route.modelBy === 'named-harness' ||
    route.modelBy === 'stop-choice' ||
    route.modelBy === 'moved' ||
    route.levelBy === 'strongest-asked'
  );
}

/** Routes another run of the same worker, retaining its work level on an allowance change. */
export function recoveryRoute(
  record: Readonly<ProjectRecord>,
  { plan, spec, worker, settings, offerings }: WorkerRouting,
  recovery: 'allowance' | 'stronger',
  lastUsed: ReadonlyMap<string, number>,
) {
  const before = record.dispatch?.routes[worker.id];
  if (recovery === 'allowance' && keepsWorkerModel(before)) return;
  const shape: WorkShape = { kind: before?.kind ?? 'implement', basis: before?.basis };
  if (before) shape.level = before.level;
  if (before?.redo) shape.redo = { ...before.redo, level: before.level };
  if (recovery === 'stronger') {
    const count = (before?.redo?.count ?? 0) + 1;
    const level = nextLevelUp(before?.servedLevel ?? before?.level ?? 'high');
    if (!level || count > 2) return;
    shape.redo = { of: worker.id, count, level };
  }
  // Premium can be the actual level of a redo, which is carried by shape.redo.
  const { level } = levelFor(shape);
  const open = reserveLeadAllowance(record.lead, level, offerings).filter((offering) => {
    const { harness, model, allowance } = offering;
    if (recovery === 'allowance')
      return harness !== worker.harness && !allowance.spent && (allowance.left ?? 0) > 0;
    return (
      settings.levels[level].includes(offeringKey(offering)) &&
      (harness !== worker.harness || model.id !== worker.modelId)
    );
  });
  const placement = routeWork({
    shape,
    settings,
    offerings: open,
    lastUsed,
    ...(recovery === 'allowance' && { otherLevels: true }),
    refuse: ({ harness, model }) =>
      reviewConflict(record.tasks, plan, spec, { label: worker.label, harness, modelId: model.id }),
  });
  if (!placement.chosen) return;
  const why =
    recovery === 'allowance'
      ? `${names[worker.harness]} ran out of allowance, so DROIDEX continued here.`
      : `${names[worker.harness]} crashed twice, so DROIDEX tried a stronger model.`;
  return {
    ...placement,
    route: {
      ...placement.route,
      ...(recovery === 'allowance' &&
        before && { levelBy: before.levelBy, levelWhy: before.levelWhy }),
      modelWhy: `${why} ${placement.route.modelWhy}`,
      at: Date.now(),
    },
  };
}

/** A failure item's one-tap options and what each does: up to four models, the wait, then keeping it paused. */
export function failureOffer(
  models: readonly { label: string; choice: FailureChoice }[],
  reset?: { harness: ProviderKind; at: number },
) {
  const wait =
    reset && reset.at <= Date.now() + MAX_WAKE_MINUTES * 60_000
      ? [
          {
            label: `Wait for ${names[reset.harness]} at ${localTime(reset.at)}`,
            choice: { kind: 'wait' as const, at: reset.at + 60_000 },
          },
        ]
      : [];
  const offered = [
    ...models.slice(0, 4),
    ...wait,
    { label: 'Keep it paused', choice: { kind: 'keep-paused' as const } },
  ];
  return {
    options: offered.map(({ label }) => label),
    choices: offered.map(({ choice }) => choice),
  };
}

/** Where a stopped worker's task can go on: routed as its own kind of work, without the harness it stopped on. */
export function moveTargets(
  record: Readonly<ProjectRecord>,
  {
    plan,
    spec,
    worker,
    from = worker.harness,
    settings,
    offerings,
  }: WorkerRouting & { from?: ProviderKind },
): Offering[] {
  const { label } = worker;
  const open = offerings.filter(
    ({ harness, model }) =>
      harness !== from &&
      !reviewConflict(record.tasks, plan, spec, { label, harness, modelId: model.id }),
  );
  const { kind = 'implement', level = 'high', basis } = record.dispatch?.routes[worker.id] ?? {};
  return moveOffers(
    { shape: { kind, level, basis }, settings, offerings: open },
    roomFor(level, settings.levels, open),
  );
}

export function modelLabel({ harness, model }: Pick<Offering, 'harness' | 'model'>) {
  const label = `${names[harness]} · ${model.displayName}`;
  return label.length > 40 ? `${label.slice(0, 39)}…` : label;
}

export function moveChoices(targets: readonly Offering[]) {
  return targets.map(({ harness, model, profile }) => ({
    label: `Run on ${modelLabel({ harness, model })}`,
    choice: {
      kind: 'move' as const,
      harness,
      model: model.id,
      ...(profile && { profile }),
    },
  }));
}

export function movedWorkerRoute(
  record: Readonly<ProjectRecord> | undefined,
  workerId: string,
  models: readonly ModelInfo[] | undefined,
  modelId: string,
): WorkerRoute | undefined {
  const before = record?.dispatch?.routes[workerId];
  if (!before) return undefined;
  const model = models ? catalogModel(models, modelId)?.displayName : undefined;
  return {
    ...before,
    allowance: undefined,
    servedLevel: undefined,
    modelBy: 'moved',
    model: model ?? modelId,
    modelWhy: `You moved it here after it stopped on ${before.model}.`,
    others: [],
    at: Date.now(),
  };
}

export function queuedStopRecord(
  record: Readonly<ProjectRecord>,
  {
    taskId,
    worker,
    resetsAt,
    settings,
    offerings,
    plan,
    spec,
  }: {
    taskId: string;
    worker: ProjectWorker;
    resetsAt: number | undefined;
    settings: DispatchSettings;
    offerings: readonly Offering[];
    plan: ProjectPlan;
    spec: ProjectPlan['tasks'][number];
  },
): ProjectRecord {
  const route = record.dispatch?.routes[worker.id];
  const pinned = keepsWorkerModel(route);
  const { kind = 'implement', level = 'high', levelBy, modelBy, basis, redo } = route ?? {};
  const { harness, modelId, queuedLaunch } = worker;
  const design = record.tasks.find((t) => t.id === taskId)?.design && (true as const);
  return addStop(record, {
    taskId,
    queued: true,
    shape: {
      kind,
      level,
      ...(basis && { basis }),
      ...(levelBy === 'strongest-asked' && { asked: true }),
      ...(redo && { redo: { ...redo, level } }),
      ...(design && { design }),
    },
    // Without a route it was queued by 1.8.4 or earlier, which was told where to run it.
    ...(pinned && {
      named: {
        harness,
        ...(modelBy !== 'named-harness' && { model: modelId }),
        profile: queuedLaunch?.profile,
        ...fromProject(record, { kind, design }, harness, modelId),
      },
    }),
    result: {
      level,
      cause: 'spent',
      spent: { harness, resetsAt },
      room: pinned ? moveTargets(record, { plan, spec, worker, settings, offerings }) : [],
    },
    now: Date.now(),
  });
}
