#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';

if (process.argv.includes('--version')) {
  console.log('codex-cli 9.9.9');
  process.exit(0);
}
if (!process.argv.includes('app-server')) process.exit(0);

const model = {
  id: 'gpt-probe',
  model: 'gpt-probe',
  displayName: 'Probe',
  description: '',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
  defaultReasoningEffort: 'medium',
  isDefault: true,
  hidden: false,
  inputModalities: ['text'],
};
const emit = (value) => console.log(JSON.stringify(value));
const log = (value) =>
  appendFileSync(join(homedir(), 'fake-turns.jsonl'), JSON.stringify(value) + '\n');
let sequence = 0;
const decisions = new Map();

function answer(method, params) {
  switch (method) {
    case 'initialize':
      return { userAgent: 'fake/9.9.9' };
    case 'account/read':
      return {
        account: { type: 'chatgpt', email: 'probe@example.invalid', planType: 'pro' },
        requiresOpenaiAuth: false,
      };
    case 'model/list':
      return { data: [model], nextCursor: null };
    case 'plugin/installed':
      return { marketplaces: [] };
    case 'config/read':
      return { config: {}, layers: [] };
    case 'thread/start':
    case 'thread/resume':
      return {
        thread: { id: params.threadId ?? `thread-probe-${process.pid}-${++sequence}` },
        model: model.id,
        cwd: params.cwd,
        approvalPolicy: params.approvalPolicy,
        approvalsReviewer: 'user',
        sandbox:
          params.sandbox === 'read-only'
            ? { type: 'readOnly', networkAccess: false }
            : { type: 'workspaceWrite', writableRoots: [], networkAccess: false },
      };
    case 'turn/start':
      return { turn: { id: `turn-${process.pid}-${++sequence}` } };
    default:
      return { data: [], nextCursor: null };
  }
}

async function reply(threadId, turn, text) {
  log({ text, threadId, turnId: turn.id });
  await wait(140);
  const item = { type: 'agentMessage', id: `message-${turn.id}`, text: '' };
  const event = (method, params) =>
    emit({ method, params: { threadId, turnId: turn.id, ...params } });
  event('turn/started', { turn: { ...turn, status: 'inProgress' } });
  event('item/started', { item });
  const delta = (value) => {
    item.text += value;
    event('item/agentMessage/delta', { itemId: item.id, delta: value });
  };
  delta('first|');
  if (text === 'probe approval') {
    const id = `approval-${turn.id}`;
    const result = await new Promise((resolve) => {
      decisions.set(id, resolve);
      emit({
        id,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId,
          turnId: turn.id,
          itemId: 'synthetic',
          command: 'probe-only',
          reason: 'Synthetic approval (the fake provider executes no commands)',
        },
      });
    });
    log({ decision: result?.decision, turnId: turn.id });
    delta(result?.decision === 'accept' ? 'approved|' : 'declined|');
  }
  await wait(700);
  delta('second|');
  await wait(250);
  delta('third');
  event('item/completed', { item });
  event('turn/completed', { turn: { ...turn, status: 'completed' } });
  log({ completed: turn.id });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (!method) {
    decisions.get(id)?.(result);
    decisions.delete(id);
    return;
  }
  if (id === undefined) return;
  const value = answer(method, params);
  emit({ id, result: value });
  if (method === 'turn/start') {
    const text = params.input?.map((item) => item.text ?? '').join('\n') ?? '';
    void reply(params.threadId, value.turn, text);
  }
});
