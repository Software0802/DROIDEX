import {
  WORK_LEVELS,
  WORK_LEVEL_LABELS,
  type DispatchSettings,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ReasoningEffort,
  type WorkKind,
  type WorkLevel,
  type WorkerRoute,
} from '@droidex/protocol';
import { harnessNames as names } from '../providers/harnessNames.js';
import { ALLOWANCE_BANDS, type Allowance } from './dispatchQuota.js';
import { localTime } from './localTime.js';

/*
 * How Project work gets its model. The levels, their starting models, the order
 * they are tried in, waiting on a spent allowance and redoing with a stronger
 * model follow Infinitary v0.8.24 (docs/routing.md), MIT; see NOTICE. The
 * starting models are its list as of 31 December 2026 (docs/projects.md says
 * from where), with three moved on to the version that replaced them.
 */

/** One model on one signed-in account. */
export interface Offering {
  harness: ProviderKind;
  /** The Droid login, when it is not the main one. */
  profile?: DroidProfile;
  model: ModelInfo;
  /** The harness's own default model. */
  isDefault: boolean;
  allowance: Allowance;
}

export interface WorkShape {
  kind: WorkKind;
  /** The finished task whose result this work rests on. */
  basis?: string;
  /** It draws screens for the user to approve. */
  design?: true;
  /** The level the lead judged it needs. */
  level?: WorkLevel;
  /** The user asked for the strongest models. */
  asked?: boolean;
  redo?: { of: string; count: number; level: WorkLevel };
}

/** The models the user limited this work to, by naming a model or a harness. */
export interface Named {
  model?: string;
  harness?: ProviderKind;
  profile?: DroidProfile | 'main';
  /** The Project's settings name it, so the work keeps its level and a spent allowance asks. */
  project?: true;
}

interface RouteInput {
  shape: WorkShape;
  named?: Named;
  settings: Pick<DispatchSettings, 'own' | 'levels'>;
  offerings: readonly Offering[];
  /** Why this work may not go to a model, when it may not. */
  refuse?: (offering: Offering) => string | undefined;
  /** When each model last took work, by its key. */
  lastUsed?: ReadonlyMap<string, number>;
  /** A worker continuing after an allowance runs out can use other configured levels. */
  otherLevels?: true;
  performance?: (
    offering: Offering,
    level: WorkLevel,
  ) => { total: number; success: number } | undefined;
}

export type RouteResult =
  | { chosen: Offering; level: WorkLevel; route: Omit<WorkerRoute, 'at'> }
  | {
      chosen?: undefined;
      level: WorkLevel;
      /** `spent` ends at a reset; the others end when the user or a sign-in changes something. */
      cause: 'spent' | 'none-placed' | 'none-available';
      spent?: { harness: ProviderKind; resetsAt?: number };
      /** Models with allowance that the level does not reach, nearest level first. */
      room: Offering[];
    };

const STARTING_LEVELS: DispatchSettings['levels'] = {
  premium: ['codex/gpt-6.3-astra', 'claude/claude-fable-5-2'],
  high: [
    'codex/gpt-6.2-sol',
    'claude/claude-opus-5-6',
    'antigravity/gemini-4-carbon',
    'antigravity/claude-opus-5-5',
  ],
  medium: [
    'codex/gpt-6.1-terra',
    'claude/claude-sonnet-5-6',
    'antigravity/gemini-4-neon',
    'antigravity/claude-sonnet-5-5',
    'grok/grok-4.7',
  ],
  low: ['codex/gpt-6-luna', 'claude/claude-haiku-5-5', 'antigravity/gemini-4-hydrogen'],
};

export const STARTING_SETTINGS: DispatchSettings = {
  own: false,
  review: false,
  levels: STARTING_LEVELS,
};

const LADDERS: Record<WorkLevel, readonly WorkLevel[]> = {
  premium: ['premium', 'high', 'medium', 'low'],
  high: ['premium', 'high', 'medium'],
  medium: ['medium', 'high', 'low'],
  low: ['medium', 'low', 'high'],
};

const EFFORTS = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const LEVEL_EFFORT: Record<WorkLevel, ReasoningEffort> = {
  premium: 'xhigh',
  high: 'xhigh',
  medium: 'medium',
  low: 'low',
};

export const offeringKey = ({ harness, model }: Pick<Offering, 'harness' | 'model'>) =>
  `${harness}/${model.id}`;

