#!/opt/homebrew/Cellar/node@22/22.23.4_2/bin/node
// Stand-in for `codex app-server`: no model, no network. Calls tools on request.
import { appendFileSync, mkdirSync, writeFileSync, existsSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('codex-cli 9.9.9'); process.exit(0); }
if (!process.argv.includes('app-server')) process.exit(0);
const HOME = process.env.HOME;
const write = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const log = (entry) => appendFileSync(join(HOME, 'codex-requests.jsonl'), JSON.stringify(entry) + '\n');
let thread; let sequence = 0; const held = new Map();
const pending = new Map(); let callSeq = 0;
const sandboxOf = (params) => String(params.permissions ?? params.sandbox).includes('read')
  ? { type: 'readOnly', networkAccess: false }
  : params.sandbox === 'danger-full-access'
    ? { type: 'dangerFullAccess' }
    : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true };
const opened = (params, id) => ({ thread: { id }, model: params.model ?? 'gpt-6.2-sol', approvalPolicy: params.approvalPolicy, approvalsReviewer: params.approvalsReviewer, sandbox: sandboxOf(params), cwd: params.cwd, ...(params.permissions && { activePermissionProfile: { id: params.permissions } }) });
setInterval(() => {
  const dir = join(HOME, 'calls');
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (!name.endsWith('.call')) continue;
    let call; try { call = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { continue; }
    if (!held.has(call.threadId)) continue;
    rmSync(join(dir, name));
    const id = 900000 + ++callSeq;
    pending.set(id, join(dir, name.replace('.call', '.result')));
    write({ id, method: 'item/tool/call', params: { threadId: call.threadId, turnId: held.get(call.threadId), callId: 'call-' + id, namespace: call.namespace, tool: call.tool, arguments: call.args } });
  }
  for (const [threadId, turn] of held) {
    const release = join(HOME, 'release-' + threadId);
    if (!existsSync(release)) continue;
    rmSync(release); held.delete(threadId);
    write({ method: 'turn/completed', params: { threadId, turn: { id: turn, status: 'completed' } } });
  }
}, 100);
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  if (m.id !== undefined && !m.method && pending.has(m.id)) { writeFileSync(pending.get(m.id), JSON.stringify(m.result ?? m.error)); pending.delete(m.id); return; }
  if (m.id === undefined || !m.method) return;
  let result = { data: [], nextCursor: null };
  if (m.method === 'initialize') result = { userAgent: 'fake/9.9.9' };
  else if (m.method === 'account/read') result = { account: { type: 'chatgpt', email: 'a@example.com', planType: 'pro' }, requiresOpenaiAuth: false };
  else if (m.method === 'model/list') result = { data: ['gpt-6.2-sol', 'gpt-6.2-art'].map((id, i) => ({ id, model: id, displayName: id, description: '', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }, { reasoningEffort: 'high', description: '' }], defaultReasoningEffort: 'medium', isDefault: i === 0, hidden: false, inputModalities: ['text', 'image'] })), nextCursor: null };
  else if (m.method === 'thread/start') { thread = 'thread-' + process.pid + '-' + ++sequence; result = opened(m.params, thread); log({ threadStarted: thread, params: m.params }); }
  else if (m.method === 'thread/resume') { thread = m.params.threadId; result = opened(m.params, thread); log({ threadStarted: thread, params: m.params }); }
  else if (m.method === 'plugin/installed') result = { marketplaces: [] };
  else if (m.method === 'config/read') result = { config: {}, layers: [] };
  else if (m.method === 'account/rateLimits/read') result = { rateLimitsByLimitId: { codex: { limitId: 'codex', primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } };
  else if (m.method === 'turn/start') {
    const threadId = m.params.threadId ?? thread;
    result = { turn: { id: 'turn-' + ++sequence } };
    mkdirSync(join(HOME, '.codex', 'sessions'), { recursive: true });
    const at = new Date().toISOString();
    writeFileSync(join(HOME, '.codex', 'sessions', `rollout-${threadId}.jsonl`), JSON.stringify({ type: 'session_meta', timestamp: at, payload: { id: threadId, timestamp: at, cwd: m.params.cwd ?? '/' } }) + '\n');
    write({ id: m.id, result });
    const text = m.params.input.map((item) => item.text ?? '').join(' ');
    log({ turn: threadId, text });
    if (/^# /m.test(text) || /HOLD/.test(text) || existsSync(join(HOME, 'hold-all'))) held.set(threadId, result.turn.id);
    else setTimeout(() => {
      write({ method: 'item/completed', params: { threadId, turnId: result.turn.id, item: { type: 'agentMessage', id: 'msg-' + sequence + '-' + Date.now(), text: 'Fake agent reply ' + sequence + '.' } } });
      write({ method: 'turn/completed', params: { threadId, turn: { id: result.turn.id, status: 'completed' } } });
    }, 60);
    return;
  }
  else if (m.method === 'turn/interrupt') { const t = held.get(m.params.threadId); if (t) { held.delete(m.params.threadId); setTimeout(() => write({ method: 'turn/completed', params: { threadId: m.params.threadId, turn: { id: t, status: 'interrupted' } } }), 10); } result = {}; }
  else if (m.method === 'turn/steer') result = { turnId: held.get(m.params.threadId) };
  write({ id: m.id, result });
});
