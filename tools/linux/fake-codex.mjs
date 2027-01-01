#!/usr/bin/env node
// Stands in for the Codex CLI in the walkthrough: signed in, one model, and one
// short reply to every message. No account and no network.
import process from 'node:process';
import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  process.stdout.write('codex-cli 9.9.9\n');
  process.exit(0);
}
if (!process.argv.includes('app-server')) process.exit(0);

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const model = {
  id: 'gpt-walk',
  model: 'gpt-walk',
  displayName: 'Walk',
  description: '',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
  defaultReasoningEffort: 'medium',
  isDefault: true,
  hidden: false,
  inputModalities: ['text'],
};
let threadId = `thread-walk-${String(process.pid)}`;
let turns = 0;

function answer(method, params) {
  if (method === 'initialize') return { userAgent: 'fake/9.9.9' };
  if (method === 'account/read')
    return {
      account: { type: 'chatgpt', email: 'walk@example.invalid', planType: 'pro' },
      requiresOpenaiAuth: false,
    };
  if (method === 'model/list') return { data: [model], nextCursor: null };
  if (method === 'thread/start' || method === 'thread/resume') {
    threadId = params.threadId ?? threadId;
    return { thread: { id: threadId }, model: model.id };
  }
  if (method === 'plugin/installed') return { marketplaces: [] };
  if (method === 'config/read') return { config: {} };
  if (method === 'turn/start') return { turn: { id: `turn-${String(++turns)}` } };
  return { data: [], nextCursor: null };
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || !method) return;
  write({ id, result: answer(method, params) });
  if (method !== 'turn/start') return;
  // A real CLI streams later; the app has to take the turn's id before its events.
  setTimeout(reply, 200, `turn-${String(turns)}`);
});

function reply(turnId) {
  const turn = { id: turnId };
  const item = { type: 'agentMessage', id: `item-${turnId}`, text: '' };
  const text = 'Fake Codex received your message.';
  write({ method: 'turn/started', params: { threadId, turn: { ...turn, status: 'inProgress' } } });
  write({ method: 'item/started', params: { threadId, turnId: turn.id, item } });
  write({
    method: 'item/agentMessage/delta',
    params: { threadId, turnId: turn.id, itemId: item.id, delta: text },
  });
  write({ method: 'item/completed', params: { threadId, turnId: turn.id, item: { ...item, text } } });
  write({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } });
}
