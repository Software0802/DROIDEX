import { randomUUID } from 'node:crypto';
import {
  WORK_LEVEL_LABELS,
  type ProjectChoice,
  type ProjectStoppedStart,
  type WorkerRoute,
} from '@droidex/protocol';
import { harnessNames as names } from '../providers/harnessNames.js';
import { reserveLeadAllowance } from './dispatchQuota.js';
import {
  levelFor,
  offeringKey,
  routeWork,
  type Named,
  type Offering,
  type RouteResult,
  type WorkShape,
} from './dispatchRouting.js';
import { localTime } from './localTime.js';
import type { ProjectRecord, ProjectWaiting, StoppedStart } from './types.js';

type Unrouted = Extract<RouteResult, { chosen?: undefined }>;
type Request = Omit<Parameters<typeof routeWork>[0], 'shape'> & {
  taskId: string;
  shape: WorkShape;
};

/**
 * Work that keeps to what the user asked of it, so no other model is offered for
 * it. A Project's setting is a preference the user can set aside for one start.
 */
const keepsRoute = ({ named, shape, queued }: Pick<StoppedStart, 'named' | 'shape' | 'queued'>) =>
  !queued &&
  ((named !== undefined && !named.project) || shape.asked === true || shape.redo !== undefined);

/** A model picked for stopped work stands in for that work only, not for another Project setting. */
const standsFor = (stop: StoppedStart, named: Named | undefined) =>
  stop.named?.project === named?.project &&
  stop.named?.harness === named?.harness &&
  stop.named?.model === named?.model;

const groupOf = (stop: Pick<StoppedStart, 'level' | 'named' | 'shape' | 'queued'>) =>
  JSON.stringify([
    stop.level,
    stop.named?.harness,
    stop.named?.model,
    stop.named?.profile,
    stop.shape.asked === true,
    stop.shape.redo?.of,
    stop.named?.project === true,
    stop.queued === true,
  ]);

const stopsOf = (record: Readonly<ProjectRecord>) => record.dispatch?.stops ?? [];

/** The stops whose allowance is not back yet. */
export const waitingStops = (record: Readonly<ProjectRecord>) =>
  stopsOf(record).filter((stop) => !stop.back);

/** A Project's model changes who does the work, not the level it needs. */
function routeKeepingLevel(request: Omit<Request, 'taskId'>): RouteResult {
  const result = routeWork(request);
  if (!request.named?.project) return result;
  const settled = levelFor(request.shape);
  if (!result.chosen) return { ...result, level: settled.level };
  const modelWhy = "This Project's settings name it for this role.";
  return { ...result, level: settled.level, route: { ...result.route, ...settled, modelWhy } };
}

/** Routes work, using the model the user already chose for starts this allowance stops. */
export function placeWork(
  record: Readonly<ProjectRecord>,
  { taskId, ...request }: Request,
): RouteResult {
  const result = routeKeepingLevel(request);
  if (result.chosen || result.cause !== 'spent') return result;
  const held = stopsOf(record).find(
    (stop) =>
      stop.level === result.level &&
      !keepsRoute(stop) &&
      (!keepsRoute(request) || (stop.queued && stop.tasks.includes(taskId))) &&
      standsFor(stop, request.named) &&
      typeof stop.answer === 'object',
  );
  if (!held || typeof held.answer !== 'object') return result;
  // Without a reset to hold it until, the choice covers only the tasks it was made for.
  if (held.resetsAt === undefined && !held.tasks.includes(taskId)) return result;
  const again = routeWork({ ...request, named: held.answer });
  if (!again.chosen) return result;
  // The choice changes the model only. The work keeps its level.
  const settled = levelFor(request.shape);
  const modelWhy = `You chose it while ${heldBy(held)} was spent.`;
  return {
    ...again,
    level: settled.level,
    route: { ...again.route, ...settled, modelBy: 'stop-choice' as const, modelWhy },
  };
}

