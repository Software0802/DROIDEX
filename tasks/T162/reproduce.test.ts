import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { git } from '../gitWorktrees.js';
import { renderHandoff } from './formats.js';
import { startingPoint } from './projectEnvironment.js';
import { ProjectService } from './ProjectService.js';
import { createThreadWorkspace, type ThreadWorkspace } from './threadWorkspace.js';

const require = createRequire(import.meta.url);
const { diffFiles, fileDiff } = require('../../../electron/gitDiff.cjs');
const upstreamMain = 'refs/remotes/origin/main';
const forkTarget = 'refs/remotes/fork/integration/droiedx';
const localFork = 'refs/heads/fork-base';
const goal = 'Measure task changes';
const taskIds = ['T1', 'T2'];
const plan = [
  '# PLAN',
  `goal: ${goal}`,
  ...taskIds.flatMap((id) => [
    `## ${id}: Measure changes`,
    'owner: builder',
    'harness: codex',
    'order: 1',
    'done when: the count is measured',
    'assumptions: none',
  ]),
  '',
].join('\n');

async function commit(cwd: string, summary: string) {
  await git(cwd, ['add', '--all']);
  await git(cwd, ['commit', '-qm', summary]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'droidex-count-repro-')));
  t.diagnostic(`synthetic profile and repo: ${root}`);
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

  const service = await ProjectService.open(join(root, 'profile', 'projects'), () => undefined);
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
    await git(repo, ['update-ref', localFork, tip]);
    return tip;
  }

  async function start(taskId: string) {
    const record = service.leadRecord(id);
    const workspace = await createThreadWorkspace({
      cwd: project,
      title: taskId,
      base: await startingPoint(record, false),
      withoutHooks: true,
    });
    const { settle } = await service.admitWorker(id, taskId, {
      appSessionId: `test-${taskId}`,
      workerId: taskId === 'T1' ? 'W1' : 'W2',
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

  function workerView(taskId: string) {
    const worker = service
      .list()
      .find((p) => p.id === id)
      ?.tasks.find((t) => t.id === taskId)?.workers[0];
    assert.ok(worker);
    return worker;
  }

  async function report(taskId: string) {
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
    return workerView(taskId).changedFiles;
  }

  return { repo, project, projectRef, main, id, service, start, advanceFork, workerView, report };
}

function changes(workspace: ThreadWorkspace) {
  return diffFiles(workspace.cwd, { mode: 'worktree', since: workspace.baseCommit });
}

test('a clean checkout moved onto the fork target has zero task changes', async (t) => {
  const f = await fixture(t);
  const worker = await f.start('T1');
  assert.equal(worker.baseCommit, f.main);
  assert.equal((await changes(worker)).files.length, 0);
  const shared = await f.advanceFork(1, 744);
  await git(worker.cwd, ['switch', '-qc', 'fixture/from-fork', forkTarget]);
  assert.equal(await git(worker.cwd, ['status', '--porcelain']), '');
  assert.equal(await git(worker.cwd, ['merge-base', forkTarget, 'HEAD']), shared);
  assert.equal(await git(worker.cwd, ['diff', '--name-only', shared, '--']), '');

  const live = await changes(worker);
  const reported = await f.report('T1');
  const { diff } = await fileDiff(worker.cwd, {
    mode: 'worktree',
    since: worker.baseCommit,
    path: 'shared/001.txt',
  });
  assert.match(diff, /\+already integrated 001/);
  assert.equal(live.base, f.main);
  t.diagnostic(`origin/main=${f.main}, fork target=${shared}`);
  assert.deepEqual({ live: live.files.length, reported }, { live: 0, reported: 0 });
});

test('merging the latest Project target preserves the one task file', async (t) => {
  const f = await fixture(t);
  const worker = await f.start('T1');
  await writeFile(join(worker.cwd, 'task.txt'), 'only task change\n');
  await commit(worker.cwd, 'worker changes one file');
  assert.equal(await f.report('T1'), 1);
  assert.equal((await changes(worker)).files.length, 1);

  await f.advanceFork(1, 744);
  const latest = await f.advanceFork(745, 769);
  await git(f.project, ['merge', '-q', '--ff-only', forkTarget]);
  assert.equal((await changes(worker)).files.length, 1);
  await git(worker.cwd, ['merge', '-q', '--no-ff', '--no-edit', f.projectRef]);
  assert.equal(await git(worker.cwd, ['status', '--porcelain']), '');
  assert.equal(await git(worker.cwd, ['merge-base', f.projectRef, 'HEAD']), latest);
  assert.equal(await git(worker.cwd, ['diff', '--name-only', latest, '--']), 'task.txt');

  const live = await changes(worker);
  assert.equal(live.base, f.main);
  assert.equal(f.workerView('T1').changedFiles, 1, 'task chip stays at its last report');
  const reported = await f.report('T1');
  t.diagnostic(`origin/main=${f.main}, latest Project target=${latest}`);
  assert.deepEqual({ live: live.files.length, reported }, { live: 1, reported: 1 });
});

test('the base setting applies at launch, and later merges can inflate the new checkout', async (t) => {
  const f = await fixture(t);
  const old = await f.start('T1');
  const first = await f.advanceFork(1, 744);
  await git(old.cwd, ['merge', '-q', '--ff-only', forkTarget]);
  const environment = await f.service.environment(f.id);
  assert.ok(environment.branches.includes(localFork));
  assert.ok(!environment.branches.includes(forkTarget));
  await assert.rejects(f.service.setPreferences(f.id, { kind: 'base', branch: forkTarget }));
  await f.service.setPreferences(f.id, { kind: 'base', branch: localFork });
  const fresh = await f.start('T2');
  assert.equal(f.workerView('T1').baseCommit, f.main);
  assert.equal(fresh.baseCommit, first);
  assert.equal(await f.report('T1'), 744);
  assert.equal((await changes(fresh)).files.length, 0);
  assert.equal(await f.report('T2'), 0);

  await f.advanceFork(745, 769);
  assert.equal((await changes(fresh)).files.length, 0, 'moving the ref alone does not add files');
  await git(fresh.cwd, ['merge', '-q', '--ff-only', localFork]);
  assert.equal((await changes(fresh)).files.length, 25);
  assert.equal(f.workerView('T2').changedFiles, 0);
  assert.equal(await f.report('T2'), 25);
  t.diagnostic('after setting base: existing 744, new 0, new after merge 25');
});

test('origin/HEAD removes shared commits after a merge except when it meets the checkout at HEAD', async (t) => {
  const f = await fixture(t);
  const fastForward = await f.start('T1');
  const merged = await f.start('T2');
  await writeFile(join(merged.cwd, 'task.txt'), 'one file\n');
  await commit(merged.cwd, 'worker change');
  const target = await f.advanceFork(1, 744);
  await git(f.repo, ['update-ref', upstreamMain, target]);
  await git(fastForward.cwd, ['merge', '-q', '--ff-only', upstreamMain]);
  await git(merged.cwd, ['merge', '-q', '--no-ff', '--no-edit', upstreamMain]);
  const aligned = await changes(fastForward);
  const divergent = await changes(merged);
  assert.equal(divergent.base, target);
  assert.equal(divergent.files.length, 1);
  assert.equal(await f.report('T2'), 1);
  assert.equal(aligned.base, f.main);
  assert.equal(aligned.files.length, 744);
  assert.equal(await f.report('T1'), 744);
  t.diagnostic('origin/HEAD control: divergent merge 1, clean fast-forward 744');
});
