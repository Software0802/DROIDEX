// Runs in a copy of 56ffb3efd (1.8.4-preview.7): the old write_note names and stores synthetic notes.
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import { createProjectMcpServer } from './projectMcpServer.js';

const out = process.env.T147_OLD_NOTES;
assert.ok(out, 'T147_OLD_NOTES names the file to write');

// [title the model gives, first line of its text, path the program must choose]
const cases: [title: string, text: string, path: string][] = [
  ['替换前先等窗口退出', '替换应用前要等窗口和后台进程都退出。', 'notes/note-81.md'],
  ['升级后先看替换日志', '升级后先看替换日志，再打开项目。', 'notes/note-82.md'],
  ['PR 合并前先补跑检查', '合并前在本机补跑依赖检查。', 'notes/pr.md'],
  ['PR 的说明怎么写', '说明先写结论。', 'notes/pr-2.md'],
  ['PR 只从 fork 开', '从自己的仓库开。', 'notes/pr-fork.md'],
  ['PR 检查会跑两遍', '检查会跑两遍，看第二遍。', 'notes/pr-3.md'],
  ['PR 合并后清理分支', '- 合并后清理分支和工作树。', 'notes/pr-4.md'],
  ['PR 冲突先合目标分支', '**冲突**：先合目标分支再测。', 'notes/pr-5.md'],
  ['Ubuntu 服务器会重启', '服务器满载会重启。', 'notes/ubuntu.md'],
  ['Ubuntu 上没有桌面', '界面测试要用虚拟屏幕。', 'notes/ubuntu-2.md'],
  ['给 Ubuntu 限制并发', '## 限制并发\n\n最多八个线程。', 'notes/ubuntu-3.md'],
  ['Ubuntu：先别跑重活', '1. 先别跑重活。', 'notes/ubuntu-4.md'],
  ['Ubuntu 上给 DROIDEX 装 Codex', '安装后要重开终端。', 'notes/ubuntu-droidex-codex.md'],
  ['PR 的 quality:deps 要在开 PR 前补跑', '漏跑会在线上失败。', 'notes/pr-quality-deps-pr.md'],
  ['Fix PR #51: Keep Notes', 'Plain English text.', 'notes/fix-pr-51-keep-notes.md'],
];

async function everyText(folder: string): Promise<string> {
  const files = await readdir(folder, { recursive: true, withFileTypes: true });
  const texts = files
    .filter((file) => file.isFile())
    .map((file) => readFile(join(file.parentPath, file.name), 'utf8'));
  return (await Promise.all(texts)).join('\n');
}

async function writer(t: Parameters<typeof project>[0]) {
  const p = await project(t);
  await p.call('update_plan', { reason: 'Divide the work', tasks: tasks.slice(0, 1) });
  await p.call('start_agent', start);
  const worker = p.service.leadRecord(p.id).tasks[0].workers[0];
  assert.ok(worker.appSessionId && worker.assignmentId);
  const { appSessionId, assignmentId } = worker;
  const role = { projectId: p.id, role: 'worker', taskId: 'T1', workerId: worker.id } as const;
  const call = toolCaller(
    createProjectMcpServer(role, p.service, {
      currentAttempt: () => ({ appSessionId, assignmentId, harness: 'codex' }),
    }),
  );
  return { ...p, write: (title: string, text: string) => call('write_note', { title, text }) };
}

test('the old build names notes from the ASCII left in the title and keeps no title', async (t) => {
  const { root, id, service, read, write } = await writer(t);
  // One task may write twenty notes, so the first eighty are seeded under the names it would pick.
  for (let i = 1; i <= 80; i++)
    await service.writeFile(id, `notes/note${i === 1 ? '' : `-${String(i)}`}.md`, 'by T9 (Codex), 1:00 PM\n\n旧内容');

  const saved: { title: string; text: string; path: string; content: string }[] = [];
  for (const [title, text, path] of cases) {
    assert.equal(await write(title, text), JSON.stringify({ path }), title);
    const { content } = await read(path);
    assert.match(content, /^by T1 \(Codex\), [^\n]+\n\n/);
    assert.equal(content.slice(content.indexOf('\n\n') + 2), text);
    saved.push({ title, text, path, content });
  }
  const stored = await everyText(root);
  assert.ok(stored.includes('升级后先看替换日志，再打开项目。'));
  for (const title of ['替换前先等窗口退出', 'PR 冲突先合目标分支', 'Ubuntu：先别跑重活'])
    assert.ok(!stored.includes(title), `${title} is nowhere in the Project's files`);
  await writeFile(out, `${JSON.stringify(saved, null, 2)}\n`);
});

test('a number in the title and a collision number look the same', async (t) => {
  const { write } = await writer(t);
  assert.equal(await write('PR #5 已合入', '已合入。'), '{"path":"notes/pr-5.md"}');
});

test('a collision takes the first free number, so it is not a count', async (t) => {
  const { write } = await writer(t);
  const paths: string[] = [];
  for (const title of ['PR #3 已合入', 'PR 先补跑检查', 'PR 说明怎么写', 'PR 冲突怎么合'])
    paths.push(await write(title, '正文。'));
  assert.deepEqual(
    paths,
    ['pr-3', 'pr', 'pr-2', 'pr-4'].map((name) => `{"path":"notes/${name}.md"}`),
  );
});
