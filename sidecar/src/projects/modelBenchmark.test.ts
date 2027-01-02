import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import test from 'node:test';

import {
  comparableBenchmark,
  deriveWorkerDifficulty,
  EMPTY_DIFFICULTY,
  formatBenchmarkDuration,
  mergeMistakes,
  modelBenchmarkArtifactId,
  parseMayTouch,
  parseModelBenchmarkLedger,
  renderModelBenchmarkMarkdown,
  sanitizeBenchmarkText,
  upsertBenchmarkEntry,
  type ModelBenchmarkEntry,
  type ModelBenchmarkLedger,
} from './modelBenchmark.js';

function sampleEntry(overrides: Partial<ModelBenchmarkEntry> = {}): ModelBenchmarkEntry {
  return {
    runKey: 'worker:T1:W1',
    lastSettlementKey: 'assign-1:success',
    role: 'worker',
    taskId: 'T1',
    workerId: 'W1',
    taskTitle: 'Add auth tests',
    workKind: 'implement',
    difficulty: { scope: 1, crossProcess: 0, unknown: 2, risk: 1 },
    agent: 'codex',
    model: 'gpt-6.2-sol',
    effort: 'xhigh',
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_015_000,
    waitMs: 2_500,
    activeMs: 12_500,
    outcome: 'success',
    reworkCount: 0,
    mistakes: [],
    ...overrides,
  };
}

test('deriveWorkerDifficulty scores all 4 axes accurately and leaves unavailable axes null', () => {
  // Completely missing sources -> every axis stays null, never fabricated.
  assert.deepEqual(deriveWorkerDifficulty({}), EMPTY_DIFFICULTY);

  // Explicit scores override structural derivation; unspecified axes stay derived or null.
  assert.deepEqual(
    deriveWorkerDifficulty({
      explicit: { scope: 2, cross_process: 3, unknown: 1, risk: 0 },
    }),
    { scope: 2, crossProcess: 3, unknown: 1, risk: 0 },
  );
  assert.deepEqual(
    deriveWorkerDifficulty({
      explicit: { scope: 1 },
    }),
    { scope: 1, crossProcess: null, unknown: null, risk: null },
  );

  assert.equal(deriveWorkerDifficulty({ kind: 'chore' }).risk, null);

  // Single exact file chore without wildcards or risk modifiers -> all 0.
  assert.deepEqual(
    deriveWorkerDifficulty({
      mayTouch: ['CHANGELOG.md'],
      kind: 'chore',
      assumptions: [],
      dependsOn: [],
    }),
    { scope: 0, crossProcess: 0, unknown: 0, risk: 0 },
  );

  // Multi-surface cross-process change touching protocol + renderer + sidecar with assumptions & gate -> 3/3/3/3.
  assert.deepEqual(
    deriveWorkerDifficulty({
      mayTouch: ['packages/protocol/src/**', 'sidecar/src/projects/**', 'src/features/projects/**'],
      kind: 'implement',
      assumptions: ['Assumption A', 'Assumption B'],
      hadGate: true,
    }),
    { scope: 3, crossProcess: 3, unknown: 3, risk: 3 },
  );

  // Grounded implement on a finished basis with no open assumptions has lower unknown score.
  assert.deepEqual(
    deriveWorkerDifficulty({
      mayTouch: ['sidecar/src/projects/modelBenchmark.ts'],
      kind: 'implement',
      basis: 'T1',
      assumptions: [],
    }),
    { scope: 0, crossProcess: 0, unknown: 0, risk: 1 },
  );

  // Redo raises unknown score by 1.
  assert.deepEqual(
    deriveWorkerDifficulty({
      mayTouch: ['sidecar/src/projects/**'],
      kind: 'fix',
      basis: 'T1',
      assumptions: [],
      isRedo: true,
    }),
    { scope: 1, crossProcess: 0, unknown: 1, risk: 1 },
  );
});

test('parseMayTouch parses brief globs and ignores none', () => {
  assert.deepEqual(parseMayTouch('none'), []);
  assert.deepEqual(parseMayTouch(''), []);
  assert.deepEqual(parseMayTouch('- docs/**\n- sidecar/src/**'), ['docs/**', 'sidecar/src/**']);
});