const heldBy = ({ harness, level }: Pick<StoppedStart, 'harness' | 'level'>) =>
  `the ${names[harness]} allowance for ${WORK_LEVEL_LABELS[level].toLowerCase()} work`;

/** The stop a start asked again belongs to, so a redo or a request for the strongest models still stands. */
export const stopFor = (record: Readonly<ProjectRecord>, taskId: string) =>
  stopsOf(record).find((stop) => stop.tasks.includes(taskId));

export function addStop(
  record: ProjectRecord,
  {
    taskId,
    shape,
    named,
    result,
    now,
    queued,
  }: {
    taskId: string;
    shape: WorkShape;
    named?: Named;
    result: Unrouted;
    now: number;
    queued?: true;
  },
): ProjectRecord {
  if (!result.spent) return record;
  const room = result.room.slice(0, 3).map((offering) => ({
    harness: offering.harness,
    model: offering.model.id,
    name: offering.model.displayName,
  }));
  const fresh: StoppedStart = {
    id: randomUUID(),
    level: result.level,
    shape,
    ...(named && { named }),
    ...(queued && { queued }),
    harness: result.spent.harness,
    ...(result.spent.resetsAt !== undefined && { resetsAt: result.spent.resetsAt }),
    tasks: [taskId],
    room,
    createdAt: now,
  };
  // A task waits in one place: where its latest start stopped.
  const others = stopsOf(record).map((stop) => ({
    ...stop,
    tasks: stop.tasks.filter((id) => id !== taskId),
  }));
  const joined = others.find((stop) => !stop.back && groupOf(stop) === groupOf(fresh));
  if (!joined) return withStops(record, [...others, fresh]);
  const { answer, ...group } = joined;
  return withStops(
    record,
    others.map((stop) =>
      stop === joined
        ? {
            ...group,
            harness: fresh.harness,
            resetsAt: fresh.resetsAt,
            room,
            tasks: [...stop.tasks, taskId],
            // The model the user chose is spent too, so they are asked again.
            ...(answer === 'wait' && { answer }),
          }
        : stop,
    ),
  );
}

const asks = (stop: StoppedStart) =>
  stop.answer === undefined && !keepsRoute(stop) && stop.room.length > 0;

const runOn = (name: string) => {
  const label = `Run on ${name}`;
  return label.length > 40 ? `${label.slice(0, 39)}…` : label;
};

/** The stops as clients read them. */
export const stopViews = (record: Readonly<ProjectRecord>): ProjectStoppedStart[] =>
  waitingStops(record).map((stop) => {
    const { id, tasks, level, harness, resetsAt, answer } = stop;
    let decision: ProjectStoppedStart['decision'] = { kind: asks(stop) ? 'asking' : 'wait' };
    if (typeof answer === 'object') decision = { kind: 'run', ...answer };
    return { id, tasks, level, harness, ...(resetsAt !== undefined && { resetsAt }), decision };
  });

/** What each option on a failure's card does, or nothing when the lead takes the reply. */
export function choiceViews(
  record: Readonly<ProjectRecord>,
  item: Extract<ProjectWaiting, { kind: 'failure' }>,
): ProjectChoice[] | undefined {
  const stop = stopsOf(record).find(({ id }) => id === item.id);
  if (stop)
    return stopOptions(stop).map(({ label, answer }) =>
      typeof answer === 'object'
        ? { kind: 'run', label, ...answer }
        : {
            kind: 'wait',
            label,
            ...(stop.resetsAt !== undefined && { until: stop.resetsAt }),
          },
    );
  return item.choices?.flatMap((choice, index): ProjectChoice[] => {
    const label = item.options.at(index);
    if (!label) return [];
    switch (choice.kind) {
      case 'move':
      case 'restart-lead': {
        const { harness, model } = choice;
        const lead = choice.kind === 'restart-lead' && { lead: true as const };
        return [{ kind: 'run', label, harness, model, ...lead }];
      }
      case 'wait':
        return [{ kind: 'wait', label, until: choice.at }];
      case 'keep-paused':
        return [{ kind: 'keep-paused', label }];
    }
  });
}

