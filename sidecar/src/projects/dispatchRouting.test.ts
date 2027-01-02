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

test('hard work starts on demand, then falls back without changing an explicit request', () => {
  const strongSpent = everyModel.map((entry) =>
    entry.model.id === 'strong' ? { ...entry, allowance: spentUntil(now + HOUR) } : entry,
  );
  const route = (shape: Parameters<typeof levelFor>[0], offerings = strongSpent) =>
    routeWork({ shape, settings, offerings });
  assert.equal(picked(route({ kind: 'plan' })), 'claude/top');

  const alsoMiddle = strongSpent.map((entry) =>
    ['middle', 'top'].includes(entry.model.id)
      ? { ...entry, allowance: spentUntil(now + 2 * HOUR) }
      : entry,
  );
  const stopped = route({ kind: 'plan' }, alsoMiddle);
  assert.ok(!stopped.chosen);
  assert.equal(stopped.cause, 'spent');
  assert.equal(stopped.spent?.resetsAt, now + HOUR);
  assert.deepEqual(
    stopped.room.map((entry) => entry.model.id),
    ['small'],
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

test('a reserved lead allowance and a spent allowance have different reasons', () => {
  const reset = now + HOUR;
  const route = (left: number) =>
    routeWork({
      shape: { kind: 'operation' },
      settings: { own: true, levels: { ...levels, medium: ['claude/small', 'codex/middle'] } },
      offerings: [
        offering('claude/small', { ...spentUntil(reset), left }),
        offering('codex/middle'),
      ],
    });
  const reserved = route(7);
  const spent = route(0);
  assert.equal(picked(reserved), 'codex/middle');
  assert.equal(picked(spent), 'codex/middle');
  assert.ok(reserved.chosen && spent.chosen);
  assert.match(
    reserved.route.others[0]?.why ?? '',
    /7% of Claude Code left, kept for the lead, resets/,
  );
  assert.match(spent.route.others[0]?.why ?? '', /Claude Code allowance spent, resets/);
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
  assert.equal(levelEffort('low', offers('low', 'medium', 'high')), 'low');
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
  assert.equal(read([window(90, 12, { window: 'weekly' })]).band, 'near-floor');
  assert.equal(read([window(89, 12, { window: 'weekly' })]).band, 'room');
  assert.equal(read([window(90, 12, { window: 'weekly' })]).expiresAt, now + 12 * HOUR);
  assert.equal(read([window(90, 12.01, { window: 'weekly' })]).expiresAt, undefined);
  assert.equal(read([window(90, 1)]).expiresAt, undefined);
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

  const antigravity = [
    window(100, 1, { pool: 'Gemini Models' }),
    window(0, null, { pool: 'Claude and GPT models', window: 'weekly' }),
  ];
  const readAntigravity = (id: string) =>
    readAllowance(
      { harness: 'antigravity', windows: antigravity } as HarnessLimitRow,
      model(id),
      now,
    );
  assert.equal(readAntigravity('gemini-4-neon').spent, true);
  assert.equal(readAntigravity('claude-sonnet-5-5').spent, false);
  assert.equal(readAntigravity('claude-sonnet-5-5').left, 100);
});

test('the recorded allowance snapshot routes each level as planned', () => {
  const at = Date.parse('2027-01-02T13:43:00+09:00');
  const window = (
    pool: string | null,
    window: string,
    used_pct: number,
    resets_at: string | null,
  ) => ({ pool, window, used_pct, resets_at });
  const make = (claude: number, codex: number, gemini: number, when = at) => {
    const rows = {
      claude: [window(null, 'weekly', claude, '2027-01-02T20:00:00+09:00')],
      codex: [window(null, 'weekly', codex, '2027-01-08T12:10:00+09:00')],
      antigravity: [
        window('Gemini Models', 'weekly', 26, '2027-01-03T11:59:09+09:00'),
        window(
          'Gemini Models',
          'five_hour',
          gemini,
          gemini === 0 ? null : '2027-01-02T15:38:04+09:00',
        ),
        window('Claude and GPT models', 'weekly', 0, null),
      ],
    };
    return Object.entries(STARTING_SETTINGS.levels)
      .flatMap(([, keys]) =>
        keys.map((key) => {
          const original = offering(key);
          const supportedReasoningEfforts: NonNullable<ModelInfo['supportedReasoningEfforts']> =
            original.harness === 'antigravity' && original.model.id.startsWith('claude')
              ? ['low', 'medium', 'high']
              : ['low', 'medium', 'high', 'xhigh'];
          const entry = { ...original, model: { ...original.model, supportedReasoningEfforts } };
          const windows = rows[entry.harness as keyof typeof rows];
          return windows
            ? {
                ...entry,
                allowance: readAllowance(
                  { harness: entry.harness, windows } as HarnessLimitRow,
                  entry.model,
                  when,
                ),
              }
            : entry;
        }),
      )
      .filter((entry) => entry.harness !== 'grok');
  };
  const route = (offerings: Offering[], kind: 'chore' | 'operation' | 'plan') =>
    picked(routeWork({ shape: { kind }, settings: STARTING_SETTINGS, offerings }));
  const cases = [
    [
      93,
      68,
      100,
      'claude/claude-sonnet-5-6',
      'antigravity/claude-sonnet-5-5',
      'codex/gpt-6.3-astra',
    ],
    [
      100,
      68,
      100,
      'antigravity/claude-sonnet-5-5',
      'antigravity/claude-sonnet-5-5',
      'codex/gpt-6.3-astra',
    ],
    [
      93,
      91,
      100,
      'claude/claude-sonnet-5-6',
      'antigravity/claude-sonnet-5-5',
      'antigravity/claude-opus-5-5',
    ],
    [
      100,
      100,
      100,
      'antigravity/claude-sonnet-5-5',
      'antigravity/claude-sonnet-5-5',
      'antigravity/claude-opus-5-5',
    ],
  ] as const;
  for (const [claude, codex, gemini, simple, normal, hard] of cases) {
    const all = make(claude, codex, gemini);
    const reserved = all.map((entry) =>
      entry.harness === 'claude' && entry.allowance.band === 'near-floor'
        ? { ...entry, allowance: { ...entry.allowance, spent: true } }
        : entry,
    );
    assert.deepEqual(
      [route(all, 'chore'), route(reserved, 'operation'), route(reserved, 'plan')],
      [simple, normal, hard],
    );
    for (const [offers, kind, expected] of [
      [all, 'chore', 'low'],
      [reserved, 'operation', 'medium'],
      [reserved, 'plan', hard.startsWith('antigravity/') ? 'high' : 'xhigh'],
    ] as const) {
      const result = routeWork({ shape: { kind }, settings: STARTING_SETTINGS, offerings: offers });
      assert.equal(result.chosen && levelEffort(result.level, result.chosen.model), expected);
    }
  }
  const recovered = make(93, 68, 0, Date.parse('2027-01-02T15:39:00+09:00'));
  const recoveredReserved = recovered.filter((entry) => entry.harness !== 'claude');
  assert.deepEqual(
    [
      route(recovered, 'chore'),
      route(recoveredReserved, 'operation'),
      route(recoveredReserved, 'plan'),
    ],
    ['claude/claude-sonnet-5-6', 'antigravity/gemini-4-neon', 'codex/gpt-6.3-astra'],
  );
  for (const [offers, kind, expected] of [
    [recovered, 'chore', 'low'],
    [recoveredReserved, 'operation', 'medium'],
    [recoveredReserved, 'plan', 'xhigh'],
  ] as const) {
    const result = routeWork({ shape: { kind }, settings: STARTING_SETTINGS, offerings: offers });
    assert.equal(result.chosen && levelEffort(result.level, result.chosen.model), expected);
  }
  const review = routeWork({
    shape: { kind: 'review' },
    settings: STARTING_SETTINGS,
    offerings: make(93, 68, 100).filter((entry) => entry.harness !== 'claude'),
    refuse: (entry) => (entry.harness === 'codex' ? 'builder' : undefined),
  });
  assert.equal(picked(review), 'antigravity/claude-opus-5-5');
  assert.equal(review.chosen && levelEffort(review.level, review.chosen.model), 'high');
});

test('performance changes routing only with enough comparable records and room', () => {
  const options = [offering('claude/a', { priority: 10 }), offering('codex/b')];
  const own = {
    own: true,
    levels: { premium: [], high: [], medium: ['claude/a', 'codex/b'], low: [] },
  };
  const run = (
    a: { total: number; success: number },
    b: { total: number; success: number },
    entries = options,
  ) =>
    routeWork({
      shape: { kind: 'implement', basis: 'T1' },
      settings: own,
      offerings: entries,
      performance: (item) => (item.harness === 'claude' ? a : b),
    });
  assert.equal(picked(run({ total: 9, success: 0 }, { total: 10, success: 10 })), 'claude/a');
  assert.equal(picked(run({ total: 10, success: 0 }, { total: 9, success: 9 })), 'claude/a');
  assert.equal(picked(run({ total: 100, success: 50 }, { total: 100, success: 69 })), 'claude/a');
  const qualified = run({ total: 10, success: 5 }, { total: 10, success: 7 });
  assert.equal(picked(qualified), 'codex/b');
  assert.ok(
    qualified.chosen &&
      qualified.route.modelWhy.includes('7/10') &&
      qualified.route.modelWhy.includes('5/10'),
  );
  assert.equal(
    picked(
      run({ total: 10, success: 5 }, { total: 10, success: 7 }, [
        options[0],
        offering('codex/b', { band: 'conserve' }),
      ]),
    ),
    'claude/a',
  );
});

test('performance never overrides a named model or ranks reviews', () => {
  const offers = [offering('claude/a'), offering('codex/b')];
  const own = {
    own: true,
    levels: {
      premium: [],
      high: ['claude/a', 'codex/b'],
      medium: ['claude/a', 'codex/b'],
      low: [],
    },
  };
  let calls = 0;
  const performance = () => {
    calls += 1;
    return { total: 10, success: 10 };
  };
  routeWork({
    shape: { kind: 'implement', basis: 'T1' },
    settings: own,
    offerings: offers,
    named: { model: 'a' },
    performance,
  });
  routeWork({ shape: { kind: 'review' }, settings: own, offerings: offers, performance });
  assert.equal(calls, 0);
});
