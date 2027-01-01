import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { git } from '../gitWorktrees.js';
import { pinMemberDependencies, prepareMemberDependencies } from './memberDependencies.js';
import { createMemberWorkspace } from './memberWorkspace.js';

const current = () => undefined;

async function write(cwd: string, file: string, value: string, mode?: number) {
  const path = join(cwd, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value, { mode });
}

async function project(t: test.TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'member-dependencies-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  await git(root, ['init', '-q', '-b', 'project', cwd]);
  const inputs = [
    'package.json',
    'package-lock.json',
    'sidecar/package.json',
    'sidecar/package-lock.json',
  ];
  for (const file of inputs) await write(cwd, file, '{"packages":{}}\n');
  await write(cwd, '.gitignore', 'node_modules\n.droidex-dependencies*/\n');
  await git(cwd, ['add', '--', '.gitignore', ...inputs]);
  await git(cwd, [
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-qm',
    'start',
  ]);
  return { root, cwd, inputs };
}

async function seedFor(root: string, cwd: string, inputs: string[]) {
  const seed = join(root, 'seed');
  for (const file of inputs) await write(seed, file, await readFile(join(cwd, file), 'utf8'));
  const electron = 'node_modules/electron';
  const dist = `${electron}/dist/Electron.app/Contents`;
  const framework = `${dist}/Frameworks/Electron Framework.framework`;
  const executable = 'Electron.app/Contents/MacOS/Electron';
  await write(seed, `${electron}/path.txt`, executable);
  await write(seed, `${electron}/package.json`, '{"version":"1.0.0"}');
  await write(seed, `${electron}/dist/version`, '1.0.0');
  await write(seed, `${electron}/dist/${executable}`, `#!/bin/sh\necho ${process.arch}\n`, 0o755);
  await write(seed, `${framework}/Electron Framework`, '');
  await write(seed, `${framework}/Resources/icudtl.dat`, '');
  await write(seed, `${framework}/Resources/resources.pak`, '');
  await write(
    seed,
    `${dist}/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper`,
    '',
    0o755,
  );
  await write(seed, 'node_modules/.bin/esbuild', '#!/bin/sh\nexit 0\n', 0o755);
  await write(seed, 'sidecar/node_modules/.bin/esbuild', '#!/bin/sh\nexit 0\n', 0o755);
  await write(seed, 'node_modules/node-pty/index.js', 'module.exports = {};\n');
  await write(seed, 'node_modules/sherpa-onnx-node/index.js', 'module.exports = {};\n');
  await pinMemberDependencies(seed);
  return seed;
}

test('a Project without a local seed keeps its normal checkout', async (t) => {
  const { cwd } = await project(t);
  const member = await createMemberWorkspace({ cwd, title: 'ordinary' }, current);
  assert.equal(existsSync(join(member.cwd, 'node_modules')), false);
  assert.equal(existsSync(join(member.cwd, 'sidecar', 'node_modules')), false);
});

test(
  'concurrent members each receive independent dependencies before starting',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { cwd, root, inputs } = await project(t);
    const seed = await seedFor(root, cwd, inputs);
    await git(cwd, ['config', 'extensions.worktreeConfig', 'true']);
    await git(cwd, ['config', '--worktree', 'droidex.dependencySeed', seed]);
    // A worktree hook would fail this start. The opted-in offline setup skips it.
    await write(cwd, '.git/hooks/post-checkout', '#!/bin/sh\nexit 7\n', 0o755);
    const [first, second] = await Promise.all(
      ['first', 'second'].map((title) => createMemberWorkspace({ cwd, title }, current)),
    );
    for (const member of [first, second]) {
      for (const modules of ['node_modules', 'sidecar/node_modules'])
        assert.ok((await realpath(join(member.cwd, modules))).startsWith(member.cwd + '/'));
    }
    const marker = 'node_modules/electron/path.txt';
    await write(first.cwd, marker, 'changed');
    assert.equal(
      await readFile(join(second.cwd, marker), 'utf8'),
      await readFile(join(seed, marker), 'utf8'),
    );
    await first.remove();
    assert.equal(existsSync(first.cwd), false);
    assert.ok(existsSync(join(second.cwd, marker)));
  },
);

test(
  'a mismatched lock, missing seed or incomplete Electron leaves no dependency directories',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { cwd, root, inputs } = await project(t);
    const seed = await seedFor(root, cwd, inputs);
    const before = await readdir(cwd);
    const lock = join(cwd, 'sidecar', 'package-lock.json');
    await writeFile(lock, '{}');
    assert.equal(await prepareMemberDependencies(cwd, seed, current), undefined);
    assert.equal(await prepareMemberDependencies(cwd, join(root, 'missing'), current), undefined);
    await writeFile(lock, await readFile(join(seed, 'sidecar', 'package-lock.json')));
    await rm(join(seed, 'node_modules', 'electron', 'path.txt'));
    assert.equal(await prepareMemberDependencies(cwd, seed, current), undefined);
    assert.deepEqual(await readdir(cwd), before);
  },
);

test(
  'cancellation after the root clone removes staging without publishing either copy',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { cwd, root, inputs } = await project(t);
    const seed = await seedFor(root, cwd, inputs);
    const before = await readdir(cwd);
    const check = () => {
      const staged = readdirSync(cwd).find((entry) => entry.startsWith('.droidex-dependencies-'));
      if (staged && existsSync(join(cwd, staged, 'node_modules', 'electron', 'path.txt'))) {
        throw new Error('Cancelled');
      }
    };
    await assert.rejects(prepareMemberDependencies(cwd, seed, check), /Cancelled/);
    assert.deepEqual(await readdir(cwd), before);
  },
);