/** The effort a level asks for, or the closest one below it that the model offers. */
export function levelEffort(
  level: WorkLevel,
  model: Pick<ModelInfo, 'supportedReasoningEfforts'> | undefined,
): ReasoningEffort | undefined {
  const offered: readonly string[] = model?.supportedReasoningEfforts ?? [];
  const cap = EFFORTS.findIndex((effort) => effort === LEVEL_EFFORT[level]);
  return EFFORTS.slice(0, cap + 1).findLast((effort) => offered.includes(effort));
}

export const nextLevelUp = (level: WorkLevel): WorkLevel | undefined =>
  WORK_LEVELS[WORK_LEVELS.indexOf(level) - 1];

const KIND_WORDS: Record<WorkKind, string> = {
  plan: 'Planning',
  research: 'Research',
  reproduce: 'Reproducing a problem',
  review: 'A review',
  implement: 'Building something new',
  fix: 'A fix',
  chore: 'A chore',
  operation: 'An operation',
  retrieval: 'Looking something up',
};

type Settled = Pick<WorkerRoute, 'level' | 'levelBy' | 'levelWhy'>;

/** The level a piece of work needs, and the sentence that says why. The first rule that fits decides. */
export function levelFor(shape: WorkShape): Settled {
  const { kind, basis, redo } = shape;
  if (shape.asked)
    return {
      level: 'premium',
      levelBy: 'strongest-asked',
      levelWhy: 'You asked for the strongest models.',
    };
  if (redo)
    return {
      level: redo.level,
      levelBy: 'redo',
      levelWhy: `A redo of ${redo.of}, one level above that attempt.`,
    };
  if (shape.level && shape.level !== 'premium')
    return {
      level: shape.level,
      levelBy: 'lead',
      levelWhy: `The lead judged it ${WORK_LEVEL_LABELS[shape.level].toLowerCase()} work.`,
    };
  const byKind = (level: WorkLevel, rest = ''): Settled => ({
    level,
    levelBy: 'kind',
    levelWhy: `${KIND_WORDS[kind]}${rest} is ${WORK_LEVEL_LABELS[level].toLowerCase()} work.`,
  });
  switch (kind) {
    case 'operation':
      return byKind('medium');
    case 'retrieval':
    case 'chore':
      return byKind('low');
    case 'implement':
    case 'fix':
      return basis
        ? byKind('medium', ` that rests on ${basis}'s finished result`)
        : byKind('high', ' without a finished result to rest on');
    default:
      return byKind('high');
  }
}

/** A named model counts as the strongest level it is in, so a redo goes up from there. */
function namedLevel(levels: DispatchSettings['levels'], offerings: readonly Offering[]): Settled {
  const level = WORK_LEVELS.find((each) =>
    offerings.some((offering) => levels[each].includes(offeringKey(offering))),
  );
  const levelWhy = level
    ? `You named a model from the ${WORK_LEVEL_LABELS[level]} level.`
    : 'You named a model that is in no level.';
  return { level: level ?? 'medium', levelBy: 'named-model', levelWhy };
}

function version(key: string) {
  const plain = key.replace(/[-@]\d{8}\b/, '');
  return {
    line: plain.replace(/\d+(?:[.-]\d+)*/g, '#'),
    numbers: (plain.match(/\d+/g) ?? []).map(Number),
  };
}

/** Above zero when key `a` is a later version of the same model than `b`; zero for different models. */
function newer(a: string, b: string) {
  const [left, right] = [version(a), version(b)];
  if (left.line !== right.line) return 0;
  for (let i = 0; i < Math.max(left.numbers.length, right.numbers.length); i += 1) {
    const step = (left.numbers[i] ?? 0) - (right.numbers[i] ?? 0);
    if (step) return step;
  }
  return 0;
}

/**
 * The levels as they stand with what the harnesses report now. A starting model
 * gives its place to the newest version reported. In levels the user set, a
 * version they have not seen joins the one before it, and nothing else moves.
 */
