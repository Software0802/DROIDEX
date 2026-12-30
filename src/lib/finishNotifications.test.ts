import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionSummary } from '@droidex/protocol';
import { collectFinishedSessions } from './finishNotifications';
import { sessionSummary } from '../test/sessionSummary';

const session = (over: Partial<SessionSummary> = {}) =>
  sessionSummary('s1', { title: 'Refactor notifications', workspaceKind: 'none', ...over });

test('collectFinishedSessions only emits working→idle edges', () => {
  const live = session({
    appSessionId: 'live',
    phase: 'running',
    streaming: true,
  });
  // streaming=false is authoritative even when phase stays in-flight (#88).
  const done = session({ appSessionId: 'done', phase: 'running', streaming: false });
  const idle = session({ appSessionId: 'idle', phase: 'completed', streaming: false });

  const first = collectFinishedSessions({
    sessions: { live, done, idle },
    previouslyWorking: new Set(['live', 'done']),
  });
  assert.deepEqual(
    first.finished.map((s) => s.appSessionId),
    ['done'],
  );
  assert.deepEqual([...first.stillWorking], ['live']);

  const cold = collectFinishedSessions({
    sessions: { idle },
    previouslyWorking: new Set(),
  });
  assert.equal(cold.finished.length, 0);
});

test('only successful permission-only lead turns finish quietly', () => {
  const finished = (over: Partial<SessionSummary>) =>
    collectFinishedSessions({
      sessions: {
        s1: session({ projectTools: 'lead-7', phase: 'running', streaming: false, ...over }),
      },
      previouslyWorking: new Set(['s1']),
    }).finished.length;
  assert.equal(finished({ permissionReview: true }), 0);
  assert.equal(finished({ permissionReview: true, phase: 'failed' }), 1);
  assert.equal(finished({}), 1);
});