test('sanitizeBenchmarkText redacts secrets, paths, emails, hosts, and table separators', () => {
  const home = homedir();
  const syntheticUserPath = ['', 'Users', 'exampleperson', 'private', 'key.pem'].join('/');
  const syntheticTailnet = ['devbox', 'tail9999', 'ts', 'net'].join('.');
  const raw = [
    `Failed at ${home}/secret-repo/config.ts and ${syntheticUserPath}`,
    'api_key=sk-secret1234567890abcd',
    'token=ghp_1234567890abcdef1234',
    'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345',
    `contact alice@company.example on ${syntheticTailnet} | extra`,
    'C:\\Users\\Alice\\Documents\\secret.txt',
  ].join('\n');

  const cleaned = sanitizeBenchmarkText(raw, 400);
  assert.ok(cleaned);
  assert.doesNotMatch(
    cleaned,
    /secret-repo|exampleperson|sk-secret|ghp_|eyJhbGci|alice@company|tail9999|C:\\Users\\Alice/i,
  );
  assert.ok(!cleaned.includes(home));
  assert.ok(!cleaned.includes('|'));
  assert.ok(!cleaned.includes('\n'));
  assert.match(cleaned, /\[path\]/);
  assert.match(cleaned, /\[redacted\]/);
  assert.match(cleaned, /\[email\]/);
  assert.match(cleaned, /\[host\]/);
});

test('upsertBenchmarkEntry deduplicates replays and updates reworked runs in place', () => {
  const empty: ModelBenchmarkLedger = {
    version: 1,
    projectId: 'proj-1',
    projectTitle: 'Release',
    updatedAt: 1000,
    entries: [],
  };

  const first = sampleEntry();
  const added = upsertBenchmarkEntry(empty, first, 2000);
  assert.equal(added.changed, true);
  assert.equal(added.ledger.entries.length, 1);

  // Exact same settlement replayed -> strict no-op.
  const replayed = upsertBenchmarkEntry(added.ledger, sampleEntry(), 3000);
  assert.equal(replayed.changed, false);
  assert.equal(replayed.ledger, added.ledger);
  assert.equal(replayed.ledger.entries.length, 1);

  // Rework on the same runKey with new settlement key -> updates the single row in place.
  const reworked = upsertBenchmarkEntry(
    added.ledger,
    sampleEntry({
      lastSettlementKey: 'assign-2:success',
      startedAt: 1_700_000_005_000,
      endedAt: 1_700_000_040_000,
      activeMs: 25_000,
      reworkCount: 1,
      mistakes: ['Codex crashed'],
    }),
    4000,
  );
  assert.equal(reworked.changed, true);
  assert.equal(reworked.ledger.entries.length, 1);
  // Preserves earliest startedAt and accumulates rework/mistakes.
  assert.equal(reworked.ledger.entries[0].startedAt, 1_700_000_000_000);
  assert.equal(reworked.ledger.entries[0].endedAt, 1_700_000_040_000);
  assert.equal(reworked.ledger.entries[0].reworkCount, 1);
  assert.deepEqual(reworked.ledger.entries[0].mistakes, ['Codex crashed']);

  // Mistakes merge deduplicates case-insensitively and redacts secrets.
  assert.deepEqual(
    mergeMistakes(['Codex crashed'], ['codex crashed', 'Auth failed api_key=sk-1234567890']),
    ['Codex crashed', 'Auth failed api_key=[redacted]'],
  );
});