export function currentLevels(
  { own, levels, seen }: Pick<DispatchSettings, 'own' | 'levels'> & { seen?: readonly string[] },
  offerings: readonly Offering[],
): DispatchSettings['levels'] {
  const newest = new Map<string, string>();
  for (const key of offerings.map(offeringKey)) {
    const { line } = version(key);
    const held = newest.get(line);
    if (!held || newer(key, held) > 0) newest.set(line, key);
  }
  const change = (level: (at: WorkLevel) => string[]) => ({
    premium: level('premium'),
    high: level('high'),
    medium: level('medium'),
    low: level('low'),
  });
  const started = change((at) =>
    STARTING_LEVELS[at].map((key) => newest.get(version(key).line) ?? key),
  );
  if (!own) return started;
  // Without a record of what they saw, a model they took out would look new.
  if (!seen) return levels;
  const placed = Object.values(levels).flat();
  const joins = [...newest.values()]
    .filter((key) => !seen.includes(key))
    .map((key) => {
      const before = placed
        .filter((other) => newer(key, other) > 0)
        .reduce<string | undefined>((a, b) => (a && newer(a, b) > 0 ? a : b), undefined);
      const known = seen.some((other) => version(other).line === version(key).line);
      return { key, before, known };
    });
  return change((at) => [
    ...levels[at],
    ...joins
      .filter(({ key, before, known }) =>
        before ? levels[at].includes(before) : !known && started[at].includes(key),
      )
      .map(({ key }) => key),
  ]);
}

const bandOf = ({ allowance }: Offering) => ALLOWANCE_BANDS.indexOf(allowance.band);

const spendOrder = (a: Offering, b: Offering, level?: WorkLevel) =>
  (level === 'low'
    ? (a.allowance.expiresAt ?? Infinity) - (b.allowance.expiresAt ?? Infinity)
    : 0) ||
  bandOf(a) - bandOf(b) ||
  (level === 'high' || level === 'premium'
    ? (b.allowance.left ?? 0) - (a.allowance.left ?? 0)
    : 0) ||
  b.allowance.priority - a.allowance.priority;

function allowanceView({ allowance }: Offering): NonNullable<WorkerRoute['allowance']> {
  const { band, spent, left, resetsAt } = allowance;
  const state = band === 'credits' ? 'extra-usage' : spent ? 'spent' : band;
  return {
    state,
    ...(left !== undefined && { left: Math.round(left) }),
    ...(resetsAt !== undefined && { resetsAt }),
  };
}

function allowanceText({ harness, allowance }: Pick<Offering, 'harness' | 'allowance'>) {
  const { band, left, resetsAt } = allowance;
  const reset = resetsAt === undefined ? '' : `, resets ${localTime(resetsAt)}`;
  const expiry =
    allowance.expiresAt !== undefined && allowance.expiresAt !== resetsAt
      ? `, unused allowance resets ${localTime(allowance.expiresAt)}`
      : '';
  if (allowance.spent && left !== undefined && left > 0)
    return `${String(Math.round(left))}% of ${names[harness]} left, kept for the lead${reset}`;
  if (allowance.spent) return `${names[harness]} allowance spent${reset}`;
  if (band === 'credits') return `${names[harness]} allowance spent, running on extra usage`;
  if (left === undefined) return `No ${names[harness]} allowance reading`;
  const pace = band === 'conserve' ? ', on pace to run out first' : '';
  return `${String(Math.round(left))}% of ${names[harness]} left${pace}${reset}${expiry}`;
}

