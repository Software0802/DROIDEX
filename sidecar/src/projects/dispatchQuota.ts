import type { ModelInfo, ProjectLead, ProviderKind, WorkLevel } from '@droidex/protocol';
import { droidModelPool } from '../bot/botRouter.js';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';

import type { Offering } from './dispatchRouting.js';

const HOUR = 60 * 60_000;
const WINDOW_LENGTH: Partial<Record<string, number>> = {
  five_hour: 5 * HOUR,
  weekly: 7 * 24 * HOUR,
  monthly: 30 * 24 * HOUR,
};
/** Percentage points a forecast may fall short and still count as lasting. */
const FORECAST_SLACK = 1;
const PRIORITY_LIMIT = 100;
const NEARLY_SPENT = 10;

export const ALLOWANCE_BANDS = ['room', 'conserve', 'near-floor', 'unknown', 'credits'] as const;

/** What an account has left for one model, over every window that bounds it. */
export interface Allowance {
  band: (typeof ALLOWANCE_BANDS)[number];
  spent: boolean;
  /** Percent left in the tightest window; absent without a usable reading. */
  left?: number;
  /** How much would go unused at this pace. Higher is spent first. */
  priority: number;
  /** When a spent allowance is back, else when the tightest window resets. */
  resetsAt?: number;
  expiresAt?: number;
}

type LimitWindow = HarnessLimitRow['windows'][number];

function bounds(harness: ProviderKind, model: ModelInfo, { pool }: LimitWindow) {
  if (harness === 'droid')
    return (droidModelPool(model) === 'core') === (pool !== null && pool !== STANDARD_POOL);
  if (pool === null) return true;
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');
  return pool
    .split(/\band\b|\bmodels\b/i)
    .map(plain)
    .some(
      (name) =>
        name !== '' && (plain(model.id).includes(name) || plain(model.displayName).includes(name)),
    );
}

/** Percent of the cycle still to run, or nothing when the clock cannot be read. */
function cycleLeft(window: LimitWindow, now: number) {
  const length = window.durationMs ?? WINDOW_LENGTH[window.window ?? ''];
  const reset = Date.parse(window.resets_at ?? '');
  if (!length || !Number.isFinite(reset) || reset <= now) return undefined;
  return { length, reset, percent: Math.min(100, (100 * (reset - now)) / length) };
}

export function readAllowance(row: HarnessLimitRow, model: ModelInfo, now: number): Allowance {
  const windows = row.windows.filter((window) => bounds(row.harness, model, window));
  // An allowance whose reset has passed is back, whatever its last reading said.
  const spent = windows.filter(
    ({ used_pct: used, resets_at: at }) => used >= 100 && !(at && Date.parse(at) <= now),
  );
  if (spent.length) {
    const resets = spent.map(({ resets_at: at }) => Date.parse(at ?? ''));
    const resetsAt = resets.every(Number.isFinite) ? Math.max(...resets) : undefined;
    const onCredits = 'afterStandard' in row && row.afterStandard === 'extra_usage';
    return {
      band: onCredits ? 'credits' : 'near-floor',
      spent: !onCredits,
      left: 0,
      priority: -PRIORITY_LIMIT,
      ...(resetsAt !== undefined && { resetsAt }),
    };
  }
  const unknown: Allowance = { band: 'unknown', spent: false, priority: 0 };
  if (!windows.length) return unknown;
  let left = 100;
  let resetsAt: number | undefined;
  let lasts = true;
  let weighted = 0;
  let cycles = 0;
  let expiresAt: number | undefined;
  for (const window of windows) {
    const remaining = 100 - window.used_pct;
    // A window nothing was spent from has not started, so it holds nothing back.
    if (remaining >= 100 && window.resets_at === null) continue;
    const cycle = cycleLeft(window, now);
    if (!cycle) return unknown;
    if (remaining < left || resetsAt === undefined) {
      left = Math.min(left, remaining);
      resetsAt = cycle.reset;
    }
    const elapsed = 100 - cycle.percent;
    const pace = window.used_pct === 0 ? 0 : window.used_pct / Math.max(elapsed, 0.01);
    const unused = remaining - pace * cycle.percent;
    if (unused < -FORECAST_SLACK) lasts = false;
    if (cycle.length > 24 * HOUR && cycle.reset - now <= 12 * HOUR && unused > 0)
      expiresAt = Math.min(expiresAt ?? Infinity, cycle.reset);
    weighted += (unused / Math.max(cycle.percent, 0.01)) * cycle.length;
    cycles += cycle.length;
  }
  const priority = cycles
    ? Math.max(-PRIORITY_LIMIT, Math.min(PRIORITY_LIMIT, weighted / cycles))
    : 0;
  return {
    band: left <= NEARLY_SPENT ? 'near-floor' : lasts ? 'room' : 'conserve',
    spent: false,
    left,
    priority,
    ...(expiresAt !== undefined && { expiresAt }),
    ...(resetsAt !== undefined && { resetsAt }),
  };
}

/** When an account's general allowance is back, else its next reset. */
export function limitReset(row: HarnessLimitRow): number | undefined {
  const windows = [
    { used: row.five_hour_used_pct, reset: row.five_hour_resets_at },
    { used: row.weekly_used_pct, reset: row.weekly_resets_at },
  ];
  const exhausted = windows.filter(({ used }) => used !== null && used >= 100);
  const resets = (exhausted.length ? exhausted : windows)
    .map(({ reset }) => Date.parse(reset ?? ''))
    .filter(Number.isFinite);
  if (exhausted.length) return resets.length === exhausted.length ? Math.max(...resets) : undefined;
  return resets.length ? Math.min(...resets) : undefined;
}

/** Keeps the lead's last allowance in its own login and model pool. */
export function reserveLeadAllowance(
  lead: ProjectLead,
  level: WorkLevel,
  offerings: readonly Offering[],
): Offering[] {
  const leadOffering = offerings.find(
    (offering) =>
      offering.harness === lead.provider && offering.model.id === lead.modelId && !offering.profile,
  );
  const leadFamily = lead.modelId?.match(/^(gemini|claude|gpt)/i)?.[1]?.toLowerCase();
  const reserved = (offering: Offering) => {
    if (offering.harness !== lead.provider || offering.allowance.band !== 'near-floor')
      return false;
    if (offering.profile) return false;
    if (
      offering.harness === 'droid' &&
      leadOffering &&
      droidModelPool(offering.model) !== droidModelPool(leadOffering.model)
    )
      return false;
    if (offering.harness === 'antigravity' && leadFamily) {
      const family = /^(gemini|claude|gpt)/i.exec(offering.model.id)?.[1]?.toLowerCase();
      if ((leadFamily === 'gemini') !== (family === 'gemini')) return false;
    }
    return !(level === 'low' && offering.allowance.expiresAt !== undefined);
  };
  return offerings.map((offering) =>
    reserved(offering)
      ? { ...offering, allowance: { ...offering.allowance, spent: true } }
      : offering,
  );
}
