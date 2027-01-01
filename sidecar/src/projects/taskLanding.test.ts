import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { end, plan, project, start, tasks, toolCaller } from '../testing/leadToolFixture.js';
import { createProjectMcpServer } from './projectMcpServer.js';
import { ProjectStore } from './projectStore.js';
import { ProjectWakeQueue } from './ProjectWakeQueue.js';
import type { PullRequestPort, PullRequestReading } from './pullRequests.js';
import { landedPullRequest } from './taskLanding.js';
import type { ProjectRecord, ProjectTask, ProjectWorker } from './types.js';

const chain = [tasks[0], { ...tasks[1], depends_on: ['T1'] }, { ...tasks[2], depends_on: ['T2'] }];
const url = 'https://github.com/owner/repo/pull/7';

test('a task cancelled while queued closes, stays cancelled and starts nothing after it', async (t) => {
  const p = await project(t);
  await p.call('update_plan', { ...plan, tasks: chain });
  await p.call('start_agent', start);
  await p.call('start_agent', { ...start, task: 'T2', may_touch: ['T2/**'] });
  await p.call('interrupt_agent', { ...end, task: 'T2' });

  const closed = await p.call('resolve_task', { task: 'T2', summary: 'Dropped', cancelled: true });
  assert.match(closed, /"stillDependOnIt":\["T3"\]/);

  const reopened = await p.open();
  const view = reopened.list()[0].tasks;
  assert.deepEqual([view[1].state, view[1].cancelled, view[2].waitsFor], ['done', true, ['T2']]);
});

test('completing a merged task unblocks the next one and awaits the user', async (t) => {
  const p = await project(t);
  await p.call('update_plan', { ...plan, tasks: chain });
  await p.call('start_agent', start);
  await p.call('start_agent', { ...start, task: 'T2', may_touch: ['T2/**'] });
  const record = () => p.service.leadRecord(p.id);
  const { id: workerId, appSessionId, assignmentId, harness } = record().tasks[0].workers[0];
  assert.ok(appSessionId && assignmentId);
  const working = record().tasks[0];
  const landing = [{ workerId, url }];
  await p.service.completeMerged(p.id, working, landing);
  assert.equal(record().tasks[0].state, 'working');

  const worker = createProjectMcpServer(
    { role: 'worker', projectId: p.id, taskId: 'T1', workerId },
    p.service,
    { currentAttempt: () => ({ appSessionId, assignmentId, harness }) },
  );
  await toolCaller(worker)('report', { status: 'done', message: 'Merged.' });
  // A reading taken while the worker still ran says nothing about what it left.
  await p.service.completeMerged(p.id, working, landing);
  assert.equal(record().tasks[0].state, 'working');

  await p.service.completeMerged(p.id, record().tasks[0], landing);
  const [first, second] = record().tasks;
  assert.deepEqual(
    [first.state, first.unaccepted, first.workers[0].pullRequestUrl],
    ['done', true, url],
  );
  assert.deepEqual(p.service.readyQueuedWorkers(p.id), [second.workers[0].id]);
  assert.match(record().inbox.at(-1)?.text ?? '', /T1 done/);

  await p.service.acceptTask(p.id, 'T1');
  assert.equal(record().tasks[0].unaccepted, undefined);
});

test('a locally merged pull request completes its task if it is checked and holds all the work', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'task-landing-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
  const commit = async (file: string) => {
    await writeFile(join(repo, file), file);
    git('add', file);
    git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'integration/app');
  const base = await commit('base');
  git('checkout', '-qb', 'thread/work');
  const head = await commit('work');

  const worker: ProjectWorker = {
    id: 'W1',
    label: 'builder',
    harness: 'droid',
    state: 'done',
    started: true,
    branch: 'thread/work',
    baseCommit: base,
  };
  const task: ProjectTask = { id: 'T1', state: 'working', workers: [worker] };
  const record = { cwd: repo, integrationBranch: 'integration/app' } as ProjectRecord;
  const merged = {
    status: 'ok',
    state: 'MERGED',
    checks: 'passed',
    review: '',
    url,
    counts: { passed: 1, failed: 0, pending: 0, failing: [] },
    baseRefName: 'integration/app',
    headRefOid: head,
  } as PullRequestReading;
  const landed = (change: object) => {
    const port: PullRequestPort = {
      view: () => Promise.resolve({ ...merged, ...change } as PullRequestReading),
    };
    return landedPullRequest(record, task, port);
  };

  assert.deepEqual(await landed({}), [{ workerId: 'W1', url }]);
  // On a fork, gh left to itself asks the upstream repository and finds nothing.
  git('remote', 'add', 'fork', 'https://github.com/owner/repo.git');
  git('update-ref', 'refs/remotes/fork/integration/app', base);
  const asked: unknown[] = [];
  await landedPullRequest(record, task, {
    view: (...args) => {
      asked.push(args[3]);
      return Promise.resolve(merged);
    },
  });
  assert.deepEqual(asked, ['github.com/owner/repo']);
  for (const change of [
    { state: 'OPEN' },
    { state: 'CLOSED' },
    { checks: 'failed' },
    { checks: 'pending' },
    { counts: { passed: 0, failed: 0, pending: 0, failing: [] } },
    { baseRefName: 'main' },
  ])
    assert.equal(await landed(change), undefined, JSON.stringify(change));

  // A member can push a locally created merge and leave its checkout at that
  // merge. GitHub reports the reachable PR head as merged, and the queue closes the task.
  git('switch', '-q', '--detach', base);
  git('merge', '--no-ff', '--signoff', '-m', 'Land checked PR', head);
  const landing = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^2'), head);
  git('update-ref', 'refs/remotes/fork/integration/app', landing);
  const p = await project(t);
  await p.call('update_plan', { ...plan, tasks: chain });
  const projectRecord = p.service.leadRecord(p.id);
  await new ProjectStore(join(p.root, 'records.json')).save([
    {
      ...projectRecord,
      cwd: repo,
      integrationBranch: 'integration/app',
      tasks: [
        { ...task, workers: [{ ...worker, worktree: repo }] },
        ...projectRecord.tasks.slice(1),
      ],
    },
  ]);
  const service = await p.open();
  const queue = new ProjectWakeQueue(
    service,
    { deliver: () => Promise.resolve({ status: 'cancelled' }), resume: () => undefined },
    { view: () => Promise.resolve(merged) },
    (_, problem) => assert.fail(problem),
    () => false,
  );
  t.after(() => queue.close());
  queue.start();
  await t.waitFor(() => assert.equal(service.leadRecord(p.id).tasks[0].state, 'done'));
  assert.equal(service.leadRecord(p.id).tasks[0].workers[0].pullRequestUrl, url);
  queue.close();

  git('switch', '-q', 'thread/work');
  await commit('after-the-merge');
  assert.equal(await landed({}), undefined);
});
