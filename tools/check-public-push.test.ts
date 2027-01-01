import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkPublicPush } from './check-public-push.mjs';

test('checks every newly pushed commit, including merge parents and multiple refs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-push-identity-'));
  const original = process.cwd();
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const identity = { name: 'Test User', email: '123+test@users.noreply.github.com' };
  try {
    process.chdir(dir);
    git('init', '-q');
    git('config', 'user.name', identity.name);
    git('config', 'user.email', identity.email);
    writeFileSync('base', 'base');
    git('add', 'base');
    git('commit', '-q', '-s', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'unsigned');
    writeFileSync('unsigned', 'unsigned');
    git('add', 'unsigned');
    git('commit', '-q', '-m', 'unsigned');
    const unsigned = git('rev-parse', 'HEAD');
    git('switch', '-q', '--detach', base);
    git('switch', '-q', '-c', 'signed');
    writeFileSync('signed', 'signed');
    git('add', 'signed');
    git('commit', '-q', '-s', '-m', 'signed');
    const signed = git('rev-parse', 'HEAD');
    const zero = '0'.repeat(base.length);
    const ref = (sha: string, old: string) => `refs/heads/test ${sha} refs/heads/test ${old}\n`;
    assert.deepEqual(checkPublicPush(ref(signed, zero), base, identity), []);
    assert.deepEqual(checkPublicPush(ref(signed, zero) + ref(unsigned, zero), base, identity), [
      `${unsigned.slice(0, 12)} Signed-off-by`,
    ]);
    git('merge', '-q', '--no-ff', '--signoff', 'unsigned', '-m', 'merge');
    const merge = git('rev-parse', 'HEAD');
    assert.deepEqual(checkPublicPush(ref(merge, signed), base, identity), [
      `${unsigned.slice(0, 12)} Signed-off-by`,
    ]);
    git('switch', '-q', '--detach', signed);
    git(
      'commit',
      '-q',
      '--allow-empty',
      '-s',
      '--author',
      'Wrong <wrong@example.test>',
      '-m',
      'author',
    );
    const wrongAuthor = git('rev-parse', 'HEAD');
    assert.deepEqual(checkPublicPush(ref(wrongAuthor, signed), base, identity), [
      `${wrongAuthor.slice(0, 12)} author`,
    ]);
    git('switch', '-q', '--detach', signed);
    git(
      '-c',
      'user.name=Wrong',
      '-c',
      'user.email=wrong@example.test',
      'commit',
      '-q',
      '--allow-empty',
      '-s',
      '--author',
      `${identity.name} <${identity.email}>`,
      '-m',
      'committer',
    );
    const wrongCommitter = git('rev-parse', 'HEAD');
    assert.deepEqual(checkPublicPush(ref(wrongCommitter, signed), base, identity), [
      `${wrongCommitter.slice(0, 12)} committer, Signed-off-by`,
    ]);
    git('replace', unsigned, signed);
    assert.deepEqual(checkPublicPush(ref(unsigned, zero), base, identity), [
      `${unsigned.slice(0, 12)} Signed-off-by`,
    ]);
    console.log(`Temporary push identity test repository: ${dir}`);
  } finally {
    process.chdir(original);
  }
});

test('a local remote receives no refs when a new, merged, or multi-ref push contains an unsigned commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-public-push-'));
  const remote = `${dir}-remote`;
  const original = process.cwd();
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const identity = { name: 'Test User', email: '123+test@users.noreply.github.com' };
  const checker = resolve(original, 'tools/check-public-push.mjs');
  try {
    process.chdir(dir);
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', remote);
    git('config', 'user.name', identity.name);
    git('config', 'user.email', identity.email);
    git('commit', '-q', '--allow-empty', '-s', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    git('push', '-q', remote, 'HEAD:refs/heads/integration');
    mkdirSync('.hooks');
    writeFileSync(
      'guard.mjs',
      `import { readFileSync } from 'node:fs';\nimport { checkPublicPush } from ${JSON.stringify(pathToFileURL(checker).href)};\nconst problems = checkPublicPush(readFileSync(0, 'utf8'), ${JSON.stringify(base)}, ${JSON.stringify(identity)});\nif (problems.length) { console.error(problems.join('\\n')); process.exit(1); }\n`,
    );
    writeFileSync(
      '.hooks/pre-push',
      '#!/bin/sh\nexec node "$(git rev-parse --show-toplevel)/guard.mjs"\n',
      { mode: 0o755 },
    );
    git('config', 'core.hooksPath', '.hooks');
    git('switch', '-q', '-c', 'unsigned');
    git('commit', '-q', '--allow-empty', '-m', 'unsigned');
    const unsigned = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'signed', base);
    git('commit', '-q', '--allow-empty', '-s', '-m', 'signed');
    const firstSigned = git('rev-parse', 'HEAD');
    git('push', '-q', remote, 'signed:refs/heads/signed');
    const newBranch = spawnSync('git', ['push', remote, 'unsigned:refs/heads/unsigned'], {
      encoding: 'utf8',
    });
    assert.notEqual(newBranch.status, 0);
    assert.match(newBranch.stderr, new RegExp(`${unsigned.slice(0, 12)} Signed-off-by`));
    git('commit', '-q', '--allow-empty', '-s', '-m', 'signed again');
    const rejected = spawnSync(
      'git',
      ['push', remote, 'signed:refs/heads/signed', 'unsigned:refs/heads/unsigned'],
      { encoding: 'utf8' },
    );
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, new RegExp(`${unsigned.slice(0, 12)} Signed-off-by`));
    assert.equal(git('--git-dir', remote, 'rev-parse', 'refs/heads/signed'), firstSigned);
    assert.notEqual(
      spawnSync('git', ['--git-dir', remote, 'rev-parse', '--verify', 'refs/heads/unsigned'])
        .status,
      0,
    );
    git('merge', '-q', '--no-ff', '--signoff', 'unsigned', '-m', 'merge');
    const merged = spawnSync('git', ['push', remote, 'signed:refs/heads/signed'], {
      encoding: 'utf8',
    });
    assert.notEqual(merged.status, 0);
    assert.match(merged.stderr, new RegExp(`${unsigned.slice(0, 12)} Signed-off-by`));
    assert.equal(git('--git-dir', remote, 'rev-parse', 'refs/heads/signed'), firstSigned);
    console.log(`Temporary public push repositories: ${dir} and ${remote}`);
  } finally {
    process.chdir(original);
  }
});