function stopOptions(stop: StoppedStart): { label: string; answer: StoppedStart['answer'] }[] {
  return [
    ...stop.room.slice(0, 2).map(({ harness, model, name }) => ({
      label: runOn(name),
      answer: { harness, model },
    })),
    { label: `Wait for ${names[stop.harness]}`, answer: 'wait' as const },
  ];
}

const titleOf = (record: Readonly<ProjectRecord>, taskId: string) =>
  record.tasks.find((task) => task.id === taskId)?.title ?? taskId;

function cardText(record: ProjectRecord, stop: StoppedStart) {
  const by = heldBy(stop);
  const reset = stop.resetsAt === undefined ? '.' : `; it resets ${localTime(stop.resetsAt)}.`;
  const covers =
    stop.resetsAt === undefined
      ? 'Running them on another model covers only these tasks.'
      : 'Your choice also covers later work it stops until then.';
  const set = stop.named?.project
    ? ` This Project's settings put ${stop.named.model ?? 'them'} on this work.`
    : '';
  return `${by[0].toUpperCase()}${by.slice(1)} is spent${reset}${set} Stopped: ${stop.tasks.map((id) => titleOf(record, id)).join(', ')}. ${covers}`;
}

/** Saves the stops that still matter and keeps one card per question they ask. */
function withStops(record: ProjectRecord, stops: readonly StoppedStart[]): ProjectRecord {
  const open = new Set(record.tasks.filter(({ state }) => state !== 'done').map(({ id }) => id));
  const kept = stops
    .map((stop) => ({ ...stop, tasks: stop.tasks.filter((id) => open.has(id)) }))
    .filter(
      ({ tasks, answer, resetsAt }) =>
        tasks.length > 0 || (typeof answer === 'object' && resetsAt !== undefined),
    );
  const known = new Set([...stopsOf(record), ...stops].map(({ id }) => id));
  const cards = new Map(
    kept.filter(asks).map((stop) => [
      stop.id,
      {
        id: stop.id,
        kind: 'failure' as const,
        text: cardText(record, stop),
        options: stopOptions(stop).map(({ label }) => label),
        createdAt: stop.createdAt,
      },
    ]),
  );
  // A card that says the same stays the same object: lead tools read a new one as a change.
  const waiting = record.waiting.flatMap((item): ProjectWaiting[] => {
    if (!known.has(item.id)) return [item];
    const card = cards.get(item.id);
    cards.delete(item.id);
    if (!card) return [];
    const same =
      item.kind === 'failure' &&
      item.text === card.text &&
      item.options.join('\n') === card.options.join('\n');
    return [same ? item : card];
  });
  return {
    ...record,
    dispatch: { routes: {}, ...record.dispatch, stops: kept },
    waiting: [...waiting, ...cards.values()],
  };
}

/** The stops and cards of a Project setting that changed, and the tasks to start again. */
export function dropProjectStops(record: ProjectRecord) {
  const set = stopsOf(record).filter((stop) => stop.named?.project);
  if (!set.length) return { record };
  const tasks = set.flatMap((stop) => stop.tasks.map((id) => `${titleOf(record, id)} (${id})`));
  return {
    record: withStops(
      record,
      stopsOf(record).filter((stop) => !set.includes(stop)),
    ),
    ...(tasks.length > 0 && {
      tell: `The user changed this Project's models. Start ${tasks.join(', ')} again with start_agent, with the same fields as before.`,
    }),
  };
}

/** Drops finished tasks from the stops as the Project is saved. */
export const settledStops = (record: ProjectRecord) =>
  record.dispatch?.stops.length ? withStops(record, record.dispatch.stops) : record;

/** A worker started: why it runs where it does is saved, and its task no longer waits. */
export function withRoute(
  record: ProjectRecord,
  taskId: string,
  workerId: string,
  route: WorkerRoute | undefined,
): ProjectRecord {
  if (!route && !record.dispatch) return record;
  const routes = { ...record.dispatch?.routes, ...(route && { [workerId]: route }) };
  const stops = stopsOf(record).map((stop) => ({
    ...stop,
    tasks: stop.tasks.filter((id) => id !== taskId),
  }));
  return withStops(
    { ...record, dispatch: { ...record.dispatch, routes, stops: [...stopsOf(record)] } },
    stops,
  );
}

