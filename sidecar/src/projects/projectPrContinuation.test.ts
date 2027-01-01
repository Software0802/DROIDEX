import assert from 'node:assert/strict';
import test from 'node:test';
import { git } from '../gitWorktrees.js';
import { PrWatchService } from '../pullRequests/PrWatchService.js';
import { PrWatchStore } from '../pullRequests/prWatchStore.js';
import { toolCaller } from '../testing/leadToolFixture.js';
import {
  initWorktreeRepo,
  projectRuntime,
  runningWorker,
} from '../testing/projectRuntimeFixture.js';
import { projectPrContinuation } from './projectPrContinuation.js';

test('continuation checks the assigned worktree, task and member on every wake', async (t) => {
  const { h, runtime, projects, id } = await projectRuntime(async (cwd) => {
    await initWorktreeRepo(cwd);
    await git(cwd, ['branch', 'task']);
    await git(cwd, ['symbolic-ref', 'HEAD', 'refs/heads/task']);
    await git(cwd, ['remote', 'add', 'fork', 'https://github.com/o/r.git']);
    return [
      {
        id: 'T1',
        state: 'working',
        workers: [
          {
            id: 'W1',
            state: 'working',
            harness: 'droid',
            label: 'builder',
            appSessionId: 'chat',
            assignmentId: 'run',
            branch: 'task',
            worktree: cwd,
          },
        ],
      },
    ];
  });
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const binding = {
    projectId: id,
    taskId: 'T1',
    workerId: 'W1',
    assignmentId: 'run',
    branch: 'task',
    headRepo: 'github.com/o/r',
  };
  const check = projectPrContinuation(projects, () => false);
  const record = projects.find(id);
  assert.ok(record);
  const task = record.tasks[0];
  const member = task.workers[0];
  const head = (await git(h.home, ['rev-parse', 'HEAD'])).trim();
  assert.equal(check.current('chat', binding), true);
  assert.equal(await check.head('chat', binding, head), true);
  assert.equal(await check.head('chat', binding, 'different'), false);
  assert.equal(
    await check.head('chat', { ...binding, headRepo: 'github.com/o/other' }, head),
    false,
  );
  assert.equal(check.current('chat', { ...binding, workerId: 'W2' }), false);
  assert.equal(check.current('other-chat', binding), false);
  task.cancelled = true;
  assert.equal(check.current('chat', binding), false);
  delete task.cancelled;
  member.assignmentId = 'replacement';
  assert.equal(check.current('chat', binding), false);
});

test(
  'an isolated Project member receives the checked PR and continues its task',
  { timeout: 15_000 },
  async (t) => {
    const { h, runtime, projects, id, appSessionId, worker, record } = await runningWorker(t);
    await worker.waitForPrompts(2);
    await t.waitFor(() => assert.equal(record().tasks[0].reportFollowUps?.W1?.state, 'failed'));
    const member = record().tasks[0].workers[0];
    assert.ok(member.worktree && member.branch);
    await git(member.worktree, ['remote', 'add', 'fork', 'https://github.com/o/r.git']);
    let head = (await git(member.worktree, ['rev-parse', 'HEAD'])).trim();
    const url = 'https://github.com/o/r/pull/1';
    const now = Date.now();
    let conclusion: string | null = null;
    const view = () => ({
      url,
      number: 1,
      title: 'Task',
      state: 'OPEN',
      isDraft: false,
      mergeable: 'MERGEABLE',
      author: { login: 'owner' },
      reviewDecision: null,
      headRefOid: head,
      headRefName: member.branch,
      baseRefName: 'integration',
      headRepository: { name: 'r' },
      headRepositoryOwner: { login: 'o' },
      statusCheckRollup: [
        {
          name: 'build',
          status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
          conclusion,
          startedAt: new Date(now - 120_000).toISOString(),
          completedAt: conclusion ? new Date(now - 60_000).toISOString() : null,
        },
      ],
    });
    const watches = new PrWatchService(
      new PrWatchStore(h.home),
      {
        cwd: (target) => (runtime.autoFixTarget(target) ? h.manager.projectFolder(target) : null),
        canRunOutsideWatch: () => true,
        isAutoFixTurn: (target) => h.manager.isAutoFixTurn(target),
        emit: () => undefined,
        deliver: (target, prompt, current) => runtime.autoFix(target, prompt, current),
      },
      async (args) => {
        if (args[0] === 'pr') return JSON.stringify(view());
        if (args[0] === 'run') return '';
        const query = args.find((arg) => arg.startsWith('query=')) ?? '';
        if (query.includes('...Probe'))
          return JSON.stringify({
            data: {
              p0: {
                pullRequest: {
                  state: 'OPEN',
                  mergeable: 'MERGEABLE',
                  headRefOid: head,
                  updatedAt: String(conclusion),
                },
              },
            },
          });
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                comments: { nodes: [] },
                reviews: { nodes: [] },
                reviewThreads: { nodes: [] },
              },
            },
          },
        });
      },
      () => now,
    );
    t.after(() => watches.close());
    const continuation = projectPrContinuation(projects, () => false);
    watches.setProjectCurrent(continuation.current);
    watches.setProjectHead(continuation.head);
    Object.assign(runtime, { prWatch: watches });
    const entry = await runtime.serve({ id: appSessionId, isCurrent: () => true });
    assert.ok(entry);
    const call = toolCaller(entry.server);
    await call('report', { status: 'working', summary: 'Preparing the pull request.' });
    await call('pr_watch_set', { mode: 'once', pr: url });
    assert.equal(watches.awaitingProject(appSessionId), true);
    const turn = worker.deferNextStream();
    conclusion = 'FAILURE';
    await watches.check();
    await worker.waitForPrompts(3);
    assert.match(worker.prompts[2], /Continue your assigned Project task/);
    assert.match(worker.prompts[2], /fix it and push/);
    await git(member.worktree, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'Fix the check',
    ]);
    head = (await git(member.worktree, ['rev-parse', 'HEAD'])).trim();
    conclusion = null;
    await toolCaller(entry.server)('pr_watch_set', { mode: 'once', pr: url });
    assert.equal(watches.awaitingProject(appSessionId), true);
    turn.resolve();
    await h.waitForIdle();
    assert.equal(record().tasks[0].reportFollowUps?.W1?.state, 'reported');
    assert.equal(worker.prompts.length, 3);
    const passingTurn = worker.deferNextStream();
    conclusion = 'SUCCESS';
    await watches.check();
    await worker.waitForPrompts(4);
    assert.match(worker.prompts[3], /authorized integration/);
    passingTurn.resolve();
    await h.waitForIdle();
    assert.equal(projects.find(id)?.tasks[0].cancelled, undefined);
  },
);
