import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ProviderKind, ProviderStatus } from '@droidex/protocol';

import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { DispatchDesk } from './DispatchDesk.js';
import { routeWork, STARTING_SETTINGS, type Offering } from './dispatchRouting.js';
import { DispatchSettingsFile } from './dispatchSettings.js';
import type { ProjectService } from './ProjectService.js';

const offered = (harness: ProviderKind, ...ids: string[]): Offering[] =>
  ids.map((id) => ({
    harness,
    model: { id, displayName: id, isCustom: false },
    isDefault: false,
    allowance: { band: 'room', spent: false, left: 60, priority: 0 },
  }));

// What each CLI listed on 1 January 2027.
const reported = [
  ...offered('codex', 'gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra'),
  ...offered('codex', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'),
  ...offered('claude', 'claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6'),
  ...offered('claude', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-haiku-4-5-20251001'),
  ...offered('antigravity', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'),
  ...offered('antigravity', 'gemini-helium', 'gemini-pro-orchestrator', 'claude-opus-5-5'),
];

async function settingsFile(t: TestContext, saved?: unknown) {
  const folder = await mkdtemp(join(tmpdir(), 'dispatch-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'dispatch.json');
  if (saved !== undefined) await writeFile(path, JSON.stringify(saved));
  return { path, file: new DispatchSettingsFile(path) };
}

test('the starting levels run the newest version of each model a harness reports', async (t) => {
  // Saved before the starting models moved on; the levels in it are not the user's.
  const levels = { premium: [], high: ['claude/claude-opus-5-5'], medium: [], low: [] };
  const { file } = await settingsFile(t, { own: false, review: true, levels });
  const now = await file.read(reported);
  assert.equal(now.review, true);
  assert.deepEqual(now.levels, STARTING_SETTINGS.levels);

  const later = await file.read([...reported, ...offered('claude', 'claude-opus-5-7')]);
  assert.deepEqual(later.levels.high, [
    'codex/gpt-6.2-sol',
    'claude/claude-opus-5-7',
    'antigravity/gemini-4-carbon',
    'antigravity/claude-opus-5-5',
  ]);
  // An older CLI still has a model at each level.
  const older = await file.read(offered('claude', 'claude-opus-5-5', 'claude-opus-5'));
  assert.ok(older.levels.high.includes('claude/claude-opus-5-5'));
});

test('a new version joins the one before it, and what the user took out stays out', async (t) => {
  const { file, path } = await settingsFile(t);
  file.offered = () => Promise.resolve(reported);
  // Opus moved down, Sonnet and Terra taken out, the older Astra chosen over the newest.
  const mine = {
    premium: ['codex/gpt-6.2-astra'],
    high: ['codex/gpt-6.2-sol'],
    medium: ['claude/claude-opus-5-6'],
    low: [],
  };
  assert.deepEqual((await file.save({ levels: mine })).levels, mine);

  const newer = [
    ...reported,
    ...offered('claude', 'claude-opus-5-7', 'claude-sonnet-5-7'),
    ...offered('codex', 'gpt-6.2-terra'),
  ];
  file.offered = () => Promise.resolve(newer);
  const joined = { ...mine, medium: [...mine.medium, 'claude/claude-opus-5-7'] };
  assert.deepEqual((await file.read()).levels, joined);
  // Switching the review step keeps what the user has seen.
  assert.deepEqual((await file.save({ review: true })).levels, joined);

  assert.deepEqual((await file.save({ levels: mine })).levels, mine);
  assert.deepEqual((await new DispatchSettingsFile(path).read(newer)).levels, mine);
  assert.deepEqual((await file.save({ levels: null })).own, false);
});

test('levels saved before new versions were tracked open as they are, and a broken file says so', async (t) => {
  const saved = {
    own: true,
    review: false,
    levels: { ...STARTING_SETTINGS.levels, high: ['claude/claude-opus-5-5'], low: [] },
  };
  const { file, path } = await settingsFile(t, saved);
  assert.deepEqual(await file.read(reported), saved);
  await file.save({ review: true });
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { ...saved, review: true });

  await writeFile(path, '{');
  await assert.rejects(file.read(reported), /could not be read/);
});

test('a harness that is missing or signed out, or a model it cannot run, takes no work', async (t) => {
  const { file } = await settingsFile(t);
  const status = (provider: ProviderKind, readiness: ProviderStatus['readiness']) => ({
    provider,
    readiness,
    models: reported
      .filter(({ harness }) => harness === provider)
      .map(({ model }) => ({
        ...model,
        ...(model.id === 'gemini-4-carbon' && { unavailableReason: 'Not on this plan' }),
      })),
  });
  const row = (harness: ProviderKind, signedIn: boolean) =>
    ({ harness, signed_in: signedIn, windows: [] }) as unknown as HarnessLimitRow;
  const desk = new DispatchDesk({
    projects: { dispatch: file, onChange: () => () => undefined } as unknown as ProjectService,
    limits: () => ({
      read: () =>
        Promise.resolve({
          harnesses: [row('claude', false), row('codex', true), row('antigravity', true)],
        }),
    }),
    catalog: () =>
      Promise.resolve([
        status('claude', 'ready'),
        status('codex', 'missing'),
        status('antigravity', 'ready'),
      ]),
    whenChecked: () => Promise.resolve(),
    altCatalog: () => Promise.reject(new Error('No other login.')),
    failed: () => undefined,
  });
  t.after(() => {
    desk.close();
  });
  const offerings = await desk.offerings();
  assert.deepEqual([...new Set(offerings.map(({ harness }) => harness))], ['antigravity']);
  const settings = await file.read();
  const picked = routeWork({ shape: { kind: 'plan' }, settings, offerings });
  assert.equal(picked.chosen?.model.id, 'claude-opus-5-5');
});
