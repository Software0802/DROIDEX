import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import test, { after, before, mock, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { PROJECT_PROTOCOL_VERSION, type ProviderStatus, type ServerEvent } from '@droidex/protocol';
import { toolCaller } from '../testing/leadToolFixture.js';
import { projectRuntime } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { CodexProvider } from '../providers/codex/CodexProvider.js';

const fakeCodex = String.raw`#!/usr/bin/env node
const { appendFileSync, existsSync, renameSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const root = __dirname;
const marker = join(root, 'fail-next-start');
const records = join(root, 'rpc.jsonl');
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const log = (entry) => appendFileSync(records, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
process.on('exit', () => log({ method: 'process-exit' }));
let turns = 0;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const fail = method === 'thread/start' && existsSync(marker);
  log({ method, params, fail });
  if (fail) {
    renameSync(marker, join(root, 'failed-once'));
    send({ id, error: { code: -32000, message: 'Synthetic one-shot thread/start failure' } });
    return;
  }
  let result = {};
  switch (method) {
    case 'initialize': result = { userAgent: 'codex/0.180.0' }; break;
    case 'account/read': result = { account: null }; break;
    case 'config/read': result = { config: {} }; break;
    case 'model/list': result = { data: [{ id: 'probe-model', displayName: 'Probe model', isDefault: true, hidden: false, supportedReasoningEfforts: [], defaultReasoningEffort: 'medium' }], nextCursor: null }; break;
    case 'skills/list': result = { data: [] }; break;
    case 'plugin/installed': result = { marketplaces: [] }; break;
    case 'app/list': result = { data: [], nextCursor: null }; break;
    case 'thread/start': result = { thread: { id: 'probe-thread-' + process.pid }, model: 'probe-model' }; break;
    case 'turn/start': {
      const turn = { id: 'probe-turn-' + (++turns), status: 'completed' };
      send({ id, result: { turn } });
      setImmediate(() => send({ method: 'turn/completed', params: { threadId: params.threadId, turn } }));
      return;
    }
  }
  send({ id, result });
});
`;

const goal = 'Synthetic project goal';
const followup = 'Synthetic user follow-up';
const reportMessage = 'Synthetic worker is blocked on a fixture.';
const timerNote = 'Synthetic timed wake';
const failure = /Synthetic one-shot thread\/start failure/;

let restoreUptime: (() => void) | undefined;
before(() => {
  try {
    os.uptime();
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('uv_uptime returned EPERM'))
      throw error;
    // macOS agent sandbox blocks the OS uptime lookup used by the live-session journal.
    const uptime = mock.method(os, 'uptime', () => 3600 + process.uptime());
    syncBuiltinESMExports();
    restoreUptime = () => {
      uptime.mock.restore();
      syncBuiltinESMExports();
    };
  }
});
after(() => restoreUptime?.());

