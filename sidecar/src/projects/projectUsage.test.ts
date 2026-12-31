import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderKind, SessionSummary } from '@droidex/protocol';

import type { PersistedChildSession } from '../history.js';
import { DroidSettingsIngest } from '../usage/DroidSettingsIngest.js';
import { UsageDatabase } from '../usage/UsageDatabase.js';
import { UsageIngest } from '../usage/UsageIngest.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';
import { type ProjectUsagePort, readProjectUsage } from './projectUsage.js';
import type { ProjectTask, ProjectWorker } from './types.js';

const at = '2026-12-01T10:00:00.000Z';
const lines = (records: unknown[]) =>
  records.map((record) => `${JSON.stringify(record)}\n`).join('');

/** One answered request in a Claude Code transcript. */
const claude = (
  sessionId: string,
  id: string,
  input: number,
  output: number,
  stop: string | null = 'end_turn',
) => ({
  type: 'assistant',
  sessionId,
  requestId: id,
  timestamp: at,
  message: {
    id,
    model: 'claude-opus-5-5',
    stop_reason: stop,
    usage: { input_tokens: input, output_tokens: output },
  },
});

const codex = (thread: string, input: number, output: number) => [
  { type: 'session_meta', timestamp: at, payload: { id: thread, timestamp: at } },
  { type: 'turn_context', timestamp: at, payload: { model: 'gpt-6.2-sol' } },
  {
    type: 'event_msg',
    timestamp: at,
    payload: {
      type: 'token_count',
      info: { last_token_usage: { input_tokens: input, output_tokens: output } },
    },
  },
];

