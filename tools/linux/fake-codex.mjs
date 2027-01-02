#!/usr/bin/env node
// Stands in for the Codex CLI in the walkthrough: signed in, one model, and one
// short reply to every message. No account and no network. As a Project's lead
// it plans one task and starts a worker, and as that worker it reports done,
// through the Project tools DROIDEX serves.
//
// It writes what it was asked to ~/walk-codex.jsonl. While ~/walk-hold exists, a
// worker waits before it reports, so a walkthrough can close the window first.
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

if (process.argv.includes('--version')) {
  process.stdout.write('codex-cli 9.9.9\n');
  process.exit(0);
}
if (!process.argv.includes('app-server')) process.exit(0);

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const log = (entry) =>
  appendFileSync(
    join(homedir(), 'walk-codex.jsonl'),
    `${JSON.stringify({ time: Date.now(), pid: process.pid, ...entry })}\n`,
  );
const hold = join(homedir(), 'walk-hold');
const allowanceFile = join(homedir(), 'walk-allowance.json');
const allowance = existsSync(allowanceFile)
  ? JSON.parse(readFileSync(allowanceFile, 'utf8'))
  : undefined;
const spent = join(homedir(), 'walk-allowance-spent');
const modelId = allowance ? 'gpt-6.1-terra' : 'gpt-walk';
const performanceCase = join(homedir(), 'walk-performance.json');
const performance = () =>
  !allowance && existsSync(performanceCase)
    ? JSON.parse(readFileSync(performanceCase, 'utf8'))
    : undefined;
const model = {
  id: modelId,
  model: modelId,
  displayName: 'Walk',
  description: '',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '' }],
  defaultReasoningEffort: 'medium',
  isDefault: true,
  hidden: false,
  inputModalities: ['text'],
};
const threads = new Map();
let turns = 0;

function rateLimits() {
  const limited = performance()?.limited === true;
  return {
    limitId: 'codex',
    primary: {
      usedPercent: allowance && existsSync(spent) ? 100 : limited ? 70 : 1,
      windowDurationMins: 300,
      resetsAt: allowance?.resetsAt ?? Date.now() / 1000 + (limited ? 14400 : 3600),
    },
  };
}

// The sandbox Codex says it opened a thread with, which a Bot chat checks.
function sandboxOf({ sandbox, permissions, config }) {
  const mode = sandbox ?? (permissions?.endsWith('-write') ? 'workspace-write' : 'read-only');
  if (mode === 'danger-full-access') return { type: 'dangerFullAccess' };
  if (mode === 'read-only') return { type: 'readOnly', networkAccess: false };
  const ownFolderOnly =
    permissions !== undefined || config?.['sandbox_workspace_write.exclude_slash_tmp'] === true;
  return {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: ownFolderOnly,
    excludeSlashTmp: ownFolderOnly,
  };
}

// A resumed thread keeps the tools it started with, also after a restart.
const toolsFile = (id) => join(homedir(), `walk-tools-${id}.json`);

function openThread(params) {
  const id = params.threadId ?? `thread-walk-${String(process.pid)}-${String(threads.size + 1)}`;
  if (params.dynamicTools) writeFileSync(toolsFile(id), JSON.stringify(params.dynamicTools));
  const given = existsSync(toolsFile(id)) ? JSON.parse(readFileSync(toolsFile(id), 'utf8')) : [];
  threads.set(id, { given, cwd: params.cwd });
  return {
    thread: { id },
    model: performance() ? (params.model ?? model.id) : model.id,
    cwd: params.cwd,
    approvalPolicy: params.approvalPolicy,
    approvalsReviewer: 'user',
    sandbox: sandboxOf(params),
    ...(params.permissions ? { activePermissionProfile: { id: params.permissions } } : {}),
  };
}

function answer(method, params) {
  if (method === 'initialize') return { userAgent: 'fake/9.9.9' };
  if (method === 'account/read')
    return {
      account: { type: 'chatgpt', email: 'walk@example.invalid', planType: 'pro' },
      requiresOpenaiAuth: false,
    };
  // Bot waits for a usage reading before it does scheduled work.
  if (method === 'account/rateLimits/read') {
    const bucket = rateLimits();
    if (allowance) log({ allowance: bucket.primary.usedPercent });
    return { rateLimitsByLimitId: { codex: bucket } };
  }
  if (method === 'model/list') return { data: performance() ? [model, { ...model, id: 'gpt-walk-b', model: 'gpt-walk-b', displayName: 'Walk B', isDefault: false }] : [model], nextCursor: null };
  if (method === 'thread/start' || method === 'thread/resume') return openThread(params);
  if (method === 'plugin/installed') return { marketplaces: [] };
  if (method === 'config/read') return { config: {}, layers: [] };
  if (method === 'turn/start') return { turn: { id: `turn-${String(++turns)}` } };
  return { data: [], nextCursor: null };
}

