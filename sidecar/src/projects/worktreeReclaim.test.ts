import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { git } from '../gitWorktrees.js';
import { deferred } from '../testing/deferred.js';
import { captureWorktreeRegistration } from './projectCleanupPreview.js';
import { createCleanupResourceRoot } from './projectCleanupResources.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';
import { MergedWorktreeCleanup } from './worktreeReclaim.js';
import type { ProjectWorker } from './types.js';

const execFileAsync = promisify(execFile);
const repoName = 'fixture/fork';
const handoff = '# T1 handoff\nstatus: done\nupdated: now\nsummary: Shipped the change.\n';
const prUrl = `https://github.com/${repoName}/pull/1`;
const author = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid'];

async function fixture(t: TestContext, method: 'merge' | 'squash' | 'rebase', intoMain = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'droidex-merged-cleanup-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkout = join(root, 'checkout');
  const remote = join(root, 'remote');
  await mkdir(checkout);
  await mkdir(remote);
  const run = (args: string[], cwd = checkout) => git(cwd, [...author, ...args]);
  await run(['init', '-q', '-b', 'main']);
  await run(['init', '-q', '--bare', '-b', 'main'], remote);
  await writeFile(join(checkout, '.gitignore'), '.worktrees/\n.env\nnode_modules/\n');
  await run(['add', '.gitignore']);
  await run(['commit', '-qm', 'base']);
  const base = await run(['rev-parse', 'HEAD']);
  await run(['push', remote, 'main']);
  const projectsRoot = join(root, 'projects');
  const initial = await ProjectService.open(projectsRoot, () => {});
  const { id } = await initial.create({
    name: 'Cleanup test',
    goal: 'Ship changes',
    cwd: checkout,
    lead: { provider: 'droid' },
  });
  const record = initial.find(id)!;
  const target = intoMain ? 'main' : record.integrationBranch!;
  const targetCwd = intoMain ? checkout : record.cwd;
  const worktree = join(root, 'worker');
  const branch = `thread/project-${id.slice(0, 8)}-t1-w1`;
  await run(['worktree', 'add', '-b', branch, worktree, base]);
  const registration = await captureWorktreeRegistration({
    projectId: id,
    taskId: 'T1',
    workerId: 'W1',
    worktreePath: worktree,
    repoRoot: record.cwd,
    branch,
    sourceHead: base,
  });
  const resourceRoot = await createCleanupResourceRoot(worktree);
  const worker: ProjectWorker = {
    id: 'W1',
    label: 'Implementation',
    state: 'done',
    harness: 'droid',
    started: true,
    assignmentId: 'assignment',
    branch,
    worktree,
    baseCommit: base,
    pullRequestUrl: prUrl,
    lastReport: 'Shipped the change.',
    reportedAt: 1,
  };
  const store = new ProjectStore(join(projectsRoot, 'records.json'));
  await store.save([
    {
      ...record,
      tasks: [{ id: 'T1', state: 'done', workers: [worker] }],
      worktreeRegistrations: [{ ...registration, assignmentId: worker.assignmentId, resourceRoot }],
    },
  ]);
  const projects = await ProjectService.open(projectsRoot, () => {});
  await projects.writeFile(id, 'tasks/T1/workers/W1/HANDOFF.md', handoff);
  await writeFile(join(worktree, 'change.txt'), 'task output\n');
  await run(['add', 'change.txt'], worktree);
  await run(['commit', '-qm', 'change'], worktree);
  const head = await run(['rev-parse', 'HEAD'], worktree);
  await run(['push', remote, branch], worktree);
  await writeFile(join(targetCwd, 'unrelated.txt'), 'target output\n');
  await run(['add', 'unrelated.txt'], targetCwd);
  await run(['commit', '-qm', 'unrelated'], targetCwd);
  if (method === 'rebase') {
    await run(['cherry-pick', head], targetCwd);
  } else {
    await run(
      ['merge', ...(method === 'squash' ? ['--squash'] : ['--no-ff', '--no-edit']), branch],
      targetCwd,
    );
    if (method === 'squash') await run(['commit', '-qm', 'squash'], targetCwd);
  }
  const merge = await run(['rev-parse', 'HEAD'], targetCwd);
  await run(['push', remote, target], targetCwd);
  await run(['remote', 'add', 'origin', 'git@github.com:fixture/upstream.git']);
  await run(['remote', 'add', 'fork', 'git@github.com:fixture/fork.git']);
  const ssh = join(root, 'git-ssh');
  await writeFile(
    ssh,
    `#!/bin/sh
case "$1" in git@github.com) ;; *) exit 1 ;; esac
case "$2" in
  git-upload-pack*fixture/fork.git*) exec git upload-pack "$CLEANUP_TEST_REMOTE" ;;
  git-receive-pack*fixture/fork.git*)
    mode=$(cat "$CLEANUP_TEST_OPEN" 2>/dev/null)
    case "$mode" in
      deny-push) exit 1 ;;
      advance-tip) git -C "$CLEANUP_TEST_REMOTE" update-ref "$CLEANUP_TEST_REF" "$CLEANUP_TEST_NEXT" || exit 1 ;;
      race-restore)
        if ! git -C "$CLEANUP_TEST_REMOTE" show-ref --verify --quiet "$CLEANUP_TEST_REF"; then
          git -C "$CLEANUP_TEST_REMOTE" update-ref "$CLEANUP_TEST_REF" "$CLEANUP_TEST_NEXT" || exit 1
        fi ;;
    esac
    exec git receive-pack "$CLEANUP_TEST_REMOTE" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  await run(['config', 'core.sshCommand', ssh]);
  await run(['config', 'ssh.variant', 'simple']);
  const bin = join(root, 'bin');
  const response = join(root, 'pr.json');
  const open = join(root, 'open-pr.json');
  await mkdir(bin);
  await writeFile(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const endpoint = process.argv[5] || '';
let mode = fs.existsSync(process.env.CLEANUP_TEST_OPEN) ? fs.readFileSync(process.env.CLEANUP_TEST_OPEN, 'utf8') : '';
if (mode.startsWith('race-')) {
  const present = spawnSync('git', ['-C', process.env.CLEANUP_TEST_REMOTE, 'show-ref', '--verify', '--quiet', process.env.CLEANUP_TEST_REF]).status === 0;
  mode = present ? '' : mode.slice(5);
}
if (endpoint === 'repos/fixture/fork/pulls/1') process.stdout.write(fs.readFileSync(process.env.CLEANUP_TEST_PR));
else if (mode === 'api-failure') process.exit(1);
else if (endpoint === 'graphql') {
  const pageInfo = { hasNextPage: false };
  const nodes = mode === 'base-changed' ? [{
    updatedAt: new Date().toISOString(),
    timelineItems: { pageInfo, nodes: [{ previousRefName: process.env.CLEANUP_TEST_REF.slice('refs/heads/'.length) }] },
  }] : [];
  process.stdout.write(JSON.stringify({ data: { repository: { pullRequests: { pageInfo, nodes } } } }));
}
else if (endpoint.startsWith('search/issues?q=')) {
  const closed = decodeURIComponent(endpoint).includes('is:closed');
  process.stdout.write(JSON.stringify({ incomplete_results: false, total_count: (closed ? mode === 'closed' : mode === 'cross-repo') ? 1 : 0 }));
}
else if (endpoint.startsWith('repos/fixture/fork/pulls?state=open')) {
  process.stdout.write(mode === 'restore' || endpoint.includes('&' + mode + '=') ? '[{}]' : '[]');
} else process.exit(1);
`,
    { mode: 0o700 },
  );
  // Preserve the isolated test HOME, replacing only the two network clients.
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    CLEANUP_TEST_REMOTE: remote,
    CLEANUP_TEST_PR: response,
    CLEANUP_TEST_OPEN: open,
    CLEANUP_TEST_REF: `refs/heads/${branch}`,
    CLEANUP_TEST_NEXT: merge,
  };
  const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(old))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  const pull = {
    merged: true,
    merge_commit_sha: merge,
    head: { ref: branch, sha: head, repo: { full_name: repoName } },
    base: { ref: target, sha: merge, repo: { full_name: repoName } },
  };
  await writeFile(response, JSON.stringify(pull));
  return {
    projects,
    id,
    worktree,
    branch,
    base,
    head,
    root,
    remote,
    run,
    target,
    targetCwd,
    open,
    response,
    pull,
    resourceRoot,
    projectsRoot,
    remoteTip: () =>
      run(['for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`], remote),
  };
}

function sweeper(
  { projects, id }: Awaited<ReturnType<typeof fixture>>,
  willRemove?: () => Promise<void>,
) {
  const cleanup = new MergedWorktreeCleanup({
    projects,
    claimWorker: () => () => {},
    checkoutSettled: () => Promise.resolve(),
    isClosed: () => false,
    removeProjectWorktree: async (cwd, repo, guard) => {
      await willRemove?.();
      guard();
      await git(repo, ['worktree', 'remove', '--', cwd]);
    },
  });
  return async () => {
    cleanup.reclaim(id, true);
    await cleanup.settled(id);
  };
}

test('fork cleanup defaults to preview and keeps the task report and Git range after authorization', async (t) => {
  const setup = await fixture(t, 'squash');
  const { projects, id, worktree, branch, base, head, targetCwd, run, remoteTip, projectsRoot } =
    setup;
  const sweep = sweeper(setup);
  await projects.setAutoCleanup(id, true);
  await sweep();
  const preview = await projects.previewWorktreeCleanup(id);
  assert.equal(
    preview.find((entry) => entry.resourceKind === 'worktree')?.verdict,
    'eligible-candidate',
    JSON.stringify(preview),
  );
  assert.equal(
    preview.find((entry) => entry.resourceKind === 'local-branch')?.missingPermission,
    'separate-delete-authorization',
  );
  const remoteEntry = preview.find((entry) => entry.resourceKind === 'remote-branch');
  assert.equal(remoteEntry?.verdict, 'eligible-candidate');
  assert.equal(remoteEntry.missingPermission, 'separate-delete-authorization');
  assert.equal(existsSync(worktree), true);
  assert.equal(await remoteTip(), head);

  await projects.setAutoCleanup(id, true, 'merged-task-resources-v1');
  await sweep();
  assert.equal(existsSync(worktree), false);
  assert.equal(await run(['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`]), '');
  const diff = await projects.readWorkerDiff(id, 'W1');
  assert.deepEqual(diff, { cwd: targetCwd, range: { base, head } });
  assert.equal((await projects.readFile(id, 'tasks/T1/workers/W1/HANDOFF.md')).content, handoff);
  assert.equal(projects.find(id)?.tasks[0].workers[0].lastReport, 'Shipped the change.');
  assert.ok(await run(['cat-file', '-p', head]));
  await sweep();
  assert.equal(projects.find(id)?.tasks[0].workers[0].cleanup?.state, 'removed');
  assert.equal(await remoteTip(), head);

  await projects.setAutoCleanup(id, true, 'merged-task-resources-v2');
  await sweep();
  assert.equal(await remoteTip(), '');
  const reopened = await ProjectService.open(projectsRoot, () => {});
  assert.deepEqual(reopened.find(id)?.tasks[0].workers[0].remoteCleanup, {
    state: 'deleted',
    repository: `github.com/${repoName}`,
    branch,
    head,
  });
});

test('remote cleanup restores the exact task tip after a new PR or a failed post-delete check', async (t) => {
  for (const mode of [
    'race-head',
    'race-base',
    'race-cross-repo',
    'race-closed',
    'race-base-changed',
    'race-api-failure',
  ]) {
    await t.test(mode, async (t) => {
      const setup = await fixture(t, 'squash');
      const { projects, id, open, head, remoteTip } = setup;
      await projects.setAutoCleanup(id, true, 'merged-task-resources-v2');
      await writeFile(open, mode);
      const sweep = sweeper(setup);
      await sweep();
      assert.equal(await remoteTip(), head);
      const result = projects.find(id)?.tasks[0].workers[0].remoteCleanup;
      assert.equal(result?.state, 'restored');
      assert.match(result.reason ?? '', /pull request/i);
      await sweep();
      assert.equal(await remoteTip(), head);
    });
  }
});

test('remote cleanup honors a revocation while the final checks are running', async (t) => {
  const setup = await fixture(t, 'merge');
  const { projects, id, head, remoteTip } = setup;
  await projects.setAutoCleanup(id, true, 'merged-task-resources-v2');
  const savingRevocation = deferred();
  const finishSave = deferred();
  const save = ProjectStore.prototype.save;
  t.mock.method(
    ProjectStore.prototype,
    'save',
    async function (this: ProjectStore, ...args: Parameters<typeof save>) {
      if (args[0].some((record) => record.id === id && record.autoCleanup === false)) {
        savingRevocation.resolve();
        await finishSave.promise;
      }
      return save.apply(this, args);
    },
  );
  const checked = deferred();
  const setWorkerCleanup = projects.setWorkerCleanup.bind(projects);
  t.mock.method(projects, 'setWorkerCleanup', (...args: Parameters<typeof setWorkerCleanup>) => {
    if (args[2].remoteCleanup && args[2].remoteCleanup.state !== 'checking') checked.resolve();
    return setWorkerCleanup(...args);
  });
  let revoked: Promise<unknown> | undefined;
  const unsubscribe = projects.onChange(() => {
    if (projects.find(id)?.tasks[0].workers[0].remoteCleanup?.state === 'checking')
      revoked ??= projects.setAutoCleanup(id, false);
  });
  t.after(unsubscribe);
  const sweeping = sweeper(setup)();
  let tipDuringSave: string;
  try {
    await Promise.race([savingRevocation.promise, sweeping]);
    await Promise.race([checked.promise, sweeping]);
    tipDuringSave = await remoteTip();
  } finally {
    finishSave.resolve();
    await sweeping;
  }
  assert.ok(revoked);
  await revoked;
  assert.equal(await remoteTip(), head);
  assert.equal(projects.find(id)?.cleanupAuthorization, undefined);
  assert.equal(tipDuringSave, head);
});

test('remote cleanup stays blocked after a failed revocation write', async (t) => {
  const setup = await fixture(t, 'merge');
  const { projects, id, head, remoteTip } = setup;
  const sweep = sweeper(setup);
  await projects.setAutoCleanup(id, true, 'merged-task-resources-v2');
  const error = new Error('disk full');
  t.mock.method(
    ProjectStore.prototype,
    'save',
    async () => {
      throw error;
    },
    { times: 1 },
  );

  await assert.rejects(projects.setAutoCleanup(id, false), error);
  await sweep();
  assert.equal(await remoteTip(), head);

  await projects.setAutoCleanup(id, true, 'merged-task-resources-v2');
  await sweep();
  assert.equal(await remoteTip(), '');
});

test('a saved interrupted deletion can restore the original tip after restart and revocation', async (t) => {
  const setup = await fixture(t, 'squash');
  const { projects, id, head, branch, run, remote, remoteTip, projectsRoot } = setup;
  const worker = projects.find(id)!.tasks[0].workers[0];
  await projects.setWorkerCleanup(id, worker, {
    remoteCleanup: { state: 'checking', repository: `github.com/${repoName}`, branch, head },
  });
  await run(['update-ref', '-d', `refs/heads/${branch}`, head], remote);
  const reopened = await ProjectService.open(projectsRoot, () => {});
  await sweeper({ ...setup, projects: reopened })();
  assert.equal(await remoteTip(), head);
  assert.equal(reopened.find(id)?.tasks[0].workers[0].remoteCleanup?.state, 'restored');
  assert.equal(reopened.find(id)?.cleanupAuthorization, undefined);
});

test('remote cleanup does not overwrite a ref advanced during deletion or recreated during restoration', async (t) => {
  for (const mode of ['advance-tip', 'race-restore']) {
    await t.test(mode, async (t) => {
      const setup = await fixture(t, 'squash');
      const { projects, id, open, pull, remoteTip } = setup;
      await projects.setAutoCleanup(id, true, 'merged-task-resources-v2');
      await writeFile(open, mode);
      const sweep = sweeper(setup);
      await sweep();
      assert.equal(await remoteTip(), pull.merge_commit_sha);
      await sweep();
      assert.equal(await remoteTip(), pull.merge_commit_sha);
      assert.equal(projects.find(id)?.tasks[0].workers[0].remoteCleanup?.state, 'kept');
    });
  }
});

test('remote cleanup retains unchecked, unmerged, foreign and protected branches', async (t) => {
  const setup = await fixture(t, 'merge');
  const { projects, id, branch, open, response, pull, remoteTip, remote, run, head, target } =
    setup;
  const sweep = sweeper(setup);
  await projects.setAutoCleanup(id, true, 'merged-task-resources-v2');
  await run(['update-ref', 'refs/heads/someone-elses-branch', head], remote);
  for (const mode of ['base', 'head', 'cross-repo', 'api-failure', 'deny-push']) {
    await writeFile(open, mode);
    await sweep();
    assert.equal(await remoteTip(), head, mode);
  }
  await rm(open);
  for (const changedPull of [
    { ...pull, merged: false },
    { ...pull, head: { ...pull.head, repo: { full_name: 'other/fork' } } },
  ]) {
    await writeFile(response, JSON.stringify(changedPull));
    await sweep();
    assert.equal(await remoteTip(), head);
  }
  await writeFile(response, JSON.stringify(pull));
  await run(['symbolic-ref', 'HEAD', `refs/heads/${branch}`], remote);
  await sweep();
  assert.equal(await remoteTip(), head);
  await run(['symbolic-ref', 'HEAD', 'refs/heads/main'], remote);
  await sweep();
  assert.equal(await remoteTip(), '');
  assert.ok(await run(['rev-parse', '--verify', 'refs/heads/main'], remote));
  assert.equal(
    await run(['rev-parse', '--verify', `refs/heads/${target}`], remote),
    pull.merge_commit_sha,
  );
  assert.equal(
    await run(['rev-parse', '--verify', 'refs/heads/someone-elses-branch'], remote),
    head,
  );
});

test('main cleanup rechecks open pull requests, local changes, borrowed dependencies and revoked authorization', async (t) => {
  const setup = await fixture(t, 'merge', true);
  const { projects, id, worktree, open, root } = setup;
  const worktreeEntry = async () =>
    (await projects.previewWorktreeCleanup(id)).find((entry) => entry.resourceKind === 'worktree');
  await projects.setAutoCleanup(id, true, 'merged-task-resources-v1');
  const sweep = sweeper(setup);
  for (const filter of ['head', 'base', 'cross-repo']) {
    await writeFile(open, filter);
    assert.match((await worktreeEntry())?.retainReasons[0] ?? '', /open pull request/);
    await sweep();
    assert.equal(existsSync(worktree), true);
  }
  await rm(open);
  await writeFile(join(worktree, '.env'), 'local value');
  assert.ok((await worktreeEntry())?.retainReasons.includes('ignored-local-only-files-present'));
  await rm(join(worktree, '.env'));
  const modulePath = join(worktree, 'library');
  await mkdir(modulePath);
  await mkdir(join(root, 'checkout/node_modules'));
  await symlink(modulePath, join(root, 'checkout/node_modules/dependency'));
  assert.ok((await worktreeEntry())?.retainReasons.includes('external-package-inbound-link'));
  await rm(join(root, 'checkout/node_modules/dependency'));
  await rm(modulePath, { recursive: true });

  const revoke = sweeper(setup, async () => {
    await projects.setAutoCleanup(id, false);
  });
  await revoke();
  assert.equal(existsSync(worktree), true);
  assert.equal(projects.find(id)?.cleanupAuthorization, undefined);
});

test('a rebased delivery is retained when its remote target no longer contains the task changes', async (t) => {
  const setup = await fixture(t, 'rebase');
  const { projects, id, targetCwd, target, remote, run } = setup;
  const worktreeEntry = async () =>
    (await projects.previewWorktreeCleanup(id)).find((entry) => entry.resourceKind === 'worktree');
  assert.equal((await worktreeEntry())?.verdict, 'eligible-candidate');
  await run(['revert', '--no-edit', 'HEAD'], targetCwd);
  await run(['push', remote, target], targetCwd);
  assert.equal((await worktreeEntry())?.verdict, 'retain');
});

test('only registered disposable resources are removed and a managed test stops through its launcher', async (t) => {
  const setup = await fixture(t, 'merge');
  const { projects, id, worktree, resourceRoot } = setup;
  const helper = join(process.cwd(), '../tools/project-cleanup-resources.cjs');
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      '-e',
      `
    const { allocateCleanupResource } = require(process.argv[1]);
    const fs = require('node:fs');
    const p = allocateCleanupResource('dependencies', 'deps-');
    fs.writeFileSync(p + '/cache', 'rebuildable');
    process.stdout.write(p);
  `,
      helper,
    ],
    { env: { ...process.env, DROIDEX_PROJECT_CLEANUP_ROOT: resourceRoot.path } },
  );
  const resources = await projects.previewWorktreeCleanup(id);
  assert.equal(
    resources.find((entry) => entry.resourceKind === 'dependencies')?.verdict,
    'eligible-candidate',
  );
  const unmanaged = join(resourceRoot.path, 'evidence');
  await mkdir(unmanaged);
  await writeFile(join(unmanaged, 'report.md'), 'keep');
  const runner = spawn(
    process.execPath,
    [
      '-e',
      `
    const { spawn } = require('node:child_process');
    const { allocateCleanupResource, watchCleanupRequest } = require(process.argv[1]);
    const p = allocateCleanupResource('temporary', 'test-', 'test');
    const child = spawn(process.execPath, ['-e', 'process.on("disconnect",()=>process.exit()); setInterval(() => {}, 1000)'], { cwd: p, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    watchCleanupRequest(p, child);
    process.stdout.write(p + '\\n');
  `,
      helper,
    ],
    {
      env: { ...process.env, DROIDEX_PROJECT_CLEANUP_ROOT: resourceRoot.path },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const exited = once(runner, 'exit');
  t.after(() => {
    if (runner.exitCode === null) runner.kill();
  });
  const [path] = await once(runner.stdout, 'data');
  const profile = String(path).trim();
  const live = await projects.previewWorktreeCleanup(id);
  assert.equal(
    live.find((entry) => entry.resourceKind === 'test-instance')?.verdict,
    'eligible-candidate',
    JSON.stringify(live),
  );
  await sweeper(setup)();
  assert.equal(runner.exitCode, null);
  assert.equal(existsSync(profile), true);
  await projects.setAutoCleanup(id, true, 'merged-task-resources-v1');
  await sweeper(setup)();
  await exited;
  assert.equal(existsSync(profile), false);
  assert.equal(existsSync(stdout), false);
  assert.equal(existsSync(unmanaged), true);
  assert.equal(existsSync(worktree), false);
});
