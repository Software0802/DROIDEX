import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { diffFiles, fileDiff } from '../../../electron/gitDiff.cjs';
import { git } from '../gitWorktrees.js';
import { renderHandoff } from './formats.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';
import { createThreadWorkspace, type ThreadWorkspace } from './threadWorkspace.js';

const upstreamMain = 'refs/remotes/origin/main';
const forkTarget = 'refs/remotes/fork/integration/droiedx';
const goal = 'Measure task changes';
const plan = [
  '# PLAN',
  `goal: ${goal}`,
  '## T1: Measure changes',
  'owner: builder',
  'harness: codex',
  'order: 1',
  'done when: the count is measured',
  'assumptions: none',
  '',
].join('\n');

async function commit(cwd: string, summary: string) {
  await git(cwd, ['add', '--all']);
  await git(cwd, ['commit', '-qm', summary]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'droidex-count-repro-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  const fork = join(root, 'fork-author');
  await mkdir(repo);
  await git(repo, ['init', '-q', '-b', 'main']);
  await git(repo, ['config', 'user.name', 'Synthetic Test']);
  await git(repo, ['config', 'user.email', 'synthetic@example.invalid']);
  await git(repo, ['config', 'commit.gpgsign', 'false']);
  await writeFile(join(repo, 'seed.txt'), 'seed\n');
  const main = await commit(repo, 'main');
  await git(repo, ['update-ref', upstreamMain, main]);
  await git(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', upstreamMain]);
  await git(repo, ['worktree', 'add', '-qb', 'fixture/fork', fork]);
  await mkdir(join(fork, 'shared'));

  const storeRoot = join(root, 'profile', 'projects');
  const reopen = () => ProjectService.open(storeRoot, () => undefined);
  let service = await reopen();
  const { id } = await service.create({
    name: 'droiedx',
    goal,
    cwd: repo,
    lead: { provider: 'codex' },
  });
  const { cwd: project, integrationBranch } = service.leadRecord(id);
  assert.equal(integrationBranch, 'integration/droiedx');
  const projectRef = `refs/heads/${integrationBranch}`;
  const planVersion = await service.writeFile(id, 'PLAN.md', plan);

  async function advanceFork(from: number, to: number) {
    for (let i = from; i <= to; i += 1) {
      const name = String(i).padStart(3, '0');
      await writeFile(join(fork, 'shared', `${name}.txt`), `already integrated ${name}\n`);
    }
    const tip = await commit(fork, `shared files ${from}-${to}`);
    await git(repo, ['update-ref', forkTarget, tip]);
    return tip;
  }

  const taskId = 'T1';
  const workerId = 'W1';
  async function start() {
    const workspace = await createThreadWorkspace({
      cwd: project,
      title: taskId,
      withoutHooks: true,
    });
    const { settle } = await service.admitWorker(id, taskId, {
      appSessionId: `test-${taskId}`,
      workerId,
      label: 'builder',
      harness: 'codex',
      model: 'synthetic',
      worktree: workspace.cwd,
      branch: workspace.branch,
      baseCommit: workspace.baseCommit,
      checkCurrent: () => undefined,
      planVersion,
      brief: {
        taskId,
        title: 'Measure changes',
        fields: {
          goal,
          'your words': goal,
          task: 'Measure task changes',
          'done when': 'the count is measured',
          context: 'synthetic repository',
          'already decided': 'none',
          'may touch': 'task.txt',
          'needs a yes': 'none',
          'when done': 'measure the result',
        },
      },
    });
    await settle('accepted');
    return workspace;
  }

  function workerView() {
    const worker = service
      .list()
      .find((p) => p.id === id)
      ?.tasks.find((t) => t.id === taskId)?.workers[0];
    assert.ok(worker);
    return worker;
  }

  async function report() {
    const worker = service.leadRecord(id).tasks.find((t) => t.id === taskId)?.workers[0];
    assert.ok(worker);
    const previous = await service.readHandoff(id, taskId, worker.id);
    await service.report(
      id,
      {
        taskId,
        worker,
        planVersion,
        previous,
        content: renderHandoff(taskId, { status: 'working', updated: 'fixture' }),
        status: 'working',
        checkCurrent: () => undefined,
      },
      'Measure current changes',
    );
    return workerView().changedFiles;
  }

  const range = () => service.readWorkerDiff(id, workerId);
  async function changes() {
    const diff = await range();
    assert.ok(diff);
    return diffFiles(diff.cwd, { mode: 'worktree', ...diff });
  }
  async function patch(path: string) {
    const diff = await range();
    assert.ok(diff);
    return (await fileDiff(diff.cwd, { mode: 'worktree', path, ...diff })).diff;
  }
  return {
    repo,
    project,
    projectRef,
    main,
    id,
    storeRoot,
    start,
    advanceFork,
    workerView,
    report,
    range,
    changes,
    patch,
    get service() {
      return service;
    },
    async reopen() {
      service = await reopen();
    },
  };
}

function legacyChanges(workspace: ThreadWorkspace) {
  return diffFiles(workspace.cwd, { mode: 'worktree', since: workspace.baseCommit });
}

test('a clean checkout moved onto the fork target has zero task changes', async (t) => {
  const f = await fixture(t);
  const worker = await f.start();
  assert.equal(worker.baseCommit, f.main);
  assert.equal((await f.changes()).files.length, 0);
  const shared = await f.advanceFork(1, 744);
  await git(worker.cwd, ['switch', '-qc', 'fixture/from-fork', forkTarget]);
  assert.equal(await git(worker.cwd, ['status', '--porcelain']), '');
  assert.equal(await git(worker.cwd, ['merge-base', forkTarget, 'HEAD']), shared);
  assert.equal(await git(worker.cwd, ['diff', '--name-only', shared, '--']), '');

  const live = await f.changes();
  const reported = await f.report();
  assert.equal(await f.patch('shared/001.txt'), '');
  assert.equal(live.base, shared);
  t.diagnostic(`origin/main=${f.main}, fork target=${shared}`);
  assert.deepEqual({ live: live.files.length, reported }, { live: 0, reported: 0 });
});

test('merging the latest Project target preserves the one task file', async (t) => {
  const f = await fixture(t);
  const worker = await f.start();
  await writeFile(join(worker.cwd, 'task.txt'), 'only task change\n');
  await commit(worker.cwd, 'worker changes one file');
  assert.equal(await f.report(), 1);
  assert.equal((await f.changes()).files.length, 1);

  await f.advanceFork(1, 744);
  const latest = await f.advanceFork(745, 769);
  await git(f.project, ['merge', '-q', '--ff-only', forkTarget]);
  assert.equal((await f.changes()).files.length, 1);
  await git(worker.cwd, ['merge', '-q', '--no-ff', '--no-edit', f.projectRef]);
  assert.equal(await git(worker.cwd, ['status', '--porcelain']), '');
  assert.equal(await git(worker.cwd, ['merge-base', f.projectRef, 'HEAD']), latest);
  assert.equal(await git(worker.cwd, ['diff', '--name-only', latest, '--']), 'task.txt');

  const live = await f.changes();
  assert.equal(live.base, latest);
  assert.deepEqual(
    live.files.map(({ path }) => path),
    ['task.txt'],
  );
  assert.match(await f.patch('task.txt'), /\+only task change/);
  assert.equal(f.workerView().changedFiles, 1, 'task chip stays at its last report');
  const reported = await f.report();
  t.diagnostic(`origin/main=${f.main}, latest Project target=${latest}`);
  assert.deepEqual({ live: live.files.length, reported }, { live: 1, reported: 1 });
});

test('a merged worker keeps its last observed commit range after reopening and cleanup', async (t) => {
  const f = await fixture(t);
  await f.advanceFork(1, 1);
  await git(f.project, ['merge', '-q', '--ff-only', forkTarget]);
  const worker = await f.start();
  await writeFile(join(worker.cwd, 'task.txt'), 'only task change\n');
  const head = await commit(worker.cwd, 'worker changes one file');
  assert.equal((await f.changes()).files.length, 1);

  await git(f.project, ['merge', '-q', '--no-ff', '--no-edit', worker.branch]);
  await git(f.repo, ['update-ref', forkTarget, await git(f.project, ['rev-parse', 'HEAD'])]);
  await f.reopen();
  assert.equal(await f.report(), 1);
  assert.match(await f.patch('task.txt'), /\+only task change/);

  const member = f.service.leadRecord(f.id).tasks[0].workers[0];
  await git(f.repo, ['worktree', 'remove', worker.cwd]);
  assert.equal(
    await f.service.setWorkerCleanup(f.id, member, {
      cleanup: { state: 'removed', head, bytes: 0, at: 1 },
    }),
    true,
  );
  assert.equal((await f.changes()).files.length, 1);
  assert.match(await f.patch('task.txt'), /\+only task change/);
});

test('an aligned checkout at a different tip counts only its uncommitted changes', async (t) => {
  const f = await fixture(t);
  await f.advanceFork(1, 1);
  const worker = await f.start();
  await writeFile(join(worker.cwd, 'task.txt'), 'old task change\n');
  await commit(worker.cwd, 'worker change');
  assert.equal(await f.report(), 1);

  await git(worker.cwd, ['switch', '-qc', 'fixture/aligned', forkTarget]);
  assert.equal(await f.report(), 0);
  await writeFile(join(worker.cwd, 'seed.txt'), 'uncommitted edit\n');
  await writeFile(join(worker.cwd, 'untracked.txt'), 'untracked file\n');
  assert.deepEqual(
    (await f.changes()).files.map(({ path }) => path),
    ['seed.txt', 'untracked.txt'],
  );
  assert.equal(await f.report(), 2);
});

test('a previous task without a saved range opens with the usual comparison when there is no fork', async (t) => {
  const f = await fixture(t);
  const worker = await f.start();
  const target = await f.advanceFork(1, 3);
  await git(f.repo, ['update-ref', '-d', forkTarget]);
  await git(f.repo, ['update-ref', upstreamMain, target]);
  await git(worker.cwd, ['merge', '-q', '--ff-only', upstreamMain]);
  await f.reopen();

  assert.deepEqual(await f.range(), { cwd: worker.cwd, since: f.main });
  assert.equal((await legacyChanges(worker)).files.length, 3);
  assert.equal((await f.changes()).files.length, 3);
  assert.equal(await f.report(), 3);
});

test('a missing stored commit keeps the last report count', async (t) => {
  const f = await fixture(t);
  await f.advanceFork(1, 1);
  const worker = await f.start();
  await writeFile(join(worker.cwd, 'task.txt'), 'only task change\n');
  const head = await commit(worker.cwd, 'worker changes one file');
  assert.equal(await f.report(), 1);
  await git(f.repo, ['update-ref', forkTarget, head]);

  const store = new ProjectStore(join(f.storeRoot, 'records.json'));
  const record = f.service.leadRecord(f.id);
  record.tasks[0].workers[0].changeCommits = { base: 'a'.repeat(40), head };
  await store.save([record]);
  await f.reopen();

  assert.equal(await f.range(), null);
  assert.equal(await f.report(), 1);
});
