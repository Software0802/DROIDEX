import assert from 'node:assert/strict';
import { symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { approxTokens } from '../library/approxTokens.js';
import { project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import {
  changeProjectContext,
  packText,
  readProjectContext,
  searchNotes,
} from './projectStartPack.js';

/** A Project whose workers' first messages are kept. */
async function launches(t: TestContext) {
  const p = await project(t);
  await p.call('update_plan', { reason: 'Divide the work', tasks: tasks.slice(0, 3) });
  const sent = new Map<string, string>();
  const startWorker = p.port.startWorker;
  p.port.startWorker = (input, bind) =>
    startWorker(input, async (assignment) => {
      const message = await bind(assignment);
      sent.set(input.taskId, message);
      return message;
    });
  const context = () => readProjectContext(p.service, p.id);
  const change = (value: Parameters<typeof changeProjectContext>[2]) =>
    changeProjectContext(p.service, p.id, value);
  const brief = async (task: string) => (await p.read(`tasks/${task}/BRIEF.md`)).content;
  function worker(taskId: string) {
    const found = p.service.leadRecord(p.id).tasks.find(({ id }) => id === taskId)?.workers[0];
    assert.ok(found?.appSessionId && found.assignmentId);
    const { appSessionId, assignmentId } = found;
    const role = { projectId: p.id, role: 'worker', taskId, workerId: found.id } as const;
    return toolCaller(
      createProjectMcpServer(role, p.service, {
        currentAttempt: () => ({ appSessionId, assignmentId, harness: 'codex' }),
      }),
    );
  }
  return { ...p, sent, context, change, brief, worker };
}

test('a worker is sent the text the Context page shows and counts, and a pin reaches the next one', async (t) => {
  const { call, change, context, brief, sent } = await launches(t);
  await call('remember', { section: 'rules', text: '升级时不丢任何消息' });
  await change({ kind: 'remember', text: 'Tests need the database up' });
  await change({ kind: 'note', title: 'Words we use', body: 'A lead plans.' });
  await call('start_agent', start);

  const before = await context();
  assert.equal(sent.get('T1'), `${await brief('T1')}\n\n${packText(before.every)}`);
  assert.equal(before.tokens, approxTokens(packText(before.every)));
  assert.match(sent.get('T1') ?? '', /- 升级时不丢任何消息[\s\S]*- Tests need the database up/);
  assert.match(sent.get('T1') ?? '', /notes\/words-we-use\.md: Words we use, by You/);
  assert.doesNotMatch(sent.get('T1') ?? '', /A lead plans/);

  await change({ kind: 'pin', path: 'notes/words-we-use.md', pinned: true });
  const after = await context();
  await call('start_agent', { ...start, task: 'T2' });
  assert.equal(sent.get('T2'), `${await brief('T2')}\n\n${packText(after.every)}`);
  assert.match(sent.get('T2') ?? '', /## Note: Words we use[\s\S]*A lead plans\./);
  assert.doesNotMatch(sent.get('T1') ?? '', /A lead plans/);

  // Restarting a worker sends what every task starts with now.
  await change({ kind: 'forget', text: 'Tests need the database up：Tests need the database up' });
  await call('interrupt_agent', { task: 'T1', mode: 'end', reason: 'Restart' });
  await call('start_agent', { ...start, worker: 'W1' });
  const restarted = sent.get('T1') ?? '';
  assert.ok(restarted.startsWith('You are continuing T1/W1.'));
  assert.ok(restarted.endsWith(packText((await context()).every)));
  assert.doesNotMatch(restarted, /database up/);
});

test('the first message is exactly the brief and this Project’s first layer', async (t) => {
  const { call, change, brief, sent, service, root, id, read } = await launches(t);
  const other = await service.create({
    name: 'Other',
    goal: 'Elsewhere',
    cwd: root,
    lead: { provider: 'claude' },
  });
  const theirs = (value: Parameters<typeof changeProjectContext>[2]) =>
    changeProjectContext(service, other.id, value);
  await theirs({ kind: 'remember', text: 'Only the other Project knows this' });
  await theirs({ kind: 'note', title: 'Their note', body: 'Private.' });
  await theirs({ kind: 'pin', path: 'notes/their-note.md', pinned: true });

  await call('remember', { section: 'rules', text: 'Keep it small' });
  await change({ kind: 'remember', text: 'Tests need the database up' });
  await change({ kind: 'note', title: 'Given', body: 'Everyone reads this.' });
  await change({ kind: 'note', title: 'Asked', body: 'Opened on demand.' });
  await change({ kind: 'pin', path: 'notes/given.md', pinned: true });
  // Another task's own file stays inside that task.
  await service.writeFile(
    id,
    'tasks/T2/HANDOFF.md',
    '# T2 handoff\nstatus: done\nupdated: today\nsummary: Only T2 reads this.\n',
  );
  await call('start_agent', start);

  const tokens = async (path: string) => String(approxTokens((await read(path)).content));
  assert.equal(
    sent.get('T1'),
    [
      await brief('T1'),
      '## Instructions\n\n- Keep it small',
      '## Memory\n\n- Tests need the database up：Tests need the database up',
      `## Note: Given (notes/given.md)\n\n${(await read('notes/given.md')).content.trim()}`,
      [
        '## Open only when your task needs it',
        '',
        'Use read_team with file "plan", or file "note" and the path as name.',
        `- PLAN.md, about ${await tokens('PLAN.md')} tokens`,
        `- notes/asked.md: Asked, by You, about ${await tokens('notes/asked.md')} tokens`,
      ].join('\n'),
    ].join('\n\n'),
  );
});

test('a Project with nothing written yet has nothing to add to a brief', async (t) => {
  const { service, root } = await launches(t);
  const empty = await service.create({
    name: 'Empty',
    goal: 'Nothing yet',
    cwd: root,
    lead: { provider: 'claude' },
  });
  const { every, tokens } = await readProjectContext(service, empty.id);
  assert.equal(packText(every), '');
  assert.equal(tokens, 0);
});

test('a worker saves the same memory format and reads the task text without the original', async (t) => {
  const { call, context, worker } = await launches(t);
  await call('start_agent', start);
  const member = worker('T1');
  const original = 'Default port: Use port 4100 for the test server.';
  const text = 'Default port：Use port 4100 for the test server.';
  await member('remember', { text: original, category: 'environment' });
  const stored = await context();
  assert.deepEqual(stored.memory, [text]);
  assert.equal(stored.memoryDetails?.[text]?.original, original);
  assert.equal(stored.memoryDetails?.[text]?.category, 'environment');
  const team = await member('read_team', { file: 'team' });
  assert.ok(team.includes(text));
  assert.doesNotMatch(team, /droidex-memory|Default port: /);
});

test('a task lists the notes, opens one, and keeps its brief whole when the rest is long', async (t) => {
  const { call, change, brief, worker, service, id, read: file } = await launches(t);
  // TEAM.md past what one read returns, as a long-running Project's can grow.
  const team = await file('TEAM.md');
  const lines = Array.from({ length: 20 }, (_, i) => `- ${String(i)} ${'x'.repeat(2_000)}`);
  await service.writeFile(
    id,
    'TEAM.md',
    team.content.replace('## Decisions', ['## Decisions', ...lines].join('\n')),
    team.version,
  );
  await change({ kind: 'note', title: 'Long note', body: 'word '.repeat(2_000) });
  await call('start_agent', start);
  const read = worker('T1');

  const all = JSON.parse(await read('read_team', { file: 'all' })) as {
    files: { path: string; content: string }[];
  };
  assert.equal(all.files[0].path, 'tasks/T1/workers/W1/BRIEF.md');
  assert.equal(all.files[0].content, await brief('T1'));
  const list = await read('read_team', { file: 'notes' });
  assert.match(list, /notes\/long-note\.md: Long note, by You/);
  assert.doesNotMatch(list, /word word/);
  assert.match(await read('read_team', { file: 'note', name: 'long-note' }), /word word/);
  await read('read_team', { file: 'note', name: '../TEAM.md' }, /is not a Project file/);
});

test('instructions that cannot be read stop the count instead of reading as none', async (t) => {
  const { id, root, context, change, call, service } = await launches(t);
  await call('remember', { section: 'rules', text: 'Keep it small' });
  const folder = join(root, id);

  // Edited by hand into a shape DROIDEX cannot parse, it still reaches the task whole.
  await writeFile(join(folder, 'TEAM.md'), '# TEAM\n\nKeep it small, please.\n');
  const raw = await context();
  assert.match(packText(raw.every), /Keep it small, please\./);
  assert.equal(raw.teamVersion, undefined);

  await writeFile(join(root, 'elsewhere.md'), 'private');
  await unlink(join(folder, 'TEAM.md'));
  await symlink(join(root, 'elsewhere.md'), join(folder, 'TEAM.md'));
  await assert.rejects(context(), /must not link/);
  assert.equal(service.read(id).name, 'Release');
  await assert.rejects(
    change({ kind: 'note', path: 'notes/missing.md', title: 'x', body: 'y' }),
    /does not exist/,
  );
});

test('the user edits their own words only, and from the version they read', async (t) => {
  const { context, change, call, worker } = await launches(t);
  await call('start_agent', start);
  await worker('T1')('write_note', { title: 'Findings', text: 'The store is JSON.' });
  await assert.rejects(
    change({ kind: 'note', path: 'notes/findings.md', title: 'Mine', body: 'Changed' }),
    /Only your own notes/,
  );
  const note = (await context()).notes.find(({ path }) => path === 'notes/findings.md');
  assert.equal(note?.title, 'Findings');
  assert.equal(note?.by, 'Build T1');

  const { teamVersion } = await context();
  assert.ok(teamVersion);
  await call('remember', { section: 'rules', text: 'Written by the lead meanwhile' });
  await assert.rejects(
    change({ kind: 'instructions', text: 'Mine', baseVersion: teamVersion }),
    /changed since you read it/,
  );
  const next = (await context()).teamVersion ?? '';
  await change({ kind: 'instructions', text: '- First\n  carried on\nSecond', baseVersion: next });
  assert.equal((await context()).instructions, 'First\n  carried on\nSecond');
});

test('an older note reads by its first sentence on the page, and a task is told no more than before', async (t) => {
  const { context, change, service, id } = await launches(t);
  const write = (path: string, body: string) =>
    service.writeFile(id, path, `by T1 (Codex), 5:00 PM\n\n${body}`);
  await write('notes/note-82.md', '升级到 1.8.4 后先看替换日志。再打开项目。\n');
  await write('notes/note.md', '');

  const before = await context();
  const titles = () => before.notes.map(({ title }) => title);
  assert.ok(titles().includes('升级到 1.8.4 后先看替换日志'));
  assert.ok(titles().includes('Untitled note'));
  assert.match(packText(before.every), /notes\/note-82\.md: Note 82, by/);
  assert.doesNotMatch(packText(before.every), /替换日志/);

  // The list carries no one else's words, so they are searched where they are.
  assert.ok(before.notes.every(({ body }) => body === undefined));
  assert.deepEqual(await searchNotes(service, id, '打开项目'), ['notes/note-82.md']);

  await change({ kind: 'pin', path: 'notes/note-82.md', pinned: true });
  const pinned = (await context()).every.find(({ path }) => path === 'notes/note-82.md');
  assert.equal(pinned?.title, '升级到 1.8.4 后先看替换日志');
  assert.ok(pinned.text.startsWith('## Note: Note 82 (notes/note-82.md)\n'));
});
