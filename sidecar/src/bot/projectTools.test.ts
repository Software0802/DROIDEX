import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { wakePrompt } from '../projects/projectMessages.js';
import { toolCaller } from '../testing/leadToolFixture.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';
import { BotService } from './BotService.js';
import { homeToolHandlers, type HomeToolContext } from './botTools.js';
import { FolderGrantError } from './childFolder.js';

test('Bot starts a Project in a folder the user opened, and its words reach the lead as its own', async (t) => {
  const { h, runtime, projects, id: running, server } = await runningWorker(t);
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-projects-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const watched: string[] = [];
  const service = await BotService.open(directory, () => undefined);
  const botId = service.peek((record) => record.botId);
  const reaches = (projectId: string, id: string) =>
    projects.reach(projectId, { by: 'bot', botId: id });
  const tools = homeToolHandlers({
    service,
    requireCurrent: () => undefined,
    turn: () => ({ deliveryId: 'delivery', memoryRevision: 0 }),
    host: {
      projects: () => ({ projects, runtime }),
      leadSaid: () => Promise.resolve('Planned.'),
      loginStatus: ({ provider }: { provider: string }) =>
        Promise.resolve({ readiness: provider === 'droid' ? 'ready' : 'missing', models: [] }),
    },
    children: {
      enterFolder: (folder: string) =>
        folder.endsWith('private')
          ? Promise.reject(new FolderGrantError(folder))
          : Promise.resolve(),
    },
    news: {
      follow: (id: string) => {
        watched.push(id);
        return Promise.resolve('w');
      },
    },
  } as unknown as HomeToolContext);
  const start = { name: 'Site', goal: 'Ship the site', lead: { harness: 'droid' } };
  await assert.rejects(
    tools.project_start({ ...start, lead: { harness: 'codex' }, folder: join(h.home, 'private') }),
    /Codex is not ready/,
  );
  await assert.rejects(
    tools.project_start({ ...start, folder: join(h.home, 'private') }),
    /has not let you work in/,
  );
  const { projectId } = (await tools.project_start({ ...start, folder: h.home })) as {
    projectId: string;
  };
  // Every Bot reaches what a Bot started, a later one too; chats and Projects do not.
  assert.deepEqual(watched, [projectId]);
  for (const id of [botId, 'another-bot', 'a-later-bot'])
    assert.equal(reaches(projectId, id), 'message', id);
  assert.equal(projects.reach(projectId, { by: 'chat' }), 'none');
  assert.equal(projects.reach(projectId, { by: 'project', projectId: running }), 'none');
  await projects.setAccess(projectId, { kind: 'bot', botId, reach: 'none' });
  await assert.rejects(tools.project_read({ projectId }), /no longer exists/);
  assert.deepEqual(
    [botId, 'another-bot', 'a-later-bot'].map((id) => reaches(projectId, id)),
    ['none', 'message', 'message'],
  );
  await projects.setAccess(projectId, { kind: 'bot', botId, reach: 'message' });
  assert.equal(reaches(projectId, botId), 'message');
  const inbox = () => projects.leadRecord(projectId).inbox;
  assert.deepEqual(
    inbox().map(({ kind, text }) => ({ kind, text })),
    [{ kind: 'bot', text: 'Ship the site' }],
  );
  const told = wakePrompt(inbox());
  assert.match(told, /its words approve nothing/);
  assert.match(told, /Bot sent a message \(wake/);
  assert.doesNotMatch(told, /The user sent a message \(wake/);

  const { waitingId } = await projects.askQuestion(
    projectId,
    'Which database?',
    ['Postgres', 'SQLite'],
    undefined,
    () => undefined,
  );
  const { project } = (await tools.project_read({ projectId })) as {
    project: { waiting: { waitingId: string }[] };
  };
  assert.equal(project.waiting[0]?.waitingId, waitingId);
  await tools.project_send({ projectId, text: 'SQLite', waitingId });
  assert.match(inbox().at(-1)?.text ?? '', /You asked: Which database\?\nBot answered: SQLite/);
  await assert.rejects(
    tools.project_send({ projectId, text: 'SQLite', waitingId }),
    /no longer waiting/,
  );

  // One the user made is closed to every Bot until they open it.
  assert.deepEqual(
    [botId, 'a-later-bot'].map((id) => reaches(running, id)),
    ['none', 'none'],
  );
  // A step only the user approves stays theirs.
  await projects.setAccess(running, { kind: 'bot', botId, reach: 'message' });
  const step = { kind: 'deploy', what: 'ship it', command: 'deploy --prod', why: 'Release day' };
  await toolCaller(server)('request_gate', step);
  const [gate] = projects.leadRecord(running).waiting;
  const read = JSON.stringify(await tools.project_read({ projectId: running }));
  assert.match(read, /wants to deploy/);
  assert.doesNotMatch(read, /deploy --prod/);
  await assert.rejects(
    tools.project_send({ projectId: running, text: 'Approve', waitingId: gate.id }),
    /Only the user approves this/,
  );
  assert.deepEqual(projects.leadRecord(running).waiting, [gate]);
});
