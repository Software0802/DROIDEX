import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { git } from '../gitWorktrees.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { start, toolCaller } from '../testing/leadToolFixture.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';

const AUTHOR = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid'];

/** A finished worker on a task whose branch holds one commit, not yet merged or resolved. */
async function finishedWork(t: TestContext) {
  const context = await runningWorker(t);
  const { h, record, server, call, projects, runtime, id } = context;
  const { worktree, branch } = record().tasks[0].workers[0];
  assert.ok(worktree && branch);
  const run = (cwd: string, ...args: string[]) => git(cwd, [...AUTHOR, ...args]);
  await writeFile(join(h.home, '.gitignore'), '.env\nnode_modules/\n.worktrees/\nprojects/\n');
  await run(h.home, 'add', '.gitignore');
  await run(h.home, 'commit', '-qm', 'ignore');
  await run(worktree, 'merge', '-q', '--ff-only', await git(h.home, ['rev-parse', 'HEAD']));
  await writeFile(join(worktree, 'export.txt'), 'fixed');
  await run(worktree, 'add', 'export.txt');
  await run(worktree, 'commit', '-qm', 'fix export');
  await toolCaller(server)('report', { status: 'done', message: 'Done' });
  await h.waitForIdle();

  const branchExists = async () =>
    (await git(h.home, ['for-each-ref', `refs/heads/${branch}`])) !== '';
  const cleanup = () => projects.leadRecord(id).tasks[0].workers[0].cleanup;
  const look = async () => {
    runtime.reclaimWorktrees(id, true);
    await runtime.reclaimSettled(id);
  };
  const resolve = async () => {
    await call('resolve_task', { task: 'T1', summary: 'Fixed' });
    await runtime.reclaimSettled(id);
  };
  return { ...context, run, worktree, branch, branchExists, cleanup, look, resolve };
}

test('a merged checkout goes only once nothing in it or around it would be lost', async (t) => {
  const { h, run, worktree, branch, branchExists, cleanup, look, resolve } = await finishedWork(t);
  const kept = async (why: RegExp) => {
    await look();
    const state = cleanup();
    assert.equal(state?.state, 'kept');
    assert.match(state?.state === 'kept' ? state.reason : '', why);
    assert.ok(existsSync(worktree) && (await branchExists()));
  };

  await resolve();
  await kept(/not all merged/);

  // Squashed, so the branch is in the target's content and not in its history.
  await run(h.home, 'merge', '-q', '--squash', branch);
  await run(h.home, 'commit', '-qm', 'squashed');

  await writeFile(join(worktree, 'notes.txt'), 'mine');
  await kept(/uncommitted changes/);
  await rm(join(worktree, 'notes.txt'));

  await writeFile(join(worktree, '.env'), 'SECRET=1');
  await kept(/\.env/);
  await rm(join(worktree, '.env'));

  await mkdir(join(worktree, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(worktree, 'node_modules', 'pkg', 'index.js'), 'x'.repeat(10_000));
  await mkdir(join(h.home, 'node_modules'), { recursive: true });
  await symlink(join(worktree, 'node_modules', 'pkg'), join(h.home, 'node_modules', 'pkg'));
  await kept(/links into it/);
  await rm(join(h.home, 'node_modules'), { recursive: true });

  await look();
  const removed = cleanup();
  assert.equal(removed?.state, 'removed');
  assert.ok(removed?.state === 'removed' && removed.bytes >= 10_000);
  assert.ok(!existsSync(worktree) && !(await branchExists()));
  await look();
  assert.deepEqual(cleanup(), removed);
});

test('a removal stopped halfway finishes, and later work starts from the merged result', async (t) => {
  const context = await finishedWork(t);
  const { h, run, worktree, branch, branchExists, cleanup, look, resolve, call, projects, id } =
    context;
  await projects.setAutoCleanup(id, false);
  await run(h.home, 'merge', '-q', '--no-ff', '-m', 'merge', branch);
  await resolve();
  await look();
  assert.ok(existsSync(worktree), 'turned off keeps it');

  // What a quit between Git's removal and the branch's leaves behind.
  const head = await git(worktree, ['rev-parse', 'HEAD']);
  const [worker] = projects.leadRecord(id).tasks[0].workers;
  await projects.setWorkerCleanup(id, worker, { state: 'removing', head, bytes: 5 });
  // Killed partway through: some tracked files are already gone.
  await rm(join(worktree, 'export.txt'));
  await projects.setAutoCleanup(id, true);
  await look();
  assert.equal(cleanup()?.state, 'removed');
  assert.ok(!(await branchExists()));

  assert.ok(await projects.readFile(id, 'tasks/T1/BRIEF.md'));
  h.runtime.createQueue.push(new FakeFactorySession('next', {}, h.calls));
  await call('start_agent', { ...start, task: 'T2' });
  const [next] = projects.leadRecord(id).tasks[1].workers;
  assert.ok(next.worktree && existsSync(join(next.worktree, 'export.txt')));
});
