import assert from 'node:assert/strict';
import test from 'node:test';
import type { AutomationRun } from '@droidex/protocol';
import {
  formatManualRunFailureMessage,
  formatManualRunStartedMessage,
  isManualRunSettled,
  resolvePendingManualRuns,
  trackManualRun,
} from './manualRunFollow';

function makeRun(
  overrides: Partial<AutomationRun> & { id: string; title?: string },
): AutomationRun {
  const { id, title = 'Daily review', ...rest } = overrides;
  return {
    id,
    automationId: `auto-${id}`,
    automation: {
      id: `auto-${id}`,
      title,
      prompt: 'Check status',
      target: { kind: 'new-session' },
      files: [],
      workspaceCwd: null,
      executionMode: 'local',
      timezone: 'UTC',
      modelId: 'default-model',
      reasoningEffort: 'high',
      autonomy: 'low',
    },
    scheduledAt: 1_000,
    requestedAt: 1_000,
    trigger: 'manual',
    status: 'queued',
    startedAt: null,
    finishedAt: null,
    clientRef: null,
    appSessionId: null,
    resolvedCwd: null,
    error: null,
    effectiveModelId: null,
    effectiveReasoningEffort: null,
    selectionVerified: null,
    ...rest,
  };
}

test('keeps queued and starting runs pending until appSessionId or terminal status arrives', () => {
  const pending = [{ runId: 'run-1', fallbackTitle: 'Daily review' }];
  const queued = makeRun({ id: 'run-1', status: 'queued', appSessionId: null });
  const starting = makeRun({ id: 'run-1', status: 'starting', appSessionId: null });

  assert.equal(isManualRunSettled(undefined), false);
  assert.equal(isManualRunSettled(queued), false);
  assert.equal(isManualRunSettled(starting), false);

  const missingResult = resolvePendingManualRuns(pending, [], {
    editorOpen: true,
    settledRunIds: new Set(),
  });
  assert.equal(missingResult.remaining, pending);
  assert.deepEqual(missingResult.outcomes, []);

  const queuedResult = resolvePendingManualRuns(pending, [queued], {
    editorOpen: true,
    settledRunIds: new Set(),
  });
  assert.equal(queuedResult.remaining, pending);
  assert.deepEqual(queuedResult.outcomes, []);
});

test('notifies with an Open toast instead of navigating when the editor is open', () => {
  const pending = [{ runId: 'run-1', fallbackTitle: 'Fallback title' }];
  const running = makeRun({
    id: 'run-1',
    title: 'Daily review',
    status: 'running',
    appSessionId: 'session-1',
  });

  const result = resolvePendingManualRuns(pending, [running], {
    editorOpen: true,
    settledRunIds: new Set(),
  });

  assert.deepEqual(result.remaining, []);
  assert.deepEqual(result.settledRunIds, ['run-1']);
  assert.deepEqual(result.outcomes, [
    {
      kind: 'notify-ready',
      runId: 'run-1',
      appSessionId: 'session-1',
      message: 'Started Daily review',
    },
  ]);
});

test('auto-opens the session when no editor is open', () => {
  const pending = [{ runId: 'run-1', fallbackTitle: 'Daily review' }];
  const running = makeRun({
    id: 'run-1',
    status: 'running',
    appSessionId: 'session-1',
  });

  const result = resolvePendingManualRuns(pending, [running], {
    editorOpen: false,
    settledRunIds: new Set(),
  });

  assert.deepEqual(result.remaining, []);
  assert.deepEqual(result.settledRunIds, ['run-1']);
  assert.deepEqual(result.outcomes, [
    {
      kind: 'open',
      runId: 'run-1',
      appSessionId: 'session-1',
    },
  ]);
});

