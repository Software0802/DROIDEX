// T118 reproduction: synthetic Project, real lead and worker tools, product grouping code.
// Run from <tree>/sidecar after copying this file to <tree>/sidecar/src/.
import assert from 'node:assert/strict';
import { cpSync, writeFileSync } from 'node:fs';
import test from 'node:test';

import { createProjectMcpServer } from './projects/projectMcpServer.js';
import { end, plan, project, start, tasks, toolCaller } from './testing/leadToolFixture.js';
import { groupTasks } from '../../src/features/projects/taskGroups.js';
import { taskStatus } from '../../src/features/projects/statusWords.js';

const base = tasks[0];
const spec = (id: string, title: string, depends_on: string[] = []) => ({
  ...base,
  id,
  title,
  depends_on,
});
const specs = [
  spec('T1', '没开工就取消 · 已取消'),
  spec('T2', '前置任务（在跑）'),
  spec('T3', '排队时被取消 · 已取消', ['T2']),
  spec('T4', '开工后成员被结束'),
  spec('T5', '成员已交卷，未验收'),
  spec('T6', '依赖一个已取消的任务', ['T1']),
  spec('T7', '移出计划'),
  spec('T8', '成员报 stopped'),
];

test('T118 task groups and ways out', async (t) => {
  const p = await project(t);
  const out: string[] = [];
  const say = (line: string) => out.push(line);
  const raw = async (name: string, input: Record<string, unknown>) => {
    const entry = p.server.tools.find((tool) => tool.name === name);
    assert.ok(entry, name);
    const result = await entry.handler(input);
    assert.ok(typeof result !== 'string');
    const block = result.content[0];
    assert.ok(block.type === 'text');
    return `${result.isError ? 'REFUSED' : 'ok'}: ${block.text.slice(0, 220)}`;
  };
  const record = () => p.service.leadRecord(p.id);
  const taskOf = (id: string) => record().tasks.find((task) => task.id === id);
  const dump = (title: string) => {
    say(`\n## ${title}`);
    const view = p.service.list()[0];
    const groups = groupTasks(view.tasks, new Set<string>());
    for (const [group, list] of Object.entries(groups))
      for (const task of list) {
        const words = taskStatus(task, undefined, { runner: undefined, leadRunning: false });
        const workers = task.workers.map((w) => `${w.state}${w.appSessionId ? '' : ',no-chat'}`);
        say(
          `${group.padEnd(10)} ${task.id} ${task.title} | state=${task.state} | words="${words.text}" glyph=${words.glyph} | workers=[${workers.join('; ')}] started=${String(taskOf(task.id)?.workers.some((w) => w.started) ?? false)}`,
        );
      }
  };
  const worker = (taskId: string, report: Record<string, unknown>) => {
    const { id: workerId, appSessionId, assignmentId, harness } = taskOf(taskId)!.workers[0];
    assert.ok(appSessionId && assignmentId);
    return toolCaller(
      createProjectMcpServer(
        { role: 'worker', projectId: p.id, taskId, workerId },
        p.service,
        { currentAttempt: () => ({ appSessionId, assignmentId, harness }) },
      ),
    )('report', report);
  };
  const go = (task: string) => p.call('start_agent', { ...start, task, may_touch: [`${task}/**`] });

  await p.call('update_plan', { ...plan, tasks: specs });
  for (const id of ['T2', 'T3', 'T4', 'T5', 'T6', 'T8']) await go(id);
  await p.call('interrupt_agent', { ...end, task: 'T3' });
  await p.call('interrupt_agent', { ...end, task: 'T4' });
  await worker('T5', { status: 'done', message: 'Implemented and tested.' });
  await worker('T8', { status: 'stopped', message: 'Cancelled by the lead.' });
  dump('after start / end / report');

  say('\n## Can the lead take a cancelled task off the list?');
  const remove = async (id: string) => {
    const { version } = await p.read('PLAN.md');
    return raw('update_plan', {
      base_version: version,
      reason: `Drop ${id}`,
      // The schema wants at least one task even to only remove one; restate an unchanged one.
      tasks: [specs[4]],
      remove: [id],
    });
  };
  for (const id of ['T3', 'T4', 'T8']) {
    say(`update_plan remove ${id} -> ${await remove(id)}`);
    say(`resolve_task ${id} -> ${await raw('resolve_task', { task: id, summary: 'Cancelled.' })}`);
  }
  // T3 depends on T2; finish T2 to see what refuses T3 once nothing blocks it.
  await worker('T2', { status: 'done', message: 'Done.' });
  say(`resolve_task T2 -> ${await raw('resolve_task', { task: 'T2', summary: 'Verified.' })}`);
  const resolveT3 = await raw('resolve_task', { task: 'T3', summary: 'Cancelled.', cancelled: true });
  say(`resolve_task T3 (T2 done) -> ${resolveT3}`);
  const removeT3 = await remove('T3');
  say(`update_plan remove T3 (T2 done) -> ${removeT3}`);
  say(`resolve_task T1 (never started) -> ${await raw('resolve_task', { task: 'T1', summary: 'Cancelled.' })}`);
  say(`update_plan remove T1 while T6 depends on it -> ${await remove('T1')}`);
  say(`update_plan remove T7 (no worker) -> ${await remove('T7')}`);
  dump('after trying to close them (T2 resolved, T7 removed)');

  if (process.env.T118_SEED) cpSync(p.root, process.env.T118_SEED, { recursive: true });
  say(`start_agent T3 again -> ${await raw('start_agent', { ...start, task: 'T3', may_touch: ['T3b/**'] })}`);
  say(`interrupt_agent end -> ${await raw('interrupt_agent', { ...end, task: 'T3', worker: taskOf('T3')!.workers.at(-1)!.id })}`);
  say(`resolve_task T3 after a real start -> ${await raw('resolve_task', { task: 'T3', summary: 'Cancelled.', cancelled: true })}`);
  dump('after starting the cancelled task again just to close it');
  const t6 = taskOf('T6')!.workers[0];
  say(`\nready queued workers: ${JSON.stringify(p.service.readyQueuedWorkers(p.id))}; T6 worker=${t6.id} ${t6.state}`);
  const stillListed = groupTasks(p.service.list()[0].tasks, new Set<string>()).upNext;
  say(`cancelled still under Up next at the end: ${stillListed.filter((task) => task.title.endsWith('已取消')).map((task) => task.title).join(', ')}`);
  writeFileSync(process.env.T118_OUT!, `${out.join('\n')}\n`);

  // The failing check, on the root cause: a member cancelled while queued must leave the
  // lead some way to close the task without starting another member.
  assert.ok(
    [resolveT3, removeT3].some((result) => result.startsWith('ok')),
    `no way to close the task cancelled while queued:\n${resolveT3}\n${removeT3}`,
  );
});
