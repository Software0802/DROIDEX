import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelInfo, ProviderKind } from '@droidex/protocol';

import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { readAllowance, type Allowance } from './dispatchQuota.js';
import {
  levelEffort,
  levelFor,
  roomFor,
  routeWork,
  STARTING_SETTINGS,
  type Offering,
} from './dispatchRouting.js';

const HOUR = 60 * 60_000;
const now = Date.parse('2027-01-01T12:00:00Z');
const model = (id: string): ModelInfo => ({ id, displayName: id, isCustom: false });
const room: Allowance = { band: 'room', spent: false, left: 60, priority: 0 };
const spentUntil = (resetsAt?: number): Allowance => ({
  band: 'near-floor',
  spent: true,
  left: 0,
  priority: -100,
  resetsAt,
});

function offering(key: string, allowance: Partial<Allowance> = {}): Offering {
  const [harness, id] = key.split('/') as [ProviderKind, string];
  return { harness, model: model(id), isDefault: false, allowance: { ...room, ...allowance } };
}

const levels = {
  premium: ['claude/top'],
  high: ['claude/strong', 'codex/strong'],
  medium: ['codex/middle'],
  low: ['claude/small'],
};
const settings = { own: true, levels };
const everyModel = Object.values(levels)
  .flat()
  .map((key) => offering(key));
const picked = (result: ReturnType<typeof routeWork>) =>
  result.chosen && `${result.chosen.harness}/${result.chosen.model.id}`;

test('the kind of work sets its level, and a finished basis lowers building and fixing', () => {
  const level = (shape: Parameters<typeof levelFor>[0]) => levelFor(shape).level;
  assert.deepEqual(
    (['plan', 'review', 'implement', 'operation', 'chore', 'retrieval', 'research'] as const).map(
      (kind) => level({ kind }),
    ),
    ['high', 'high', 'high', 'medium', 'low', 'low', 'high'],
  );
  assert.equal(level({ kind: 'fix', basis: 'T1' }), 'medium');
  assert.equal(level({ kind: 'plan', basis: 'T1' }), 'high');
  assert.equal(level({ kind: 'plan', level: 'low' }), 'low');
  // The strongest level is the user's to ask for, never the lead's judgment alone.
  assert.equal(level({ kind: 'chore', level: 'premium' }), 'low');
  assert.equal(level({ kind: 'chore', asked: true }), 'premium');
});

test('work falls to the next level, but never into On demand or away from what was asked', () => {
  const strongSpent = everyModel.map((entry) =>
    entry.model.id === 'strong' ? { ...entry, allowance: spentUntil(now + HOUR) } : entry,
  );
  const route = (shape: Parameters<typeof levelFor>[0], offerings = strongSpent) =>
    routeWork({ shape, settings, offerings });
  assert.equal(picked(route({ kind: 'plan' })), 'codex/middle');

  const alsoMiddle = strongSpent.map((entry) =>
    entry.model.id === 'middle' ? { ...entry, allowance: spentUntil(now + 2 * HOUR) } : entry,
  );
  const stopped = route({ kind: 'plan' }, alsoMiddle);
  assert.ok(!stopped.chosen);
  assert.equal(stopped.cause, 'spent');
  assert.equal(stopped.spent?.resetsAt, now + HOUR);
  assert.deepEqual(
    stopped.room.map((entry) => entry.model.id),
    ['top', 'small'],
  );

  const redo = route({ kind: 'plan', redo: { of: 'W1', count: 1, level: 'high' } });
  assert.ok(!redo.chosen);
  const none = routeWork({
    shape: { kind: 'plan', asked: true },
    settings: { own: true, levels: { ...levels, premium: [] } },
    offerings: everyModel,
  });
  assert.ok(!none.chosen);
  assert.equal(none.cause, 'none-placed');
});

test('a named model waits for its allowance and is never swapped', () => {
  const offerings = [offering('claude/strong', spentUntil(now + HOUR)), offering('codex/strong')];
  const named = { model: 'claude/strong' };
  const stopped = routeWork({ shape: { kind: 'chore' }, named, settings, offerings });
  assert.ok(!stopped.chosen);
  assert.equal(stopped.spent?.harness, 'claude');
  // It counts as its own level, so a redo of it never lands on something weaker.
  assert.equal(stopped.level, 'high');
  // One in no level can still be named, and one nobody can measure still serves.
  const off = offering('grok/off', { band: 'unknown', left: undefined });
  assert.equal(
    picked(
      routeWork({
        shape: { kind: 'chore' },
        named: { model: 'off' },
        settings,
        offerings: [...offerings, off],
      }),
    ),
    'grok/off',
  );
});

