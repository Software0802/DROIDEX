import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';

import { git } from '../gitWorktrees.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { start } from '../testing/leadToolFixture.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';
import { readEnvironment, startingPoint } from './projectEnvironment.js';

// Temporary folders are open to every member, so a folder to guard cannot be one.
async function guardedFolder(t: test.TestContext) {
  const cache = join(import.meta.dirname, '../../node_modules/.cache');
  await mkdir(cache, { recursive: true });
  const folder = await realpath(await mkdtemp(join(cache, 'project-folder-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

async function editingWorker(t: test.TestContext) {
  const context = await runningWorker(t);
  const { h, appSessionId } = context;
  const interactions = h.manager.interactions.interactionsFor({ id: appSessionId });
  const worktree = h.manager.sessionSummary(appSessionId)?.cwd;
  assert.ok(worktree);
  const step = (path: string) => ({ toolName: 'Edit', input: { file_path: path } });
  let asked = 0;
  const edit = (path: string) =>
    interactions.requestApproval({
      request: {
        appSessionId,
        requestId: `edit-${String(++asked)}`,
        kind: 'edit',
        title: 'Edit',
        detail: path,
        raw: step(path),
        canAlwaysAllow: true,
      },
      signature: `edit::${path}`,
      confirmationType: 'edit',
    });
  const review = (path: string) =>
    interactions.requiresApprovalReview?.('edit', step(path), 'observation');
  return { ...context, worktree, edit, review, interactions };
}

test('a worker’s edit outside its folders waits for the user, once for each step', async (t) => {
  const { record, edit, review, flush, runtime, id, worktree, interactions } =
    await editingWorker(t);
  const outside = join(await guardedFolder(t), 'notes.txt');
  await symlink(await guardedFolder(t), join(worktree, 'linked'));

  assert.equal(await edit(join(worktree, 'src/a.ts')), 'proceed_once');
  assert.equal(await edit('src/a.ts'), 'proceed_once');
  assert.equal(await edit('/tmp/scratch.txt'), 'proceed_once');
  assert.equal(review('src/a.ts'), false);
  // Reading outside is not changing it: no step that only reads is ever held.
  const elsewhere = { file_path: outside, path: outside };
  for (const toolName of ['Read', 'Grep', 'Glob'])
    assert.equal(
      interactions.requiresApprovalReview?.('other', { toolName, input: elsewhere }, 'observation'),
      false,
      toolName,
    );
  const acpRead = { toolCallId: 'r', kind: 'read', locations: [{ path: outside }] };
  assert.equal(interactions.requiresApprovalReview?.('other', acpRead, 'observation'), false);
  for (const path of [outside, relative(worktree, outside), 'linked/b.ts'])
    assert.equal(review(path), true, path);

  for (let step = 0; step < 2; step++) {
    const pending = edit(outside);
    await flush();
    const [item] = record().waiting;
    assert.equal(item.kind, 'gate');
    assert.ok(item.kind === 'gate' && item.text.includes(`File: ${outside}`), item.kind);
    await runtime.answerGate(id, item.id, 'Approve');
    assert.equal(await pending, 'proceed_once');
  }
});

test('a command that writes outside the member’s folders waits for the user as an edit does', async (t) => {
  const { record, flush, runtime, id, worktree, interactions } = await editingWorker(t);
  const outside = await guardedFolder(t);
  const review = (command: string) =>
    interactions.requiresApprovalReview?.('exec', { toolName: 'Bash', input: { command } });
  for (const command of [
    'npm test > /dev/null 2>&1',
    'echo x 2>/dev/stderr | tee /dev/tty',
    `cd ${outside} && git log 2>&1 | head`,
    `cp ${outside}/a.txt src/a.txt`,
    `cp a.txt ${worktree}/b.txt`,
  ])
    assert.equal(review(command), false, command);
  for (const command of [
    `cp a.txt ${outside}/`,
    `echo x >> ${outside}/a.txt`,
    `cd ${outside} && truncate -s 0 a.txt`,
    `echo x &> ${outside}/a.txt`,
    'echo x > /dev/disk9',
  ])
    assert.equal(review(command), true, command);

  const command = `cp a.txt ${outside}/`;
  const pending = interactions.requestApproval({
    request: {
      appSessionId: record().tasks[0].workers[0].appSessionId ?? '',
      requestId: 'copy',
      kind: 'exec',
      title: 'Bash',
      detail: command,
      raw: { toolName: 'Bash', input: { command } },
      canAlwaysAllow: true,
    },
    confirmationType: 'exec',
  });
  await flush();
  const [item] = record().waiting;
  assert.ok(item.kind === 'gate' && item.text.includes(`Command: ${command}`));
  await runtime.answerGate(id, item.id, 'Deny');
  assert.equal(await pending, 'refuse');
});

test('an added folder reaches members from their next start, and a lost one is said', async (t) => {
  const { h, projects, id, record, call, edit, review, worktree } = await editingWorker(t);
  const added = await guardedFolder(t);
  await projects.setPreferences(id, { kind: 'add-folder', path: added });
  // The member already working keeps what it started with.
  assert.equal(review(join(added, 'a.txt')), true);

  await assert.rejects(
    projects.setPreferences(id, { kind: 'add-folder', path: join(added, 'nowhere') }),
    /not a folder/,
  );
  await assert.rejects(
    projects.setPreferences(id, { kind: 'add-folder', path: join(record().cwd, '.') }),
    /inside the Project/,
  );

  // The next member to start has it.
  const next = new FakeFactorySession('next', {}, h.calls);
  h.runtime.createQueue.push(next);
  await call('start_agent', { ...start, task: 'T2' });
  await next.waitForPrompts(1);
  const second = record().tasks[1].workers[0];
  assert.ok(second.appSessionId);
  const nextReview = h.manager.interactions
    .interactionsFor({ id: second.appSessionId })
    .requiresApprovalReview?.(
      'edit',
      { toolName: 'Edit', input: { file_path: join(added, 'a.txt') } },
      'observation',
    );
  assert.equal(nextReview, false);

  await rename(added, `${added}-moved`);
  t.after(() => rm(`${added}-moved`, { recursive: true, force: true }));
  assert.deepEqual((await readEnvironment(record())).folders, [{ path: added, missing: true }]);
  await call('start_agent', { ...start, task: 'T1' }, /moved or removed/);
  assert.equal(await edit(join(worktree, 'still-here.ts')), 'proceed_once');

  await projects.setPreferences(id, { kind: 'remove-folder', path: added });
  assert.equal(record().extraFolders, undefined);
});

test('new tasks start from the chosen branch, and never from another when it is gone', async (t) => {
  const { h, projects, id, record, call } = await editingWorker(t);
  await git(h.home, ['checkout', '-q', '-b', 'release']);
  await git(h.home, [
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'Release work',
  ]);
  const tip = await git(h.home, ['rev-parse', 'HEAD']);
  await git(h.home, ['checkout', '-q', '--detach', 'HEAD~1']);
  await assert.rejects(
    projects.setPreferences(id, { kind: 'base', branch: 'refs/heads/nothing' }),
    /not a branch/,
  );
  await projects.setPreferences(id, { kind: 'base', branch: 'refs/heads/release' });

  const next = new FakeFactorySession('next', {}, h.calls);
  h.runtime.createQueue.push(next);
  await call('start_agent', { ...start, task: 'T2' });
  await next.waitForPrompts(1);
  const { worktree } = record().tasks[1].workers[0];
  assert.ok(worktree);
  assert.equal(await git(worktree, ['rev-parse', 'HEAD']), tip);

  await git(h.home, ['branch', '-D', 'release']);
  await assert.rejects(startingPoint(record(), true), /release, which no longer exists/);
  assert.equal((await readEnvironment(record())).baseMissing, true);
});

test('new tasks use the fork tip even when the local integration branch and checkout differ', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'project-start-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'checkout');
  await git(root, ['init', '-q', '-b', 'integration/project', cwd]);
  const commit = (message: string) =>
    git(cwd, [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      message,
    ]);
  await commit('Local integration');
  const local = await git(cwd, ['rev-parse', 'HEAD']);
  const fork = join(root, 'fork.git');
  await git(root, ['init', '-q', '--bare', fork]);
  await git(cwd, ['switch', '-qc', 'other']);
  await commit('Merged on fork');
  const remote = await git(cwd, ['rev-parse', 'HEAD']);
  // Push before naming the remote so Git cannot update its tracking ref.
  await git(cwd, ['push', '-q', fork, 'HEAD:refs/heads/integration/project']);
  await git(cwd, ['remote', 'add', 'fork', fork]);
  await commit('Unrelated local work');
  const head = await git(cwd, ['rev-parse', 'HEAD']);
  const project = { cwd, integrationBranch: 'integration/project' };
  assert.equal(await startingPoint(project, false), local);
  assert.equal(await startingPoint(project, true), remote);
  assert.equal(await git(cwd, ['rev-parse', 'HEAD']), head);
  await rename(fork, `${fork}.offline`);
  assert.equal(await startingPoint(project, true), remote);
  assert.equal(await startingPoint({ cwd, integrationBranch: 'missing' }, false), head);
  assert.equal(await startingPoint({ cwd }, true), undefined);
});
