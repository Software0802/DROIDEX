// Runs in a copy of 6378f525b (1.8.4-preview.9): it reads the notes the old build wrote.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';

import { project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { changeProjectContext, packText, readProjectContext } from './projectStartPack.js';

const file = process.env.T147_OLD_NOTES;
assert.ok(file, 'T147_OLD_NOTES names the notes the old build wrote');
const old = JSON.parse(readFileSync(file, 'utf8')) as {
  title: string;
  text: string;
  path: string;
  content: string;
}[];

async function upgraded(t: TestContext) {
  const p = await project(t);
  await p.call('update_plan', { reason: 'Divide the work', tasks: tasks.slice(0, 1) });
  for (let i = 1; i <= 80; i++)
    await p.service.writeFile(p.id, `notes/note${i === 1 ? '' : `-${String(i)}`}.md`, 'by T9 (Codex), 1:00 PM\n\n旧内容');
  for (const { path, content } of old) await p.service.writeFile(p.id, path, content);
  await p.call('start_agent', start);
  const found = p.service.leadRecord(p.id).tasks[0].workers[0];
  assert.ok(found.appSessionId && found.assignmentId);
  const { appSessionId, assignmentId } = found;
  const role = { projectId: p.id, role: 'worker', taskId: 'T1', workerId: found.id } as const;
  const worker = toolCaller(
    createProjectMcpServer(role, p.service, {
      currentAttempt: () => ({ appSessionId, assignmentId, harness: 'codex' }),
    }),
  );
  const context = () => readProjectContext(p.service, p.id);
  const titles = async () => new Map((await context()).notes.map(({ path, title }) => [path, title]));
  return { ...p, worker, context, titles };
}

test('REPRODUCED: an old note shows its file name as its title', async (t) => {
  const { titles, context } = await upgraded(t);
  const shown = await titles();
  const expected = {
    'notes/note-82.md': 'Note 82',
    'notes/note-81.md': 'Note 81',
    'notes/ubuntu-droidex-codex.md': 'Ubuntu droidex codex',
    'notes/ubuntu-4.md': 'Ubuntu 4',
    'notes/ubuntu-3.md': 'Ubuntu 3',
    'notes/pr-quality-deps-pr.md': 'Pr quality deps pr',
    'notes/pr-5.md': 'Pr 5',
    'notes/fix-pr-51-keep-notes.md': 'Fix pr 51 keep notes',
  };
  for (const [path, title] of Object.entries(expected)) assert.equal(shown.get(path), title);
  assert.match(packText((await context()).every), /- notes\/note-82\.md: Note 82, by Build T1, about \d+ tokens/);
});

test('a note written now keeps its Chinese title; only the file name loses it', async (t) => {
  const { worker, titles, read } = await upgraded(t);
  const write = (title: string) => worker('write_note', { title, text: '正文。' });
  assert.equal(await write('搬家后先核对版本'), '{"path":"notes/note-83.md"}');
  assert.equal(await write('Ubuntu：重启后再跑'), '{"path":"notes/ubuntu-5.md"}');
  const shown = await titles();
  assert.equal(shown.get('notes/note-83.md'), '搬家后先核对版本');
  assert.equal(shown.get('notes/ubuntu-5.md'), 'Ubuntu：重启后再跑');
  assert.match((await read('notes/note-83.md')).content, /\n\n# 搬家后先核对版本\n\n正文。$/);
});

test('WANTED: an old note shows what it says, and nothing it is known by changes', async (t) => {
  const { id, service, worker, titles, context, read } = await upgraded(t);
  await changeProjectContext(service, id, { kind: 'pin', path: 'notes/note-82.md', pinned: true });
  const shown = await titles();
  const wanted = {
    'notes/note-82.md': '升级后先看替换日志，再打开项目。',
    'notes/pr-4.md': '合并后清理分支和工作树。',
    'notes/pr-5.md': '冲突：先合目标分支再测。',
    'notes/ubuntu-3.md': '限制并发',
    'notes/ubuntu-4.md': '先别跑重活。',
  };
  for (const [path, title] of Object.entries(wanted)) assert.equal(shown.get(path), title);
  for (const { path, content } of old) assert.equal((await read(path)).content, content);
  const { every } = await context();
  assert.ok(every.some(({ path }) => path === 'notes/note-82.md'), 'the pin holds');
  assert.match(await worker('read_team', { file: 'note', name: 'notes/note-82.md' }), /替换日志/);
});

test('MEASURED: what 300 old notes add to every first message', async (t) => {
  const p = await project(t);
  const line = '这是一条用来估算长度的合成笔记，第一行写得比较长，用来看看清单会因此变大多少，超过上限的部分应当被截断。';
  for (let i = 1; i <= 300; i++)
    await p.service.writeFile(p.id, `notes/note-${String(i)}.md`, `by T1 (Codex), 1:00 PM\n\n${line}\n\n更多内容`);
  const { every } = await readProjectContext(p.service, p.id);
  const index = every.find(({ kind }) => kind === 'index');
  t.diagnostic(`300 notes: index about ${String(index?.tokens)} tokens; ${String(index?.text.split('\n').at(-1))}`);
});
