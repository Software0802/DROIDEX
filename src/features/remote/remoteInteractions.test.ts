import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyRemoteInteraction,
  getRemoteInteractions,
  getRemoteAnswerDraft,
  replaceRemoteInteractions,
  setRemoteAnswerDraft,
} from './remoteInteractions';

test('late settlement cannot close another session or generation, and a closed question keeps the draft', () => {
  const key = 'synthetic-remote-session';
  const question = {
    type: 'remote.question.requested',
    appSessionId: 's',
    requestId: 'q',
    hostGeneration: 'new',
    questions: [{ index: 0, question: 'Which?', options: [] }],
    expiresAt: Date.now() + 10000,
  };
  replaceRemoteInteractions(key, 's', [], [question]);
  const item = getRemoteInteractions(key)[0];
  assert.ok(item);
  setRemoteAnswerDraft(key, item, { 0: { selected: [], custom: 'synthetic answer' } });
  const settlement = {
    appSessionId: 's',
    requestId: 'q',
    hostGeneration: 'old',
    status: 'settled',
    settledBy: 'host',
    decision: 'answered',
    settledAt: 1,
  };
  applyRemoteInteraction(key, 's', { type: 'remote.question.settled', settlement });
  assert.equal(getRemoteInteractions(key)[0]?.settlement, undefined);
  applyRemoteInteraction(key, 's', {
    type: 'remote.question.settled',
    settlement: { ...settlement, appSessionId: 'other', hostGeneration: 'new' },
  });
  assert.equal(getRemoteInteractions(key)[0]?.settlement, undefined);
  replaceRemoteInteractions(key, 's', [], []);
  const closed = getRemoteInteractions(key)[0];
  assert.equal(closed?.settlement?.status, 'cancelled');
  assert.equal(closed && getRemoteAnswerDraft(key, closed)[0]?.custom, 'synthetic answer');
});