async function isolatedProject(t: TestContext) {
  const { h, historyLoaded, runtime, projects, problems } = await projectRuntime();
  const rpcPath = join(h.home, 'rpc.jsonl');
  const rpc = () =>
    readFileSync(rpcPath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as { method: string; params: unknown; fail: boolean; pid: number },
      );
  t.after(async () => {
    runtime.close();
    try {
      await h.shutdown();
      const pids = (event: string) =>
        new Set(
          rpc()
            .filter(({ method }) => method === event)
            .map(({ pid }) => pid),
        );
      const closedPids = pids('process-exit');
      const startedPids = pids('initialize');
      assert.deepEqual(closedPids, startedPids);
      t.diagnostic(`cleanup: ${closedPids.size} local Codex substitute processes exited`);
    } finally {
      await h.dispose();
    }
  });
  // The substitute spawns no descendants. Keep host processes outside the probe.
  t.mock.method(h.manager.agentProcesses['d'], 'listProcesses', async () => []);
  const serve = runtime.serve.bind(runtime);
  t.mock.method(runtime, 'serve', async (...args: Parameters<typeof serve>) => {
    const entry = await serve(...args);
    if (entry)
      t.mock.method(entry.server, 'start', async () => ({
        name: entry.server.name,
        type: 'http',
        url: 'http://127.0.0.1:4150/mcp',
        oauth: false,
      }));
    return entry;
  });
  assert.ok(h.home.startsWith(`${process.env.TMPDIR}/`), h.home);
  const executable = join(h.home, 'fake-codex.cjs');
  await writeFile(executable, fakeCodex, { mode: 0o700 });
  process.env.CODEX_PATH = executable;
  t.after(() => {
    delete process.env.CODEX_PATH;
  });
  await writeFile(rpcPath, '');
  await writeFile(join(h.home, 'fail-next-start'), '');

  let ready: ProviderStatus | undefined;
  t.mock.method(h.manager, 'providerCatalog', async () => (ready ? [ready] : []));
  const probeCatalog = async () => {
    ready = await new CodexProvider().probe(new AbortController().signal, () => undefined);
    assert.equal(ready.readiness, 'ready');
    assert.equal(ready.defaultModelId, 'probe-model');
  };

  // The fixture omits the production entry point's capacity callback. Wire it as index.ts does.
  const lifecycle = h.manager.lifecycle['dependencies'];
  const capacityChanged = lifecycle.onScheduledCapacityChanged;
  let capacityKicks = 0;
  t.mock.method(lifecycle, 'onScheduledCapacityChanged', () => {
    capacityChanged?.();
    capacityKicks += 1;
    runtime.capacityChanged();
  });
  historyLoaded.resolve();
  await runtime.start();

  const replies: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    async () => ({ runtime, projects }),
    (e) => replies.push(e),
  );
  const send = async (request: Record<string, unknown>) => {
    const requestId = `probe-${replies.length}`;
    assert.equal(
      await handle({ ...request, requestId, clientProtocolVersion: PROJECT_PROTOCOL_VERSION }),
      true,
    );
    const reply = replies.find((e) => 'requestId' in e && e.requestId === requestId);
    assert.ok(reply?.type === 'project.result');
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply;
  };
  const created = await send({
    type: 'project.create',
    name: 'Synthetic release',
    goal,
    cwd: h.home,
    lead: { provider: 'codex' },
  });
  assert.ok(created.project);
  const projectId = created.project.id;
  const record = () => projects.leadRecord(projectId);
  const launches = () => rpc().filter(({ method }) => method === 'thread/start');
  const turns = () => rpc().filter(({ method }) => method === 'turn/start');
  const createErrors = () =>
    h.events.flatMap((event) =>
      event.type === 'error' && event.code === 'session.create_failed' ? [event.message] : [],
    );
  await t.waitFor(
    () => {
      assert.equal(problems.length, 1);
      assert.match(problems[0], failure);
    },
    { timeout: 5000 },
  );
  assert.equal(capacityKicks, 1);
  assert.equal(launches().length, 1);
  assert.equal(launches()[0].fail, true);
  assert.equal(turns().length, 0);
  assert.equal(record().lead.appSessionId, undefined);
  assert.equal(record().heldLead, undefined);
  assert.equal(record().waiting.length, 0);
  assert.equal(createErrors().length, 1);
  assert.match(createErrors()[0], failure);
  t.diagnostic(
    `first attempt: ${createErrors()[0]}, capacity kicks=${capacityKicks}, lead unbound, waiting=0`,
  );
  await probeCatalog();
  t.diagnostic('Codex probe after failure: ready, default=probe-model');

  const sendFollowup = () => send({ type: 'project.message', projectId, text: followup });
  const sendReport = async () => {
    const taskId = 'T1';
    const workerId = 'W1';
    const appSessionId = 'synthetic-worker';
    const title = 'Check synthetic artifact';
    const planVersion = await projects.writeFile(
      projectId,
      'PLAN.md',
      [
        '# PLAN',
        `goal: ${goal}`,
        `## ${taskId}: ${title}`,
        'owner: builder',
        'harness: droid',
        'order: 1',
        'depends on: none',
        'done when: Artifact verified',
        'assumptions: none',
        '',
      ].join('\n'),
    );
    const { settle } = await projects.admitWorker(projectId, taskId, {
      workerId,
      appSessionId,
      label: 'builder',
      harness: 'droid',
      model: 'probe-worker',
      worktree: h.home,
      branch: 'synthetic-worker',
      planVersion,
      checkCurrent: () => {},
      brief: {
        taskId,
        title,
        fields: {
          goal,
          'your words': goal,
          task: title,
          'done when': 'Artifact verified',
          context: 'Synthetic input',
          'already decided': 'None',
          'may touch': 'None',
          'needs a yes': 'None',
          'when done': 'Report',
        },
      },
    });
    await settle('accepted');
    const assignmentId = record()
      .tasks.find(({ id }) => id === taskId)
      ?.workers.find(({ id }) => id === workerId)?.assignmentId;
    assert.ok(assignmentId);
    const server = createProjectMcpServer(
      { role: 'worker', projectId, taskId, workerId },
      projects,
      {
        currentAttempt: () => ({ appSessionId, assignmentId, harness: 'droid' }),
      },
    );
    const result = JSON.parse(
      await toolCaller(server)('report', { status: 'blocked', message: reportMessage }),
    );
    assert.equal(result.sent, true);
    assert.match(
      (await projects.readFile(projectId, 'tasks/T1/HANDOFF.md')).content,
      /status: blocked/,
    );
    t.diagnostic(`worker report: sent=${result.sent}, HANDOFF.md saved`);
  };
  const setTimer = () =>
    projects.setWake(projectId, {
      kind: 'time',
      at: Date.now() + 250,
      note: timerNote,
    });
  return {
    record,
    launches,
    turns,
    createErrors,
    problems,
    send,
    sendFollowup,
    sendReport,
    setTimer,
    projectId,
  };
}

