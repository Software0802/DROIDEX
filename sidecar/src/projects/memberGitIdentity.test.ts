import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { git } from '../gitWorktrees.js';
import { configureMemberGit } from './memberGitIdentity.js';

test('member identity and signoff are isolated and preserve existing hooks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-member-identity-'));
  const member = `${root} member's`;
  const remote = `${root}-remote`;
  const source = resolve(process.cwd(), '../tools');
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.name', 'Original']);
  await git(root, ['config', 'user.email', 'original@example.test']);
  await git(root, ['config', 'extensions.worktreeConfig', 'true']);
  await git(root, ['remote', 'add', 'fork', 'https://github.com/Software0802/DROIDEX.git']);
  await mkdir(join(root, 'tools'));
  for (const name of ['public-push-policy.json', 'member-git-hook.mjs', 'check-public-push.mjs'])
    await copyFile(join(source, name), join(root, 'tools', name));
  await git(root, ['add', 'tools']);
  await git(root, ['commit', '-q', '-m', 'base']);
  await mkdir(remote);
  await git(remote, ['init', '-q', '--bare']);
  await git(root, ['push', '-q', remote, 'HEAD:refs/heads/integration/droiedx']);
  const marker = join(root, 'marker');
  await writeFile(join(root, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch '${marker}'\n`, {
    mode: 0o755,
  });
  const pushInput = join(root, 'push-input');
  await writeFile(join(root, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ncat > '${pushInput}'\n`, {
    mode: 0o755,
  });
  await git(root, ['worktree', 'add', '-q', '-b', 'member', member]);
  await configureMemberGit(
    member,
    () => true,
    () => undefined,
  );
  await writeFile(join(member, 'tools', 'public-push-policy.json'), '{}');
  await git(member, ['commit', '-q', '--allow-empty', '-m', 'member work']);
  const [name, email, committer, committerEmail, message] = (
    await git(member, ['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B'])
  ).split('\0');
  assert.equal(name, 'Software0802');
  assert.equal(committer, name);
  assert.equal(email, '211437964+Software0802@users.noreply.github.com');
  assert.equal(committerEmail, email);
  assert.match(
    message,
    /Signed-off-by: Software0802 <211437964\+Software0802@users\.noreply\.github\.com>/,
  );
  assert.equal(await readFile(marker, 'utf8'), '');
  assert.equal(await git(root, ['config', 'user.name']), 'Original');
  assert.equal(await git(root, ['config', 'user.email']), 'original@example.test');
  const hookDir = await git(member, ['config', '--worktree', 'core.hooksPath']);
  const runner = join(hookDir, 'member-git-hook.mjs');
  const policy = join(hookDir, 'public-push-policy.json');
  const githubUrl = 'https://github.com/Software0802/DROIDEX.git';
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  await writeFile(
    join(hookDir, 'pre-push'),
    `#!/bin/sh\nexec node ${quote(runner)} ${quote(join(root, '.git', 'hooks', 'pre-push'))} pre-push ${quote(policy)} fork ${quote(githubUrl)}\n`,
    { mode: 0o755 },
  );
  const push = () =>
    spawnSync(
      'git',
      ['-c', `url.${remote}.insteadOf=${githubUrl}`, 'push', 'fork', 'HEAD:refs/heads/member'],
      { cwd: member, encoding: 'utf8' },
    );
  assert.equal(push().status, 0);
  assert.match(await readFile(pushInput, 'utf8'), /refs\/heads\/member/);
  const pushed = await git(remote, ['rev-parse', 'refs/heads/member']);
  await git(member, [
    '-c',
    'user.name=Incorrect',
    '-c',
    'user.email=incorrect@example.test',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'incorrect identity',
  ]);
  const incorrect = await git(member, ['rev-parse', 'HEAD']);
  const blocked = push();
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, new RegExp(`${incorrect.slice(0, 12)} author, committer`));
  assert.doesNotMatch(blocked.stderr, /incorrect@example\.test/);
  assert.equal(await git(remote, ['rev-parse', 'refs/heads/member']), pushed);
  console.log(`Temporary member identity repositories: ${root}, ${member}, ${remote}`);
});

test('does not change shared Git configuration when worktree configuration is unavailable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-member-no-extension-'));
  const member = `${root}-member`;
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.name', 'Original']);
  await git(root, ['config', 'user.email', 'original@example.test']);
  await git(root, ['remote', 'add', 'fork', 'https://github.com/Software0802/DROIDEX.git']);
  await mkdir(join(root, 'tools'));
  await copyFile(
    resolve(process.cwd(), '../tools/public-push-policy.json'),
    join(root, 'tools', 'public-push-policy.json'),
  );
  await git(root, ['add', 'tools']);
  await git(root, ['commit', '-q', '-m', 'base']);
  await git(root, ['worktree', 'add', '-q', '-b', 'member', member]);
  const before = await readFile(join(root, '.git', 'config'), 'utf8');
  let checks = 0;
  await assert.rejects(
    configureMemberGit(
      member,
      () => ++checks < 2,
      () => undefined,
    ),
  );
  assert.equal(await readFile(join(root, '.git', 'config'), 'utf8'), before);
  await assert.rejects(
    configureMemberGit(
      member,
      () => true,
      () => undefined,
    ),
    /Unable to configure the member Git identity/,
  );
  assert.equal(await readFile(join(root, '.git', 'config'), 'utf8'), before);
  assert.equal(await git(root, ['config', 'user.email']), 'original@example.test');
  console.log(`Temporary member configuration repositories: ${root}, ${member}`);
});