test('renderModelBenchmarkMarkdown renders missing fields distinctly from zero', () => {
  const ledger: ModelBenchmarkLedger = {
    version: 1,
    projectId: 'proj-1',
    projectTitle: 'Release',
    updatedAt: 1_700_000_050_000,
    entries: [
      sampleEntry(),
      sampleEntry({
        runKey: 'lead:lead-1:turn-1',
        lastSettlementKey: 'lead:lead-1:turn-1:attempt-0:success',
        role: 'lead',
        taskId: null,
        workerId: null,
        taskTitle: 'Lead · wake (report)',
        workKind: 'report',
        difficulty: { ...EMPTY_DIFFICULTY },
        agent: 'claude',
        model: null,
        effort: null,
        startedAt: null,
        endedAt: 1_700_000_020_000,
        waitMs: null,
        activeMs: null,
        outcome: 'success',
        reworkCount: 0,
        mistakes: [],
      }),
    ],
  };

  const markdown = renderModelBenchmarkMarkdown(ledger);
  assert.match(markdown, /^# Model Performance Benchmark/);
  assert.match(markdown, /## Summary/);
  assert.match(markdown, /## Runs/);
  assert.ok(
    markdown.includes(
      '| worker | T1 · Add auth tests (W1) | 1 | 0 | 2 | 1 | codex | gpt-6.2-sol | xhigh | 2023-11-14T22:13:20.000Z | 2023-11-14T22:13:35.000Z | 2.5s | 12.5s | success | 0 | — |',
    ),
  );
  // Missing values are distinct from genuine zero scores and counts.
  assert.ok(
    markdown.includes(
      '| lead | Lead · wake (report) | — | — | — | — | claude | — | — | — | 2023-11-14T22:13:40.000Z | — | — | success | 0 | — |',
    ),
  );
  assert.doesNotMatch(markdown, /\bnull\b|\bundefined\b/);

  // Round-trip ledger JSON parser validates cleanly.
  assert.deepEqual(parseModelBenchmarkLedger(JSON.stringify(ledger)), ledger);
  assert.equal(parseModelBenchmarkLedger('{invalid'), undefined);
  assert.equal(modelBenchmarkArtifactId('proj-1'), 'model-benchmark-proj-1');
  assert.equal(formatBenchmarkDuration(0), '0ms');
  assert.equal(formatBenchmarkDuration(450), '450ms');
  assert.equal(formatBenchmarkDuration(12_500), '12.5s');
  assert.equal(formatBenchmarkDuration(125_000), '2m 5s');
  assert.equal(formatBenchmarkDuration(null), '');
});

test('only records tied to the current route can establish a comparable level', () => {
  const entry = sampleEntry();
  const route = {
    kind: 'implement' as const,
    level: 'medium' as const,
    levelBy: 'kind' as const,
    levelWhy: 'Normal',
    model: 'Sol',
    modelBy: 'level' as const,
    modelWhy: 'Room',
    others: [],
    unplaced: 0,
    at: 1_699_999_999_999,
  };
  const comparable = (run: ModelBenchmarkEntry, current = route) =>
    comparableBenchmark(run, current, 'implement', 'medium', 'codex', 'gpt-6.2-sol');
  assert.equal(comparable(entry), true);
  assert.equal(comparable(sampleEntry({ workKind: 'fix' })), false);
  assert.equal(comparable(sampleEntry({ reworkCount: 1 })), false);
  assert.equal(comparable(sampleEntry({ reworkCount: 1, qualityReworkCount: 1 })), true);
  assert.equal(comparable(sampleEntry({ startedAt: null })), false);
  assert.equal(comparable(entry, { ...route, at: 1_700_000_000_001 }), false);
  const reassigned = { ...route, assignmentId: 'current' };
  assert.equal(comparable(entry, reassigned), false);
  assert.equal(
    comparable(sampleEntry({ lastSettlementKey: 'current:success', startedAt: null }), reassigned),
    true,
  );
  assert.equal(
    comparable(
      sampleEntry({ lastSettlementKey: 'previous:success', startedAt: route.at + 1 }),
      reassigned,
    ),
    false,
  );
  assert.equal(
    comparableBenchmark(
      entry,
      { ...route, modelBy: 'unplaced' },
      'implement',
      'medium',
      'codex',
      'gpt-6.2-sol',
    ),
    false,
  );
  const legacyLedger = parseModelBenchmarkLedger(
    JSON.stringify({
      version: 1,
      projectId: 'p',
      projectTitle: 'Synthetic',
      updatedAt: 1,
      entries: [entry, sampleEntry({ runKey: 'old-rework', reworkCount: 1 })],
    }),
  );
  assert.ok(legacyLedger);
  assert.equal(comparable(legacyLedger.entries[0]), true);
  assert.equal(comparable(legacyLedger.entries[1]), false);
  // An automatic handover replaces the route: only a new run can use its level.
  const handoverRoute = { ...route, at: 1_700_000_000_001, level: 'high' as const };
  const handedOver = sampleEntry({ model: 'other', startedAt: 1_700_000_000_002 });
  assert.equal(
    comparableBenchmark(entry, handoverRoute, 'implement', 'high', 'codex', 'gpt-6.2-sol'),
    false,
  );
  assert.equal(
    comparableBenchmark(handedOver, handoverRoute, 'implement', 'high', 'codex', 'other'),
    true,
  );

  assert.equal(
    comparableBenchmark(
      entry,
      { ...route, level: 'high' },
      'implement',
      'medium',
      'codex',
      'gpt-6.2-sol',
    ),
    false,
  );
  assert.equal(
    comparableBenchmark(
      entry,
      { ...route, modelBy: 'moved' },
      'implement',
      'medium',
      'codex',
      'gpt-6.2-sol',
    ),
    false,
  );
});
