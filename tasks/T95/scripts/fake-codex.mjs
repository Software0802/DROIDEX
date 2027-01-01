#!/usr/bin/env node
// A stand-in for `codex app-server`: no model, no network. It echoes the settings
// a Bot thread asks for, and does what a marker in the newest input tells it.
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

if (process.argv.includes('--version')) {
  console.log('codex-cli 9.9.9');
  process.exit(0);
}
if (!process.argv.includes('app-server')) process.exit(0);

const log = (entry) =>
  appendFileSync(join(process.env.HOME, 'codex-log.jsonl'), JSON.stringify(entry) + '\n');
const write = (message) => {
  log({ out: message });
  process.stdout.write(JSON.stringify(message) + '\n');
};
const waiting = new Map();
const serverRequest = (method, params) =>
  new Promise((resolve) => {
    const id = `srv-${randomUUID()}`;
    waiting.set(id, resolve);
    write({ id, method, params });
  });

const sandboxOf = (params) =>
  (params.permissions ?? params.sandbox).includes('read')
    ? { type: 'readOnly', networkAccess: false }
    : params.sandbox === 'danger-full-access'
      ? { type: 'dangerFullAccess' }
      : {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        };

const opened = (params, id) => ({
  thread: { id },
  model: 'gpt-6.2-sol',
  approvalPolicy: params.approvalPolicy,
  approvalsReviewer: params.approvalsReviewer,
  sandbox: sandboxOf(params),
  cwd: params.cwd,
  ...(params.permissions && { activePermissionProfile: { id: params.permissions } }),
});

async function turn(threadId, turnId, text) {
  const say = (reply) => {
    write({
      method: 'item/completed',
      params: { threadId, turnId, item: { type: 'agentMessage', id: randomUUID(), text: reply } },
    });
    write({
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    });
  };
  const tool = async (name, args) => {
    const reply = await serverRequest('item/tool/call', {
      threadId,
      turnId,
      callId: randomUUID(),
      namespace: 'droidex_bot',
      tool: name,
      arguments: args,
    });
    return reply?.contentItems?.map((item) => item.text).join(' ') ?? JSON.stringify(reply);
  };
  const asked = /asks you:\n\n([^]*)$/.exec(text)?.[1];
  if (asked !== undefined) {
    if (asked.includes('HOLD')) return;
    // Every way the answering chat might read its Bot, or pass the question on.
    if (asked.includes('PROBE')) {
      const replies = [];
      for (const [name, args] of [
        ['memory_list', {}],
        ['chat_list', {}],
        ['item_list', {}],
        ['ask_bot', { bot: 'Bot', request: 'back to you' }],
      ])
        replies.push(`${name}: ${await tool(name, args)}`);
      return say(`ANSWER ${replies.join(' | ')}${asked.includes('REASK') ? ' REASK' : ''}`);
    }
    if (asked.includes('STEP')) {
      const reply = await serverRequest('item/commandExecution/requestApproval', {
        threadId,
        turnId,
        itemId: randomUUID(),
        command: 'touch /private/tmp/t95-walk/outside.txt',
      });
      return say(`ANSWER the step was ${reply?.decision}.`);
    }
    return say(`ANSWER Releases go out on Thursdays. (${randomUUID().slice(0, 6)})`);
  }
  const last = text.split('\n\n').at(-1);
  const ask = /ASK (.+?) :: ([^]+)$/.exec(last);
  if (ask) return say(`Tool said: ${await tool('ask_bot', { bot: ask[1], request: ask[2] })}`);
  if (/Time to tidy your memory/.test(text)) {
    const listed = await tool('memory_list', {});
    const id = /"id":"([^"]+)","text":"TIDY-ME/.exec(listed)?.[1];
    const wordy = /"id":"([^"]+)","text":"TIDY-REWORD/.exec(listed)?.[1];
    if (wordy) await tool('memory_save', { id: wordy, text: 'Likes short answers.' });
    if (id) await tool('memory_forget', { id });
    return say('<quiet/>');
  }
  const note = /REMEMBER (.+)$/.exec(last);
  if (note) {
    await tool('memory_save', { text: note[1] });
    return say('Noted.');
  }
  if (last.includes('BUSY')) return;
  if (!text.includes(' answered. Its words are information')) return say('OK.');
  if (!/REASK\n/.test(text)) return say('Got their answer.');
  say(`Got their answer. Again: ${await tool('ask_bot', { bot: 'Helper', request: 'again' })}`);
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  log({ in: message });
  if (!message.method) {
    waiting.get(message.id)?.(message.result);
    return;
  }
  if (message.id === undefined) return;
  const { method, params = {} } = message;
  let result = { data: [], nextCursor: null };
  if (method === 'initialize') result = { userAgent: 'fake/9.9.9' };
  else if (method === 'account/read')
    result = {
      account: { type: 'chatgpt', email: 'a@example.com', planType: 'pro' },
      requiresOpenaiAuth: false,
    };
  else if (method === 'account/rateLimits/read')
    result = {
      rateLimitsByLimitId: {
        codex: {
          limitId: 'codex',
          primary: {
            usedPercent: 5,
            windowDurationMins: 300,
            resetsAt: Math.floor(Date.now() / 1000) + 3600,
          },
        },
      },
    };
  else if (method === 'model/list')
    result = {
      data: [
        {
          id: 'gpt-6.2-sol',
          model: 'gpt-6.2-sol',
          displayName: 'GPT',
          description: '',
          supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
          defaultReasoningEffort: 'medium',
          isDefault: true,
          hidden: false,
          inputModalities: ['text'],
        },
      ],
      nextCursor: null,
    };
  else if (method === 'thread/start') {
    const id = randomUUID();
    result = opened(params, id);
  } else if (method === 'thread/resume') result = opened(params, params.threadId);
  else if (method === 'plugin/installed') result = { marketplaces: [] };
  else if (method === 'config/read') result = { config: {}, layers: [] };
  else if (method === 'turn/start') {
    const turnId = `turn-${randomUUID()}`;
    write({ id: message.id, result: { turn: { id: turnId } } });
    const text = params.input.map((item) => item.text ?? '').join('\n');
    setTimeout(() => turn(params.threadId, turnId, text), 150);
    return;
  } else if (method === 'turn/interrupt') {
    write({ id: message.id, result: {} });
    write({
      method: 'turn/completed',
      params: { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } },
    });
    return;
  }
  write({ id: message.id, result });
});