test('tracks multiple queued runs independently without dropping earlier notifications', () => {
  const settled = new Set<string>();
  let pending = trackManualRun([], { runId: 'run-a', fallbackTitle: 'Alpha' }, settled);
  pending = trackManualRun(pending, { runId: 'run-b', fallbackTitle: 'Beta' }, settled);

  const firstPass = resolvePendingManualRuns(
    pending,
    [
      makeRun({ id: 'run-a', title: 'Alpha', status: 'running', appSessionId: 'sess-a' }),
      makeRun({ id: 'run-b', title: 'Beta', status: 'queued', appSessionId: null }),
    ],
    { editorOpen: true, settledRunIds: settled },
  );

  assert.deepEqual(firstPass.remaining, [{ runId: 'run-b', fallbackTitle: 'Beta' }]);
  assert.deepEqual(firstPass.settledRunIds, ['run-a']);
  assert.deepEqual(firstPass.outcomes, [
    { kind: 'notify-ready', runId: 'run-a', appSessionId: 'sess-a', message: 'Started Alpha' },
  ]);

  for (const id of firstPass.settledRunIds) settled.add(id);

  const secondPass = resolvePendingManualRuns(
    firstPass.remaining,
    [
      makeRun({ id: 'run-a', title: 'Alpha', status: 'running', appSessionId: 'sess-a' }),
      makeRun({ id: 'run-b', title: 'Beta', status: 'running', appSessionId: 'sess-b' }),
    ],
    { editorOpen: true, settledRunIds: settled },
  );

  assert.deepEqual(secondPass.remaining, []);
  assert.deepEqual(secondPass.settledRunIds, ['run-b']);
  assert.deepEqual(secondPass.outcomes, [
    { kind: 'notify-ready', runId: 'run-b', appSessionId: 'sess-b', message: 'Started Beta' },
  ]);
});

test('never navigates twice when two manual runs become ready in the same snapshot while idle', () => {
  const pending = [
    { runId: 'run-a', fallbackTitle: 'Alpha' },
    { runId: 'run-b', fallbackTitle: 'Beta' },
  ];

  const result = resolvePendingManualRuns(
    pending,
    [
      makeRun({ id: 'run-a', title: 'Alpha', status: 'running', appSessionId: 'sess-a' }),
      makeRun({ id: 'run-b', title: 'Beta', status: 'running', appSessionId: 'sess-b' }),
    ],
    { editorOpen: false, settledRunIds: new Set() },
  );

  assert.deepEqual(result.remaining, []);
  assert.deepEqual(result.outcomes, [
    { kind: 'open', runId: 'run-a', appSessionId: 'sess-a' },
    { kind: 'notify-ready', runId: 'run-b', appSessionId: 'sess-b', message: 'Started Beta' },
  ]);
});

test('reports failed runs as errors even if appSessionId was already recorded', () => {
  const pending = [
    { runId: 'run-a', fallbackTitle: 'Alpha' },
    { runId: 'run-b', fallbackTitle: 'Beta' },
  ];

  const result = resolvePendingManualRuns(
    pending,
    [
      makeRun({
        id: 'run-a',
        title: 'Alpha',
        status: 'failed',
        appSessionId: 'sess-failed',
        error: 'Model unavailable.',
      }),
      makeRun({
        id: 'run-b',
        title: 'Beta',
        status: 'failed',
        appSessionId: null,
        error: null,
      }),
    ],
    { editorOpen: true, settledRunIds: new Set() },
  );

  assert.deepEqual(result.remaining, []);
  assert.deepEqual(result.outcomes, [
    { kind: 'error', runId: 'run-a', message: 'Model unavailable.' },
    { kind: 'error', runId: 'run-b', message: 'Could not start Beta.' },
  ]);
});

test('ignores duplicate run ids while pending and after settlement', () => {
  const settled = new Set<string>(['run-done']);
  const initial = trackManualRun([], { runId: 'run-1', fallbackTitle: 'Alpha' }, settled);
  const duplicatePending = trackManualRun(
    initial,
    { runId: 'run-1', fallbackTitle: 'Alpha' },
    settled,
  );
  const duplicateSettled = trackManualRun(
    initial,
    { runId: 'run-done', fallbackTitle: 'Done' },
    settled,
  );

  assert.equal(duplicatePending, initial);
  assert.equal(duplicateSettled, initial);

  const recheck = resolvePendingManualRuns(
    [{ runId: 'run-done', fallbackTitle: 'Done' }],
    [makeRun({ id: 'run-done', status: 'running', appSessionId: 'sess-done' })],
    { editorOpen: true, settledRunIds: settled },
  );
  assert.deepEqual(recheck.remaining, []);
  assert.deepEqual(recheck.outcomes, []);
});

test('formats messages cleanly when automation titles are empty or end with periods', () => {
  assert.equal(formatManualRunStartedMessage('Daily review'), 'Started Daily review');
  assert.equal(formatManualRunStartedMessage('   '), 'Automation started');
  assert.equal(formatManualRunFailureMessage('Custom failure.', 'Alpha'), 'Custom failure.');
  assert.equal(formatManualRunFailureMessage('  ', 'Alpha.'), 'Could not start Alpha.');
  assert.equal(formatManualRunFailureMessage(null, ''), 'The automation could not start.');
});