test(
  'records all three wake paths and verifies explicit recovery',
  { timeout: 20_000 },
  async (t) => {
    const p = await isolatedProject(t);
    const stillStalled = async (label: string, kinds: string[]) => {
      // After one refusal, a newly armed delivery would wait 1000 ms.
      await sleep(1250);
      const { lead, inbox, waiting } = p.record();
      assert.equal(p.launches().length, 1);
      assert.equal(p.turns().length, 0);
      assert.equal(lead.appSessionId, undefined);
      assert.equal(waiting.length, 0);
      assert.equal(p.problems.length, 1);
      assert.equal(p.createErrors().length, 1);
      assert.deepEqual(
        inbox.map(({ kind }) => kind),
        kinds,
      );
      t.diagnostic(`${label}: launches=1, turns=0, inbox=${kinds.join(',')}, waiting=0`);
    };
    await p.sendFollowup();
    await stillStalled('project.message ok', ['message', 'message']);
    await p.sendReport();
    await stillStalled('report accepted', ['message', 'message', 'report']);
    await p.setTimer();
    await t.waitFor(
      () => {
        assert.equal(p.record().wakes.length, 0);
        assert.equal(p.record().inbox.at(-1)?.kind, 'time');
      },
      { timeout: 3000 },
    );
    await stillStalled('timer fired', ['message', 'message', 'report', 'time']);

    await p.send({
      type: 'project.lead.set',
      projectId: p.projectId,
      lead: { provider: 'codex', modelId: 'probe-model' },
    });
    await t.waitFor(
      () => {
        assert.equal(p.turns().length, 1);
        assert.equal(p.record().inbox.length, 0);
      },
      { timeout: 5000 },
    );
    assert.deepEqual(
      p.launches().map(({ fail }) => fail),
      [true, false],
    );
    assert.ok(p.record().lead.appSessionId);
    const prompt = JSON.stringify(p.turns()[0].params);
    for (const text of [goal, followup, reportMessage, timerNote])
      assert.ok(prompt.includes(text), text);
    t.diagnostic('project.lead.set ok: launches=2, turns=1, inbox=0; all four texts reached Codex');
  },
);

test(
  'a fresh message starts the recovered provider after one rejected launch',
  { timeout: 10_000 },
  async (t) => {
    const p = await isolatedProject(t);
    await p.sendFollowup();
    await sleep(1500);
    assert.equal(p.launches().length, 2, 'A fresh message should make a second startup attempt');
    assert.ok(p.record().lead.appSessionId);
    assert.equal(p.turns().length, 1);
  },
);
