import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { collectFinishedSessions, latestAssistantSnippet } from './finishNotifications';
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
    previouslyWorking: new Map([
      ['live', 'reply'],
      ['done', 'reply'],
    ]),
  });
  assert.deepEqual(
    first.finished.map((s) => s.appSessionId),
    ['done'],
  );
  assert.deepEqual([...first.stillWorking], [['live', 'reply']]);

  const cold = collectFinishedSessions({
    sessions: { idle },
    previouslyWorking: new Map(),
  });
  assert.equal(cold.finished.length, 0);
});

test('only successful permission-only lead turns finish quietly', () => {
  const finished = (over: Partial<SessionSummary>) =>
    collectFinishedSessions({
      sessions: {
        s1: session({ projectTools: 'lead-7', phase: 'running', streaming: false, ...over }),
      },
      previouslyWorking: new Map([['s1', 'review']]),
    }).finished.length;
  assert.equal(finished({ permissionReview: true }), 0);
  assert.equal(finished({ permissionReview: true, phase: 'failed' }), 1);
  assert.equal(finished({ permissionReview: true, phase: 'paused' }), 1);
  assert.equal(finished({}), 1);
});

test('reconnecting during a quiet review preserves the previous reply exactly once', () => {
  const lead = session({ projectTools: 'lead-7', phase: 'running', streaming: true });
  const review = { ...lead, permissionReview: true as const };
  const idle = { ...review, streaming: false };
  const first = collectFinishedSessions({ sessions: { s1: lead }, previouslyWorking: new Map() });
  const back = collectFinishedSessions({
    sessions: { s1: review },
    previouslyWorking: first.stillWorking,
  });
  assert.deepEqual(back.finished, []);
  const done = collectFinishedSessions({
    sessions: { s1: idle },
    previouslyWorking: back.stillWorking,
  });
  assert.deepEqual(done.finished, [idle]);
  const reply: TranscriptEvent = {
    appSessionId: 's1',
    sourceSessionId: 's1',
    role: 'primary',
    kind: 'text',
    ts: 1,
    id: 'reply',
    text: 'Ready for review.',
  };
  const transcript = [
    reply,
    { ...reply, id: 'wake', author: 'user' as const, text: 'Review this step.' },
    { ...reply, id: 'answer', text: 'Allowed.' },
  ];
  assert.equal(
    latestAssistantSnippet(transcript, undefined, done.finished[0].permissionReview),
    reply.text,
  );
  assert.deepEqual(
    collectFinishedSessions({ sessions: { s1: idle }, previouslyWorking: done.stillWorking })
      .finished,
    [],
  );
});
