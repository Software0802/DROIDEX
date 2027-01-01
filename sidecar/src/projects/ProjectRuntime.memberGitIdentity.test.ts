import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { git } from '../gitWorktrees.js';
import type { GhRunner } from '../pullRequests/prSnapshot.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import { errorEvents } from '../testing/sessionManagerTestContext.js';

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

  const appSessionId = projects.leadRecord(id).tasks[0].workers[0].appSessionId;
  assert.ok(appSessionId);
  t.mock.method(runtime as unknown as { gh: GhRunner }, 'gh', (args: string[]) =>
    Promise.resolve(
      args[0] === 'pr'
        ? 'https://github.com/Software0802/DROIDEX/pull/7'
        : JSON.stringify(['integration/droiedx', 'trunk']),
    ),
  );
  const interactions = h.manager['interactions'].interactionsFor({ id: appSessionId });
  const ask = (command: string) =>
    interactions.requestApproval({
      request: {
        appSessionId,
        requestId: command,
        kind: 'exec',
        title: 'Run',
        detail: command,
        raw: { command },
        canAlwaysAllow: false,
      },
      confirmationType: 'exec',
    });
  for (const command of [
    'gh pr merge 7 --merge',
    'gh-axi pr merge 7 --merge',
    'gh api -X PUT repos/Software0802/DROIDEX/pulls/7/merge',
    'curl -X PUT https://api.github.com/repos/Software0802/DROIDEX/pulls/7/merge',
    `gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'`,
    'git push fork HEAD:main && gh pr merge 7',
  ]) {
    assert.equal(interactions.requiresApprovalReview?.('exec', { command }), true, command);
    assert.equal(await ask(command), 'refuse', command);
    assert.match(errorEvents(h.events).at(-1)?.message ?? '', /git merge --no-ff/);
  }
  const launched = h.runtime.createCalls.at(-1);
  assert.match(launched?.systemPromptAppend ?? '', /git merge --no-ff/);
  assert.doesNotMatch(`${launched?.systemPrompt}\n${launched?.systemPromptAppend}`, /gh pr merge/);
  assert.equal(await ask('gh api repos/Software0802/DROIDEX/pulls/7'), 'proceed_once');
  assert.equal(await ask('git merge --no-ff --signoff checked-head'), 'proceed_once');
  assert.equal(await ask('git push fork HEAD:integration/droiedx'), 'proceed_once');
  await projects.setPreferences(id, { kind: 'auto-approve', enabled: false });
  assert.equal(await ask('gh pr merge 7'), 'refuse');
  assert.deepEqual(projects.leadRecord(id).waiting, []);
});