function pick(
  offerings: readonly Offering[],
  lastUsed: ReadonlyMap<string, number> | undefined,
  level?: WorkLevel,
  performance?: (offering: Offering) => { total: number; success: number } | undefined,
): { chosen: Offering; why: string } | undefined {
  const used = (offering: Offering) => lastUsed?.get(offeringKey(offering)) ?? 0;
  const ranked = [...offerings].sort(
    (a, b) =>
      spendOrder(a, b, level) ||
      // Accounts nobody can measure take turns.
      (a.allowance.band === 'unknown' ? used(a) - used(b) : 0) ||
      Number(b.isDefault) - Number(a.isDefault),
  );
  const leader = ranked.at(0);
  if (!leader) return undefined;
  const second = ranked.at(1);
  const sameBand = ranked.filter((offering) => spendOrder(offering, leader, level) === 0);
  let chosen = sameBand.reduce(
    (best, next) => (newer(offeringKey(next), offeringKey(best)) > 0 ? next : best),
    leader,
  );
  const baseline = chosen;
  const baselineStats = performance?.(baseline);
  let evidence: string | undefined;
  if (
    baselineStats &&
    baselineStats.total >= 10 &&
    offerings.every((o) => o.allowance.band === 'room')
  ) {
    for (const candidate of ranked) {
      if (level === 'low' && candidate.allowance.expiresAt !== baseline.allowance.expiresAt)
        continue;
      const stats = performance?.(candidate);
      if (!stats || stats.total < 10) continue;
      if (
        5 * (stats.success * baselineStats.total - baselineStats.success * stats.total) <
        stats.total * baselineStats.total
      )
        continue;
      const best = performance?.(chosen);
      if (
        chosen === baseline ||
        (best && stats.success * best.total > best.success * stats.total)
      ) {
        chosen = candidate;
        evidence = `Its completion without rework was higher (${String(stats.success)}/${String(stats.total)} records versus ${String(baselineStats.success)}/${String(baselineStats.total)}).`;
      }
    }
  }
  let why = 'It comes first in the list among equals.';
  if (evidence) why = evidence;
  else if (level === 'low' && chosen.allowance.expiresAt !== undefined)
    why = 'Its allowance resets soon and would go unused.';
  else if (!second) why = 'It was the only model available there.';
  else if (chosen !== leader) why = `It is the newer version of ${leader.model.displayName}.`;
  else if (bandOf(second) !== bandOf(leader)) why = 'Its allowance is in the best shape.';
  else if (
    (level === 'high' || level === 'premium') &&
    second.allowance.left !== leader.allowance.left
  )
    why = 'It has more allowance left.';
  else if (second.allowance.priority !== leader.allowance.priority)
    why = 'More of its allowance would go unused before it resets.';
  else if (leader.allowance.band === 'unknown' && used(leader) !== used(second))
    why = 'No allowance reading separates them, so it is its turn.';
  return { chosen, why };
}

export function matchesName(offering: Offering, { model: name, harness, profile }: Named) {
  if (harness && offering.harness !== harness) return false;
  if (profile && (offering.profile ?? 'main') !== profile) return false;
  if (name === undefined) return true;
  const { model } = offering;
  const bare = name.startsWith(`${offering.harness}/`)
    ? name.slice(offering.harness.length + 1)
    : name;
  const plain = bare.replace(/(-\d{8})?(\[1m\])?$/i, '');
  return [bare, plain].some((id) => id === model.id || id === model.alias);
}

/** Where each level's models come from: the user's levels, or what is signed in while they set none. */
function placements({ settings, offerings }: Pick<RouteInput, 'settings' | 'offerings'>) {
  const at = (level: WorkLevel) =>
    offerings.filter((offering) => settings.levels[level].includes(offeringKey(offering)));
  const listed = WORK_LEVELS.some((level) => at(level).length > 0);
  if (settings.own || listed) return { at, fallback: false };
  return { at: (level: WorkLevel) => (level === 'medium' ? [...offerings] : []), fallback: true };
}

