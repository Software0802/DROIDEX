import {
  catalogModel,
  type DispatchSettings,
  type ModelInfo,
  type ProjectPlan,
  type ProviderKind,
  type WorkerRoute,
} from '@droidex/protocol';

import { harnessNames as names } from '../providers/harnessNames.js';
import { roomFor, type Offering } from './dispatchRouting.js';
import { addStop, moveOffers } from './dispatchStops.js';
import { fromProject } from './projectPreferences.js';
import { MAX_WAKE_MINUTES, reviewConflict } from './ProjectService.js';
import { localTime } from './localTime.js';
import type { FailureChoice, ProjectRecord, ProjectWorker } from './types.js';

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
  }: {
    plan: ProjectPlan;
    spec: ProjectPlan['tasks'][number];
    worker: ProjectWorker;
    from?: ProviderKind;
    settings: DispatchSettings;
    offerings: readonly Offering[];
  },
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
  }: {
    taskId: string;
    worker: ProjectWorker;
    resetsAt: number | undefined;
    settings: DispatchSettings;
    offerings: readonly Offering[];
  },
): ProjectRecord {
  const route = record.dispatch?.routes[worker.id];
  const { kind = 'implement', level = 'high', levelBy, modelBy, basis, redo } = route ?? {};
  const { harness, modelId, queuedLaunch } = worker;
  const design = record.tasks.find((t) => t.id === taskId)?.design && (true as const);
  return addStop(record, {
    taskId,
    shape: {
      kind,
      level,
      ...(basis && { basis }),
      ...(levelBy === 'strongest-asked' && { asked: true }),
      ...(redo && { redo: { ...redo, level } }),
      ...(design && { design }),
    },
    // Without a route it was queued by 1.8.4 or earlier, which was told where to run it.
    ...((!route || modelBy === 'named-model' || modelBy === 'named-harness') && {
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
      room: roomFor(level, settings.levels, offerings),
    },
    now: Date.now(),
  });
}
