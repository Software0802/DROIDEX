import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import test from 'node:test';

import { git } from '../gitWorktrees.js';
import { start } from '../testing/leadToolFixture.js';
import { runningWorker } from '../testing/projectRuntimeFixture.js';
import { environmentChanged, readEnvironment, startingPoint } from './projectEnvironment.js';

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
  return { ...context, worktree, edit, review };
}

test('a worker’s edit outside its folders waits for the user, once for each step', async (t) => {
  const { record, edit, review, flush, runtime, id, worktree } = await editingWorker(t);
  const outside = join(await guardedFolder(t), 'notes.txt');
  await symlink(await guardedFolder(t), join(worktree, 'linked'));

  assert.equal(await edit(join(worktree, 'src/a.ts')), 'proceed_once');
  assert.equal(await edit('src/a.ts'), 'proceed_once');
  assert.equal(await edit('/tmp/scratch.txt'), 'proceed_once');
  assert.equal(review('src/a.ts'), false);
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

test('an added folder reaches members from their next start, and a lost one is said', async (t) => {
  const { projects, id, record, call, edit, review, worktree } = await editingWorker(t);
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
    /already part of/,
  );

  await rename(added, `${added}-moved`);
  t.after(() => rm(`${added}-moved`, { recursive: true, force: true }));
  assert.deepEqual((await readEnvironment(record())).folders, [{ path: added, missing: true }]);
  await call('start_agent', { ...start, task: 'T2' }, /moved or removed/);
  assert.equal(await edit(join(worktree, 'still-here.ts')), 'proceed_once');

  await projects.setPreferences(id, { kind: 'remove-folder', path: added });
  assert.equal(record().extraFolders, undefined);
});

test('new tasks start from the chosen branch, and never from another when it is gone', async (t) => {
  const { record, h } = await editingWorker(t);
  // The fixture's folder becomes a repository after its Project is made.
  const repo = { ...record(), hasGit: undefined };
  assert.equal(await startingPoint(repo, true), undefined);
  await git(h.home, ['branch', 'release']);
  await assert.rejects(
    environmentChanged(repo, { kind: 'base', branch: 'refs/heads/nothing' }),
    /not a branch/,
  );
  const chosen = await environmentChanged(repo, { kind: 'base', branch: 'refs/heads/release' });
  assert.equal(await startingPoint(chosen, true), 'refs/heads/release');
  await git(h.home, ['branch', '-D', 'release']);
  await assert.rejects(startingPoint(chosen, true), /release, which no longer exists/);
  assert.equal((await readEnvironment(chosen)).baseMissing, true);
});