// One tool call, as Codex asks DROIDEX to run a tool it was given.
const asked = new Map();
function call(thread, name, args) {
  const namespace = thread.given.find((entry) => entry.tools.some((tool) => tool.name === name));
  return ask('item/tool/call', {
    threadId: thread.id,
    turnId: thread.turnId,
    callId: `walk-${String(asked.size + 1)}`,
    namespace: namespace?.name,
    tool: name,
    arguments: args,
  }, name);
}

function ask(method, params, name) {
  const id = `walk-${String(asked.size + 1)}`;
  return new Promise((resolve) => {
    asked.set(id, (result) => {
      log({ tool: name, result });
      resolve(result);
    });
    write({ id, method, params });
  });
}

// What a lead or a worker does in one turn; any other chat only replies.
async function work(thread, text) {
  const names = thread.given.flatMap((entry) => entry.tools.map((tool) => tool.name));
  if (text.includes('Windows Canvas compile check') && names.includes('canvas_create'))
    await compileCanvas(thread);
  else if (text.includes('Draw the synthetic basis design.') && names.includes('canvas_create') && names.includes('report')) {
    await compileCanvas(thread);
    await call(thread, 'report', {
      status: 'needs input',
      message: 'The synthetic design is ready for review.',
      question: 'Please approve the synthetic design.',
    });
  }
  else if (names.includes('start_agent')) await lead(thread, text);
  else if (names.includes('report')) {
    if (allowance) return exhaustAllowance(thread);
    await worker(thread);
  }
  else if (text === 'Request the Windows walkthrough approval.') {
    await ask('item/commandExecution/requestApproval', {
      threadId: thread.id,
      turnId: thread.turnId,
      itemId: 'windows-walk-approval',
      command: 'echo windows-approval',
      reason: 'Windows walkthrough approval',
    }, 'windows-approval');
  }
}

async function compileCanvas(thread) {
  const board = await call(thread, 'canvas_read', {});
  if (!board.success) return;
  const { pinned } = JSON.parse(board.contentItems[0].text);
  const response = await call(thread, 'canvas_create', {
    mutationId: 'windows-create',
    frames: [
      { name: 'Windows Canvas check', width: 440, height: 280, designSystem: pinned.designSystem },
    ],
  });
  if (!response.success) return;
  const { created } = JSON.parse(response.contentItems[0].text);
  await call(thread, 'canvas_write', {
    mutationId: 'windows-write',
    designId: created.frames[0].designId,
    expectedRevisionId: null,
    files: {
      'main.tsx': `export default function Main() {
  return <main className="p-8 text-xl">你好，Canvas！</main>;
}`,
    },
  });
}