const listed = (record: ProjectRecord, stop: StoppedStart) =>
  stop.tasks.map((id) => `${titleOf(record, id)} (${id})`).join(', ');

export function answerStop(record: ProjectRecord, stopId: string, answer: string) {
  const stop = stopsOf(record).find(({ id }) => id === stopId);
  const choice = stop && stopOptions(stop).find(({ label }) => label === answer)?.answer;
  if (!stop || !choice) return undefined;
  const stops = stopsOf(record).map((each) => (each === stop ? { ...stop, answer: choice } : each));
  const tell =
    choice === 'wait'
      ? `The user chose to wait for ${heldBy(stop)}. Leave ${listed(record, stop)} until DROIDEX tells you it is back.`
      : `The user chose ${stop.room.find(({ model }) => model === choice.model)?.name ?? choice.model} while ${heldBy(stop)} is spent. Start ${listed(record, stop)} again with start_agent, without naming a model; DROIDEX runs it there.`;
  return { record: withStops(record, stops), tell };
}

/** Ends the stops whose allowance is back and names the tasks still to start. */
export function endStops(record: ProjectRecord, isBack: (stop: StoppedStart) => boolean) {
  const back = waitingStops(record).filter(isBack);
  if (!back.length) return undefined;
  const tell = back
    .filter(({ tasks }) => tasks.length > 0)
    .map((stop) => {
      const start = stop.answer === 'wait' ? 'Start each of' : 'Start the ones still wanted of';
      const by = heldBy(stop);
      return `${by[0].toUpperCase()}${by.slice(1)} is back. ${start} the tasks it stopped, with the same start_agent fields as before: ${listed(record, stop)}.`;
    })
    .join('\n');
  return {
    record: withStops(
      record,
      stopsOf(record).flatMap((stop) => {
        if (!back.includes(stop)) return [stop];
        // The user allowed this start in an earlier turn, and that still stands.
        return stop.shape.asked || stop.shape.redo ? [{ ...stop, back: true as const }] : [];
      }),
    ),
    tell,
  };
}

/** Whether a start like the stopped ones would find a model now, without the user's stand-in. */
export function wouldRoute(
  stop: StoppedStart,
  lead: ProjectRecord['lead'],
  request: Omit<Request, 'taskId' | 'shape' | 'named'>,
) {
  const afterQueue = stop.queued && !stop.named;
  return (
    routeWork({
      ...request,
      shape: stop.shape,
      named: stop.named,
      ...(afterQueue && {
        otherLevels: true,
        offerings: reserveLeadAllowance(lead, stop.level, request.offerings).filter(
          ({ allowance }) => (allowance.left ?? 0) > 0,
        ),
      }),
    }).chosen !== undefined
  );
}

/** When each model last took work, over every Project. */
export function lastUsed(records: readonly Readonly<ProjectRecord>[]): Map<string, number> {
  const used = new Map<string, number>();
  for (const { tasks, dispatch } of records)
    for (const { id, harness, modelId } of tasks.flatMap(({ workers }) => workers)) {
      const at = dispatch?.routes[id]?.at;
      if (at === undefined || !modelId) continue;
      const key = `${harness}/${modelId}`;
      used.set(key, Math.max(at, used.get(key) ?? 0));
    }
  return used;
}

/** Up to two models a stopped worker can move to: where its work routes without them, then room elsewhere. */
export function moveOffers(
  request: Omit<Parameters<typeof routeWork>[0], 'named'>,
  room: readonly Offering[],
): Offering[] {
  const routed = routeWork(request).chosen;
  const rest = room.filter((offering) => !routed || offeringKey(offering) !== offeringKey(routed));
  return [...(routed ? [routed] : []), ...rest].slice(0, 2);
}
