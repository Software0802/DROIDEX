import type { DispatchSettings, ProjectPlan, ProviderKind } from '@droidex/protocol';

import { harnessNames as names } from '../providers/harnessNames.js';
import { roomFor, type Offering } from './dispatchRouting.js';
import { moveOffers } from './dispatchStops.js';
import { MAX_WAKE_MINUTES, reviewConflict } from './ProjectService.js';
import { localTime } from './projectTools.js';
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