test('a Project counts each of its own records once, and nobody else’s', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'project-usage-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = async (name: string) => {
    await mkdir(join(root, name), { recursive: true });
    return join(root, name);
  };
  const [claudeLogs, codexLogs, droidLogs, turnLogs] = await Promise.all(
    ['claude', 'codex', 'droid', 'turns'].map(folder),
  );
  const tree = (task: string) => join(root, 'worktrees', task);

  const chats = new Map<string, SessionSummary>();
  const chat = (
    appSessionId: string,
    provider: ProviderKind,
    cwd = root,
    rest: Partial<SessionSummary> = {},
  ) =>
    chats.set(appSessionId, {
      appSessionId,
      provider,
      cwd,
      ...rest,
    } as SessionSummary);
  chat('lead', 'claude');
  // A Codex chat's own ids never reach the ledger: its thread id is the resume handle.
  chat('old-lead', 'codex', root, { providerSessionId: 'old-lead', resumeId: 'thread-old-lead' });
  // Compacted twice.
  chat('w1-new', 'claude', tree('T1'), {
    providerSessionId: 'w1-c',
    compactedFromProviderSessionIds: ['w1-a', 'w1-b'],
  });
  // Replaced by a restart: one on the Project's list, one only known by its worktree.
  chat('w1-listed', 'claude', tree('T1'));
  chat('w1-unlisted', 'claude', tree('T1'), { projectTools: 'worker' as never });
  chat('w2', 'codex', tree('T2'), { providerSessionId: 'w2', resumeId: 'thread-w2' });
  chat('w3', 'devin', tree('T2'));
  chat('w4', 'droid', tree('T3'));
  chat('other-lead', 'claude');
  chat('bot', 'claude');
  chat('ordinary', 'claude', tree('T1'));

  await writeFile(
    join(claudeLogs, 'project.jsonl'),
    lines([
      claude('lead', 'm1', 100, 10),
      // Streamed, then finished: the finished counts replace the partial ones.
      claude('w1-a', 'm2', 1, 1, null),
      claude('w1-a', 'm2', 200, 20),
      claude('w1-b', 'm3', 300, 30),
      claude('w1-c', 'm4', 400, 40),
      claude('w1-listed', 'm5', 500, 50),
      claude('w1-unlisted', 'm6', 600, 60),
      claude('other-lead', 'm7', 7000, 700),
      claude('bot', 'm8', 8000, 800),
      claude('ordinary', 'm9', 9000, 900),
    ]),
  );
  // A fork copies its parent's messages into a second transcript.
  await writeFile(join(claudeLogs, 'fork.jsonl'), lines([claude('lead', 'm1', 100, 10)]));
  for (const [thread, input, output] of [
    ['thread-old-lead', 700, 70],
    ['thread-w2', 800, 80],
    ['thread-w2-subagent', 900, 90],
  ] as const)
    await writeFile(
      join(codexLogs, `rollout-${thread}.jsonl`),
      lines(codex(thread, input, output)),
    );
  const transcript = join(droidLogs, 'w4.jsonl');
  await writeFile(transcript, '');
  await writeFile(
    join(droidLogs, 'w4.settings.json'),
    JSON.stringify({
      model: 'glm-5',
      tokenUsage: {
        inputTokens: 1000,
        outputTokens: 100,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        thinkingTokens: 0,
      },
    }),
  );

  const database = new UsageDatabase({ databasePath: join(root, 'usage.sqlite'), timeZone: 'UTC' });
  const ingest = new UsageIngest({
    database,
    roots: [
      { parserName: 'claude-code', path: claudeLogs },
      { parserName: 'codex', path: codexLogs },
      { parserName: 'turn-log', path: turnLogs },
    ],
  });
  const droid = new DroidSettingsIngest({ store: database, roots: [droidLogs] });
  t.after(async () => {
    await ingest.close();
    droid.close();
    database.close();
  });
  await ingest.reconcile();
  await droid.reconcile();

  const projectsRoot = await folder('projects');
  const open = () => ProjectService.open(projectsRoot, () => undefined);
  let projects = await open();
  const create = async (name: string) =>
    (
      await projects.create({
        name,
        goal: 'Ship',
        cwd: root,
        lead: { provider: 'claude' },
      })
    ).id;
  const id = await create('Alpha');
  const otherId = await create('Beta');
  const worker = (number: number, harness: ProviderKind, task: string, appSessionId: string) =>
    ({
      id: `W${String(number)}`,
      label: 'builder',
      harness,
      appSessionId,
      state: 'done',
      worktree: tree(task),
    }) as ProjectWorker;
  const task = (taskId: string, ...workers: ProjectWorker[]): ProjectTask => ({
    id: taskId,
    title: taskId,
    state: 'working',
    workers,
  });
  await new ProjectStore(join(projectsRoot, 'records.json')).save([
    {
      ...projects.leadRecord(id),
      lead: { provider: 'claude', appSessionId: 'lead' },
      earlierLeads: [{ provider: 'codex', appSessionId: 'old-lead' }],
      tasks: [
        task('T1', worker(1, 'claude', 'T1', 'w1-new')),
        task('T2', worker(2, 'codex', 'T2', 'w2'), worker(3, 'devin', 'T2', 'w3')),
        task('T3', worker(4, 'droid', 'T3', 'w4')),
      ],
      archivedAt: Date.now(),
    },
    {
      ...projects.leadRecord(otherId),
      lead: { provider: 'claude', appSessionId: 'other-lead' },
    },
  ]);
  await writeFile(
    join(projectsRoot, 'access.json'),
    JSON.stringify({ upgraded: true, formerChats: { 'w1-listed': id } }),
  );
  projects = await open();

  const port: ProjectUsagePort = {
    chats: () => [...chats.values()],
    subagents: (appSessionId) =>
      appSessionId === 'w2'
        ? [{ providerSessionId: 'thread-w2-subagent' } as PersistedChildSession]
        : [],
    transcriptPath: (sessionId) => (sessionId === 'w4' ? transcript : undefined),
    ledger: (sessionIds) =>
      Promise.resolve({ rows: database.sessionUsage(sessionIds), sync: 'ready' }),
  };
  const usage = await readProjectUsage(projects, id, port);
  const byName = <T extends { tokens: number | null }>(rows: T[], name: (row: T) => string) =>
    Object.fromEntries(rows.map((row) => [name(row), row.tokens]));

  assert.deepEqual(
    byName(usage.parts, (row) => row.part),
    {
      // lead 110 and the replaced Codex lead 770
      lead: 880,
      // compactions 220 + 330 + 440, restarts 550 + 660
      T1: 2200,
      // Codex 880 and its subagent 990; Devin keeps no record
      T2: 1870,
      T3: 1100,
    },
  );
  assert.equal(usage.total, 880 + 2200 + 1870 + 1100);
  assert.deepEqual(
    byName(usage.agents, (row) => row.harness),
    {
      claude: 2310,
      codex: 2640,
      droid: 1100,
      devin: null,
    },
  );
  assert.deepEqual(
    byName(usage.models, (row) => `${row.harness} ${row.model ?? ''}`),
    {
      'claude claude-opus-5-5': 2310,
      'codex gpt-6.2-sol': 2640,
      'droid glm-5': 1100,
    },
  );
  assert.equal(usage.unrecorded, 1);
  assert.equal(usage.partial, false);
  assert.equal((await readProjectUsage(projects, otherId, port)).total, 7700);
});
