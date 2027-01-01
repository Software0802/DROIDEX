import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { git } from '../gitWorktrees.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';

test('Project starts a member with its own configured Git identity and signoff', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  await git(h.home, ['config', 'extensions.worktreeConfig', 'true']);
  await git(h.home, ['remote', 'add', 'fork', 'https://github.com/Software0802/DROIDEX.git']);
  await mkdir(join(h.home, 'tools'));
  for (const name of ['public-push-policy.json', 'member-git-hook.mjs', 'check-public-push.mjs'])
    await copyFile(resolve(process.cwd(), '../tools', name), join(h.home, 'tools', name));
  await git(h.home, ['add', 'tools']);
  await git(h.home, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    'commit',
    '-q',
    '-m',
    'add policy',
  ]);
  await git(h.home, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), worker);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Ship it', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);
  await call('update_plan', { ...plan, tasks: plan.tasks.slice(0, 2) });
  await call('start_agent', start);
  await worker.waitForPrompts(1);
  await h.waitForIdle();
  const worktree = projects.leadRecord(id).tasks[0].workers[0].worktree;
  assert.ok(worktree);
  assert.equal(await git(worktree, ['config', 'user.name']), 'Software0802');
  assert.equal(
    await git(worktree, ['config', 'user.email']),
    '211437964+Software0802@users.noreply.github.com',
  );
  await git(worktree, ['commit', '-q', '--allow-empty', '-m', 'member work']);
  const message = await git(worktree, ['show', '-s', '--format=%B']);
  assert.match(
    message,
    /Signed-off-by: Software0802 <211437964\+Software0802@users\.noreply\.github\.com>/,
  );
  await assert.rejects(git(h.home, ['config', '--local', '--get', 'user.email']));
});
