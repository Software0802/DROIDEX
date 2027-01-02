import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseComputerClientMessage,
  parseComputerHostMessage,
} from '../../../packages/remote/src/computer.js';

test('approval protocol keeps old text messages and validates the new decisions', () => {
  const old = {
    type: 'session.send',
    requestId: 'request',
    appSessionId: 'session',
    text: 'synthetic',
    clientMessageId: 'message',
  };
  assert.deepEqual(parseComputerClientMessage(old), old);
  const approval = {
    type: 'approval.respond',
    requestId: 'request',
    appSessionId: 'session',
    interactionRequestId: 'interaction',
    hostGeneration: 'host',
    decision: 'allow_once',
  };
  assert.deepEqual(parseComputerClientMessage(approval), approval);
  assert.throws(() => parseComputerClientMessage({ ...approval, hostGeneration: '' }));
  const question = {
    type: 'question.respond',
    requestId: 'request',
    appSessionId: 'session',
    interactionRequestId: 'interaction',
    hostGeneration: 'host',
    cancelled: false,
    answers: [{ index: 0, selected: [], custom: 'synthetic' }],
  };
  assert.deepEqual(parseComputerClientMessage(question), question);
  assert.throws(() => parseComputerClientMessage({ ...question, answers: 'invalid' }));
  assert.throws(() =>
    parseComputerClientMessage({ type: 'session.create', requestId: 'request', cwd: '/synthetic' }),
  );
  assert.throws(() =>
    parseComputerHostMessage({
      type: 'approval.respond.result',
      requestId: 'request',
      applied: true,
      alreadySettled: false,
      settlement: {},
    }),
  );
});