test('within a level the allowance band decides, then what would go unused, then the newer version', () => {
  const place = (...offerings: Offering[]) =>
    picked(
      routeWork({
        shape: { kind: 'chore' },
        settings: {
          own: true,
          levels: {
            ...levels,
            low: offerings.map((entry) => `${entry.harness}/${entry.model.id}`),
          },
        },
        offerings,
      }),
    );
  assert.equal(
    place(
      offering('claude/a', { band: 'conserve', priority: 9 }),
      offering('codex/b', { band: 'near-floor', priority: 50 }),
      offering('grok/c', { priority: -1 }),
    ),
    'grok/c',
  );
  assert.equal(
    place(offering('claude/a', { priority: 1 }), offering('codex/b', { priority: 2 })),
    'codex/b',
  );
  assert.equal(
    place(offering('claude/claude-opus-5-5'), offering('claude/claude-opus-5-10')),
    'claude/claude-opus-5-10',
  );
  const [first, second] = ['claude/a', 'codex/b'].map((key) =>
    offering(key, { band: 'unknown', left: undefined }),
  );
  const turn = routeWork({
    shape: { kind: 'chore' },
    settings: { own: true, levels: { ...levels, low: ['claude/a', 'codex/b'] } },
    offerings: [first, second],
    lastUsed: new Map([['claude/a', now]]),
  });
  assert.equal(picked(turn), 'codex/b');
});

test('levels the user never set fall back to what is signed in; levels they set do not', () => {
  const offerings = [offering('opencode/anything')];
  const shape = { kind: 'plan' } as const;
  assert.equal(
    picked(routeWork({ shape, settings: STARTING_SETTINGS, offerings })),
    'opencode/anything',
  );
  const kept = routeWork({ shape, settings, offerings });
  assert.ok(!kept.chosen);
  assert.equal(kept.cause, 'none-available');
});

test('room elsewhere starts with the nearest level and ends with models in none', () => {
  const offerings = [
    offering('grok/off', { priority: 90 }),
    ...everyModel,
    offering('claude/small', spentUntil()),
  ];
  assert.deepEqual(
    roomFor('high', levels, offerings).map(({ model: { id } }) => id),
    ['strong', 'strong', 'top', 'middle', 'small', 'off'],
  );
});

test('an effort is capped to what the model offers', () => {
  const offers = (...supportedReasoningEfforts: ModelInfo['supportedReasoningEfforts'] & object) =>
    ({ supportedReasoningEfforts }) as ModelInfo;
  assert.equal(levelEffort('high', offers('low', 'high', 'max')), 'high');
  assert.equal(levelEffort('low', offers('low', 'medium', 'high')), 'medium');
  assert.equal(levelEffort('high', undefined), undefined);
});

test('an allowance reads its windows, its pace and its resets', () => {
  type Window = HarnessLimitRow['windows'][number];
  const window = (used: number, inHours: number | null, extra: Partial<Window> = {}): Window => ({
    pool: null,
    window: 'five_hour',
    used_pct: used,
    resets_at: inHours === null ? null : new Date(now + inHours * HOUR).toISOString(),
    ...extra,
  });
  const read = (windows: Window[], id = 'claude-sonnet-5-5') =>
    readAllowance({ harness: 'claude', windows } as HarnessLimitRow, model(id), now);

  // Half the cycle gone: 20% used lasts, 70% used does not.
  assert.equal(read([window(20, 2.5)]).band, 'room');
  assert.equal(read([window(70, 2.5)]).band, 'conserve');
  assert.equal(read([window(92, 0.1)]).band, 'near-floor');
  assert.ok(read([window(20, 2.5)]).priority > read([window(40, 2.5)]).priority);

  assert.equal(read([window(100, 1)]).spent, true);
  assert.equal(read([window(100, null)]).resetsAt, undefined);
  // Its reset passed, so an old reading no longer holds work back.
  assert.deepEqual(
    [read([window(100, -1)]).spent, read([window(100, -1)]).band],
    [false, 'unknown'],
  );
  assert.equal(read([window(0, null)]).band, 'room');
  assert.equal(read([window(30, null)]).band, 'unknown');
  assert.equal(read([]).band, 'unknown');

  // One model's own window holds back only that model.
  const opusSpent = [window(20, 2.5), window(100, 50, { pool: 'Opus', window: 'weekly' })];
  assert.equal(read(opusSpent).spent, false);
  assert.equal(read(opusSpent, 'claude-opus-5-5').spent, true);
});
