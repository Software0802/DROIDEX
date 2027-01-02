const assert = require('node:assert/strict');
const test = require('node:test');
const { createDesktopApi } = require('./desktopApi.cjs');

test('approval calls use the desktop IPC contract with scoped IDs', async () => {
  const calls = [];
  const api = createDesktopApi({
    invoke: async (channel, payload) => {
      calls.push({ channel, payload });
      return { synthetic: true };
    },
    on: () => () => {},
  });
  await api.respondComputerRemoteApproval('synthetic-host', {
    appSessionId: 'session',
    interactionRequestId: 'interaction',
    hostGeneration: 'generation',
    decision: 'allow_once',
  });
  assert.deepEqual(calls.pop(), {
    channel: 'computer-remote-approval-respond',
    payload: {
      hostPin: 'synthetic-host',
      appSessionId: 'session',
      interactionRequestId: 'interaction',
      hostGeneration: 'generation',
      decision: 'allow_once',
    },
  });
  await api.respondComputerRemoteQuestion('synthetic-host', {
    appSessionId: 'session',
    interactionRequestId: 'question',
    hostGeneration: 'generation',
    cancelled: false,
    answers: [{ index: 0, selected: [], custom: 'answer' }],
  });
  assert.deepEqual(calls.pop(), {
    channel: 'computer-remote-question-respond',
    payload: {
      hostPin: 'synthetic-host',
      appSessionId: 'session',
      interactionRequestId: 'question',
      hostGeneration: 'generation',
      cancelled: false,
      answers: [{ index: 0, selected: [], custom: 'answer' }],
    },
  });
});