async function lead(thread, text) {
  if (/^The user sent a message \(wake /m.test(text) && text.includes('Windows basis walkthrough')) {
    thread.basisWalk = true;
    await call(thread, 'update_plan', {
      reason: 'Synthetic design basis walkthrough',
      tasks: [
        { id: 'T1', title: 'Draw basis design', owner: 'Designer', order: 1, assumptions: [], done_when: 'Design approved.', depends_on: [] },
        { id: 'T2', title: 'Build from basis design', owner: 'Builder', order: 2, assumptions: [], done_when: 'Build checked.', depends_on: ['T1'] },
        { id: 'T3', title: 'Order only task', owner: 'Builder', order: 3, assumptions: [], done_when: 'Order checked.', depends_on: ['T1'] },
        { id: 'T4', title: 'Legacy task', owner: 'Builder', order: 4, assumptions: [], done_when: 'Legacy checked.', depends_on: [] },
      ],
    });
    await call(thread, 'start_agent', {
      task: 'T1', title: 'Draw basis design', kind: 'plan', design: true,
      task_text: 'Draw the synthetic basis design.', may_touch: [],
      harness: 'codex', model: model.id,
    });
    return;
  }
  if (thread.basisWalk) {
    if (text.includes('The user approved the screens')) {
      await call(thread, 'interrupt_agent', { task: 'T1', mode: 'end', reason: 'Design approved.' });
      await call(thread, 'resolve_task', { task: 'T1', summary: 'Synthetic design approved.' });
      await call(thread, 'start_agent', {
        task: 'T2', title: 'Build from basis design', kind: 'implement', basis: 'T1',
        task_text: 'Check the synthetic design.', may_touch: [],
        harness: 'codex', model: model.id,
      });
    }
    return;
  }
  // The goal reaches a new Project's lead as the user's own message. Every wake
  // also explains that heading, in quotes, so only the heading itself counts.
  if (/^The user sent a message \(wake /m.test(text)) {
    if (text.includes('Windows sign-in approval walkthrough')) {
      writeFileSync(join(homedir(), 'walk-sign-in'), 'synthetic');
      await call(thread, 'update_plan', {
        reason: 'sign-in approval walkthrough',
        tasks: [{ id: 'T1', title: 'Check sign-in approval', owner: 'Writer', order: 1, assumptions: [], done_when: 'The synthetic request is declined.', depends_on: [] }],
      });
      await call(thread, 'start_agent', {
        task: 'T1', task_text: 'Request the synthetic sign-in approval.', may_touch: [],
        kind: 'research', harness: 'codex', model: model.id,
      });
      return;
    }
    const windows = text.includes('Windows Project walkthrough');
    const performanceWalk = text.includes('Windows performance dispatch');
    await call(thread, 'update_plan', {
      reason: 'walkthrough',
      tasks: [
        {
          id: 'T1',
          title: allowance?.task ?? 'Write the walkthrough note',
          owner: 'Writer',
          order: 1,
          assumptions: [],
          done_when: 'The worker reports done.',
          depends_on: [],
        },
      ],
    });
    const start = allowance
      ? {
          task_text: 'Draft the handoff file in the assigned checkout and report progress.',
          may_touch: [allowance.file],
          kind: 'implement',
          level: 'medium',
        }
      : windows
        ? {
            task_text: 'Write and check walkthrough.mjs in the assigned checkout.',
            may_touch: ['walkthrough.mjs'],
            kind: 'implement',
            harness: 'codex',
            model: model.id,
          }
        : { task_text: 'Report done. Change nothing.', may_touch: [], kind: 'research' };
    await call(thread, 'start_agent', {
      task: 'T1',
      ...start,
      ...(performanceWalk ? { kind: 'implement', level: 'medium', title: 'Performance worker' } : {}),
    });
  } else if (/^T1 \(W\d+,[^\n]*reported done/m.test(text)) {
    await call(thread, 'resolve_task', { task: 'T1', summary: 'The worker reported done.' });
  }
}

async function exhaustAllowance(thread) {
  const draft = join(thread.cwd, allowance.file);
  writeFileSync(draft, allowance.draft, 'utf8');
  const beforeHandoff = new Date(Date.now() - 60_000);
  utimesSync(draft, beforeHandoff, beforeHandoff);
  const reported = await call(thread, 'report', {
    status: 'working',
    summary: allowance.handoff,
  });
  if (!reported.success) throw new Error('The draft handoff was rejected.');
  log({ takeoverWorktree: thread.cwd, takeoverThread: thread.id });
  while (!existsSync(spent)) await sleep(50);
  write({ method: 'account/rateLimits/updated', params: { rateLimits: rateLimits() } });
  log({ allowanceExhausted: thread.id });
  return { message: 'Codex usage limit reached.', codexErrorInfo: 'usageLimitExceeded' };
}

async function worker(thread) {
  while (existsSync(hold)) await sleep(500);
  if (existsSync(join(homedir(), 'walk-sign-in'))) {
    log({ signInRequest: 'gh auth login' });
    await ask('item/commandExecution/requestApproval', {
      threadId: thread.id,
      turnId: thread.turnId,
      itemId: 'windows-sign-in',
      command: 'gh auth login',
      reason: 'Synthetic sign-in approval',
    }, 'windows-sign-in');
    await call(thread, 'report', { status: 'done', message: 'The synthetic request is finished.' });
    return;
  }
  if (process.platform === 'win32' && !performance()) {
    const file = join(thread.cwd, 'walkthrough.mjs');
    writeFileSync(file, 'export const windowsWalkthrough = "已验收";\n', 'utf8');
    const source = openSync(file, 'r');
    try {
      execFileSync(process.execPath, ['--input-type=module', '--check'], {
        timeout: 10_000,
        windowsHide: true,
        stdio: [source, 'inherit', 'inherit'],
      });
    } catch (error) {
      log({ workerCheckError: error.code ?? error.status });
      throw error;
    } finally {
      closeSync(source);
    }
    log({ windowsWorktree: thread.cwd, checked: true });
  }
  await call(thread, 'report', {
    status: 'done',
    message: 'The walkthrough note is written.',
    summary: 'Done.',
  });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result, error } = JSON.parse(line);
  if (!method) {
    asked.get(id)?.(result ?? error);
    return;
  }
  if (id === undefined) return;
  write({ id, result: answer(method, params) });
  if (method !== 'turn/start') return;
  const text = params.input?.map((item) => item.text ?? '').join('\n') ?? '';
  log({ turn: params.threadId, text });
  void reply(params.threadId, `turn-${String(turns)}`, text);
});

async function reply(threadId, turnId, text) {
  // A real CLI streams later; the app has to take the turn's id before its events.
  await sleep(200);
  const turn = { id: turnId };
  const item = { type: 'agentMessage', id: `item-${turnId}`, text: '' };
  const said = 'Fake Codex received your message.';
  write({ method: 'turn/started', params: { threadId, turn: { ...turn, status: 'inProgress' } } });
  const thread = Object.assign(threads.get(threadId) ?? { given: [] }, { id: threadId, turnId });
  write({ method: 'item/started', params: { threadId, turnId, item } });
  write({
    method: 'item/agentMessage/delta',
    params: { threadId, turnId, itemId: item.id, delta: said },
  });
  // A real CLI has said something before it calls a tool.
  const failure = await work(thread, text);
  write({ method: 'item/completed', params: { threadId, turnId, item: { ...item, text: said } } });
  write({
    method: 'turn/completed',
    params: {
      threadId,
      turn: { ...turn, ...(failure ? { status: 'failed', error: failure } : { status: 'completed' }) },
    },
  });
  log({ completed: threadId });
}
