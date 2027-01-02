#!/usr/bin/env node
// Fake Codex: while $HOME/stream exists, every turn keeps streaming words.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('codex-cli 9.9.9'); process.exit(0); }
if (!process.argv.includes('app-server')) process.exit(0);
const write = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const home = process.env.HOME;
const next = () => { const f = join(home, 'thread-count'); let n = 0; try { n = Number(readFileSync(f, 'utf8')); } catch {} writeFileSync(f, String(++n)); return n; };
const model = { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: 'GPT', description: '', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }], defaultReasoningEffort: 'medium', isDefault: true, hidden: false, inputModalities: ['text'] };
let thread, turns = 0;
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined || !m.method) return;
  let result = { data: [], nextCursor: null };
  if (m.method === 'initialize') result = { userAgent: 'fake/9.9.9' };
  else if (m.method === 'account/read') result = { account: { type: 'chatgpt', email: 'a@example.com', planType: 'pro' }, requiresOpenaiAuth: false };
  else if (m.method === 'model/list') result = { data: [model], nextCursor: null };
  else if (m.method === 'thread/start') { thread = `thread-real-${String(next()).padStart(4, '0')}`; result = { thread: { id: thread }, model: model.id }; }
  else if (m.method === 'thread/resume') { thread = m.params.threadId; result = { thread: { id: thread }, model: model.id }; }
  else if (m.method === 'plugin/installed') result = { marketplaces: [] };
  else if (m.method === 'config/read') result = { config: {} };
  else if (m.method === 'turn/start') result = { turn: { id: `turn-${++turns}` } };
  write({ id: m.id, result });
  if (m.method !== 'turn/start') return;
  const turn = { id: `turn-${turns}` }, threadId = thread, itemId = `item-${turns}`;
  write({ method: 'turn/started', params: { threadId, turn: { ...turn, status: 'inProgress' } } });
  write({ method: 'item/started', params: { threadId, turnId: turn.id, item: { type: 'agentMessage', id: itemId, text: '' } } });
  let text = '', n = 0;
  const end = () => {
    write({ method: 'item/completed', params: { threadId, turnId: turn.id, item: { type: 'agentMessage', id: itemId, text } } });
    write({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } });
  };
  const say = () => { const delta = `word${++n} `; text += delta; write({ method: 'item/agentMessage/delta', params: { threadId, turnId: turn.id, itemId, delta } }); };
  say();
  if (!existsSync(join(home, 'stream'))) return end();
  const timer = setInterval(() => { if (!existsSync(join(home, 'stream'))) { clearInterval(timer); end(); } else say(); }, 80);
});
