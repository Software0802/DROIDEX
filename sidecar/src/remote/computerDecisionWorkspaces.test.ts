import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createComputerAuthorizedDirs,
  assertPathWithinAuthorizedRootsLexical,
} from './computerAuthorizedDirs';
import { createDecisionWorkspaces } from './computerDecisionWorkspaces';

test('workspace authorization excludes a sibling and external junction target', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'approval-workspaces-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const authorized = path.join(root, 'allowed');
  const outside = path.join(root, 'outside');
  await fs.mkdir(path.join(authorized, 'project'), { recursive: true });
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(authorized, 'escape'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const dirs = createComputerAuthorizedDirs({ filePath: path.join(root, 'authorized.json') });
  await dirs.addDirectory(authorized);
  const workspaces = createDecisionWorkspaces(dirs);
  const listed = await workspaces.listProjects();
  assert.deepEqual(
    listed.projects.map((item) => item.name),
    ['project'],
  );
  await assert.rejects(dirs.assertAuthorizedDirectory(outside));
  await assert.rejects(dirs.assertAuthorizedDirectory(path.join(authorized, 'escape')));
  assert.throws(() =>
    assertPathWithinAuthorizedRootsLexical('C:\\allowed-else\\repo', ['C:\\allowed'], 'win32'),
  );
});