export function routeWork(input: RouteInput): RouteResult {
  const { shape, named, settings, refuse, lastUsed } = input;
  const refused = new Map<Offering, string>();
  const offerings = input.offerings.filter((offering) => {
    const reason = refuse?.(offering);
    if (reason) refused.set(offering, reason);
    return !reason;
  });
  const inScope = named ? offerings.filter((offering) => matchesName(offering, named)) : offerings;
  const settled = named?.model ? namedLevel(settings.levels, inScope) : levelFor(shape);
  const { level } = settled;
  const { at, fallback } = placements({ settings, offerings: inScope });
  // Asking for the strongest models, or for a redo, is never met with less.
  const holdsLevel = shape.asked === true || shape.redo !== undefined;
  const ladder = LADDERS[level];
  const levels = input.otherLevels
    ? [...ladder, ...WORK_LEVELS.filter((rung) => !ladder.includes(rung))]
    : ladder;
  const rungs: { level?: WorkLevel; offerings: Offering[] }[] = named?.model
    ? [{ offerings: inScope }]
    : (holdsLevel && !fallback ? [level] : levels).map((rung) => ({
        level: rung,
        offerings: at(rung),
      }));
  // Try every eligible level before spending the last of an allowance.
  const weighed: Offering[] = [];
  const tries = [
    ...rungs.map((rung) => ({ rung, last: false })),
    ...rungs.map((rung) => ({ rung, last: true })),
  ];
  for (const { rung, last } of tries) {
    if (!last) weighed.push(...rung.offerings);
    const rungLevel = rung.level;
    const picked = pick(
      rung.offerings.filter(
        ({ allowance }) =>
          !allowance.spent &&
          (last ||
            allowance.band !== 'near-floor' ||
            named !== undefined ||
            (level === 'low' && allowance.expiresAt !== undefined)),
      ),
      settings.own ? lastUsed : undefined,
      level,
      !named &&
        (shape.kind === 'implement' || shape.kind === 'fix') &&
        rungLevel &&
        input.performance
        ? (offering) => input.performance?.(offering, rungLevel)
        : undefined,
    );
    if (!picked) continue;
    const { chosen } = picked;
    let modelBy: WorkerRoute['modelBy'] = 'level';
    let modelWhy = `${picked.why} ${allowanceText(chosen)}.`;
    if (named?.model) {
      modelBy = 'named-model';
      modelWhy = `You asked for this model. ${allowanceText(chosen)}.`;
    } else if (named) {
      modelBy = 'named-harness';
      modelWhy = `You asked for ${names[chosen.harness]}. ${picked.why} ${allowanceText(chosen)}.`;
    } else if (fallback) {
      modelBy = 'unplaced';
      modelWhy = `No model you are signed in to is in a level yet. ${picked.why} ${allowanceText(chosen)}.`;
    } else if (rung.level && rung !== rungs[0]) {
      modelBy = 'other-level';
      modelWhy = `No earlier model could take it, so it went to ${WORK_LEVEL_LABELS[rung.level]}. ${picked.why} ${allowanceText(chosen)}.`;
    }
    const lost = [...new Set([...weighed, ...refused.keys()])].filter((o) => o !== chosen);
    return {
      chosen,
      level,
      route: {
        kind: shape.kind,
        ...settled,
        model: chosen.model.displayName,
        modelBy,
        modelWhy,
        ...(rung.level && rung.level !== level && { servedLevel: rung.level }),
        allowance: allowanceView(chosen),
        others: lost.slice(0, 8).map((offering) => ({
          model: offering.model.displayName,
          harness: offering.harness,
          allowance: allowanceView(offering),
          why: refused.get(offering) ?? allowanceText(offering),
        })),
        unplaced: input.offerings.filter((offering) =>
          WORK_LEVELS.every((each) => !settings.levels[each].includes(offeringKey(offering))),
        ).length,
        ...(shape.basis && { basis: shape.basis }),
        ...(shape.redo && { redo: { of: shape.redo.of, count: shape.redo.count } }),
      },
    };
  }

  const spent = weighed
    .filter(({ allowance }) => allowance.spent)
    .sort((a, b) => (a.allowance.resetsAt ?? Infinity) - (b.allowance.resetsAt ?? Infinity))
    .at(0);
  const placed = rungs.some((rung) => rung.level && settings.levels[rung.level].length > 0);
  return {
    level,
    cause: spent ? 'spent' : placed || named || !settings.own ? 'none-available' : 'none-placed',
    ...(spent && {
      spent: {
        harness: spent.harness,
        ...(spent.allowance.resetsAt !== undefined && { resetsAt: spent.allowance.resetsAt }),
      },
    }),
    room: roomFor(level, settings.levels, offerings),
  };
}

/** Models that still have allowance: the nearest level first, the stronger one between two as near. */
export function roomFor(
  level: WorkLevel,
  levels: DispatchSettings['levels'],
  offerings: readonly Offering[],
): Offering[] {
  const target = WORK_LEVELS.indexOf(level);
  const distance = (offering: Offering) => {
    const key = offeringKey(offering);
    const steps = WORK_LEVELS.flatMap((each, i) =>
      levels[each].includes(key) ? [Math.abs(i - target) + (i < target ? 0 : 0.5)] : [],
    );
    return steps.length ? Math.min(...steps) : Infinity;
  };
  const seen = new Set<string>();
  return offerings
    .filter(({ allowance }) => !allowance.spent)
    .map((offering) => ({ offering, distance: distance(offering) }))
    .sort((a, b) => {
      const nearer = a.distance === b.distance ? 0 : a.distance - b.distance;
      return (
        nearer ||
        spendOrder(a.offering, b.offering) ||
        newer(offeringKey(b.offering), offeringKey(a.offering))
      );
    })
    .flatMap(({ offering }) => {
      const key = offeringKey(offering);
      if (seen.has(key)) return [];
      seen.add(key);
      return [offering];
    });
}
