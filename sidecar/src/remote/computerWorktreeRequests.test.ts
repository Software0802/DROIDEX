import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createComputerAuthorizedDirs } from './computerAuthorizedDirs.js';
import { createComputerProjectsHost } from './computerProjectsHost.js';
import { createComputerSessionPolicy } from './computerSessionPolicy.js';
import { createComputerWorktreeRequests } from './computerWorktreeRequests.js';

test('worktree requests replay after concurrent calls and restart, and interrupted intent stays unconfirmed', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'worktree-requests-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'workspace', 'project');
  await fs.mkdir(repo, { recursive: true });
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'synthetic');
  const dirs = createComputerAuthorizedDirs({ filePath: path.join(root, 'authorized.json') });
  await dirs.addDirectory(path.dirname(repo), 'workspace');
  const policy = createComputerSessionPolicy({ filePath: path.join(root, 'policy.json') });
  const ledger = path.join(root, 'ledger.sqlite');
  const makeHost = () =>
    createComputerProjectsHost({
      authorizedDirs: dirs,
      policy,
      backend: { hasKnownSession: async () => false },
      worktreeRequestFile: ledger,
    });
  const request = {
    clientRequestId: 'stable-request',
    projectPath: repo,
    branch: 'feature/one',
    base: 'main',
    newBranch: true,
  };
  let host = makeHost();
  const [first, concurrent] = await Promise.all([
    host.createWorktree('device-a', request),
    host.createWorktree('device-a', request),
  ]);
  assert.deepEqual(concurrent, first);
  assert.deepEqual(await host.createWorktree('device-a', request), first);
  await assert.rejects(
    host.createWorktree('device-a', { ...request, branch: 'feature/other' }),
    /differs/,
  );
  await host.close();
  host = makeHost();
  assert.deepEqual(await host.createWorktree('device-a', request), first);
  assert.equal(
    git('worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree ')).length,
    2,
  );
  await host.close();

  const interrupted = { ...request, clientRequestId: 'interrupted', branch: 'feature/interrupted' };
  const canonicalRepo = await fs.realpath(repo);
  const store = createComputerWorktreeRequests(ledger);
  assert.equal(
    store.begin(
      'device-a',
      interrupted.clientRequestId,
      canonicalRepo,
      JSON.stringify([canonicalRepo, interrupted.branch, interrupted.base, true, false, null]),
    ).status,
    'new',
  );
  assert.equal(
    store.begin('device-b', interrupted.clientRequestId, canonicalRepo, 'different device').status,
    'new',
  );
  assert.equal(
    store.begin(
      'device-a',
      interrupted.clientRequestId,
      path.join(canonicalRepo, 'other'),
      'different project',
    ).status,
    'conflict',
  );
  store.close();
  // Model a process loss after Git succeeded but before its result was committed.
  git(
    'worktree',
    'add',
    '-b',
    interrupted.branch,
    path.join(repo, '.worktrees', 'interrupted'),
    'main',
  );
  host = makeHost();
  await assert.rejects(
    host.createWorktree('device-a', interrupted),
    (error: unknown) =>
      error instanceof Error && 'code' in error && error.code === 'worktree_unconfirmed',
  );
  assert.equal(
    git('worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree ')).length,
    3,
  );
  await dirs.removeDirectory(path.dirname(repo));
  await assert.rejects(host.createWorktree('device-a', request), (error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 'path_not_authorized',
  );
  await host.close();
});
