const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { fs, hashFile, inventory, path, sha } = require('./files.cjs');
const { fixture, leadId, otherId, put, repo, worktree, workerId } = require('./fixture.cjs');

const cli = path.join(__dirname, 'migrate.cjs');
const nodeFlags = ['--experimental-transform-types'];

function isolate(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'project-migration-test-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMP: root, TEMP: root,
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_TERMINAL_PROMPT: '0',
  };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function run(args, extra = []) {
    return spawnSync(process.execPath, [...nodeFlags, ...extra, cli, ...args], { env, encoding: 'utf8' });
  }
  function ok(...args) {
    const result = run(args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  return { root, env, run, ok };
}

function snapshotProof(source, spec, directory) {
  const files = Object.keys(spec.files).map((name) => 'profile/' + name);
  return [
    ...files, 'profile/' + directory + '/record.json', 'profile/projects/' + otherId + '/record.json',
    'profile/agent-secrets.bin', 'profile/remote-access.bin', 'profile/Cookies',
    'history/session-index.sqlite', 'history/session-search.sqlite', 'profile/library/library.db',
    'profile/automations.json', 'history/bot/bot.json', 'profile/pr-watches.sqlite',
  ].map((name) => hashFile(path.join(source, name)));
}

test('moves the selected Project and preserves read-only history and newly added rollback data', (t) => {
  const { root, ok, run } = isolate(t);
  const { source, specPath, output, targetProfile, directory, attachment, spec } = fixture(root);
  const original = snapshotProof(source, spec, directory);
  const { seal } = ok('pack', source, specPath, output);
  const report = ok('verify', output, seal);
  assert.deepEqual([report.tasks, report.chats, report.attachments], [1, 2, 1]);
  assert.equal(ok('enable', output, seal).paused, true);
  const installed = (name) => path.join(targetProfile, name);
  const { record } = JSON.parse(fs.readFileSync(installed(directory + '/record.json')));
  assert.equal(record.cwd, path.join(root, 'repo'));
  assert.equal(record.tasks[0].workers[0].worktree, path.join(root, 'worker'));
  assert.equal(record.tasks[0].workers[0].state, 'paused');
  assert.ok(record.archivedAt);
  assert.equal(record.lead.appSessionId, undefined);
  assert.deepEqual(record.wakes, []);
  const drafts = JSON.parse(fs.readFileSync(installed('migration-history/drafts.json')));
  assert.deepEqual(drafts.entries[0], {
    appSessionId: workerId, text: 'Draft retained', cwd: path.join(root, 'worker'), attachments: [attachment],
  });
  const parkedQueue = JSON.parse(fs.readFileSync(installed('migration-history/project-state.json')));
  assert.equal(parkedQueue.wakes.length, 2);
  assert.match(fs.readFileSync(installed(directory + '/TEAM.md'), 'utf8'), /notes\.md>\)/);
  assert.equal(fs.readFileSync(installed('chat-attachments/objects/' + attachment), 'utf8'), 'approved attachment');
  assert.equal(JSON.parse(fs.readFileSync(installed('window-appearance-preferences.json'))).backgroundColor, '#142536');
  assert.equal(ok('search', targetProfile, '春天')[0].id, leadId);
  assert.match(ok('chat', targetProfile, leadId).messages[0].text, /\/frozen\/repo/);
  assert.equal(ok('search', targetProfile, 'summary ONLY')[0].id, workerId);
  assert.equal(ok('chat', targetProfile, workerId).segments[0].cwd, path.join(root, 'worker'));
  assert.equal(ok('search', targetProfile, 'discarded tool payload').length, 0);
  assert.equal(ok('search', targetProfile, 'OTHER-PRIVATE').length, 0);
  const library = new DatabaseSync(installed('library/library.db'), { readOnly: true });
  try {
    assert.equal(library.prepare('SELECT count(*) AS n FROM artifacts').get().n, 1);
    assert.equal(library.prepare('SELECT count(*) AS n FROM artifact_versions').get().n, 1);
    assert.equal(library.prepare('SELECT source_path FROM artifacts').get().source_path, path.join(root, 'repo/Library.txt'));
    assert.equal(library.prepare('SELECT count(*) AS n FROM memories').get().n, 2);
    assert.equal(library.prepare("SELECT workspace_key FROM memories WHERE id='workspace-memory'").get().workspace_key,
      path.join(root, 'repo'));
  } finally {
    library.close();
  }
  assert.ok(fs.existsSync(installed('canvases/board/revisions/r1/files/index.html')));
  for (const name of ['history/bot', 'automations.json', 'pr-watches.sqlite', 'agent-secrets.bin', 'remote-access.bin', 'Cookies']) {
    assert.equal(fs.existsSync(installed(name)), false);
  }
  assert.equal(run(['enable', output, seal]).status, 1);
  put(targetProfile, 'new-work/chat.txt', 'after activation');
  const parked = path.join(root, 'parked');
  assert.equal(ok('rollback', targetProfile, parked, seal).parked, parked);
  assert.equal(fs.existsSync(targetProfile), false);
  assert.equal(fs.readFileSync(path.join(parked, 'new-work/chat.txt'), 'utf8'), 'after activation');
  assert.equal(ok('enable', output, seal).paused, true);
  assert.equal(fs.existsSync(installed('new-work/chat.txt')), false);
  for (const db of ['profile/library/library.db', 'history/session-index.sqlite', 'history/session-search.sqlite']) {
    for (const suffix of ['-wal', '-shm']) assert.equal(fs.existsSync(path.join(source, db + suffix)), false);
  }
  assert.deepEqual(snapshotProof(source, spec, directory), original);
});

test('refuses omissions, cross-Project content, bad Windows names and damaged or interrupted bundles', (t) => {
  const { root, ok, run } = isolate(t);
  const { source, output, specPath, spec, targetProfile, directory } = fixture(root);
  const original = snapshotProof(source, spec, directory);
  const pack = () => run(['pack', source, specPath, output]);
  function rejects(change, message) {
    const bad = structuredClone(spec);
    change(bad);
    put(root, 'inventory.json', bad);
    const result = pack();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, message);
    assert.equal(fs.existsSync(output), false);
  }
  rejects((bad) => delete bad.files[directory + '/PLAN.md'], /PLAN\.md/);
  rejects((bad) => delete bad.files['canvases/board/revisions/r1/files/index.html'], /SHA-256/);
  rejects((bad) => { bad.library.artifacts = []; }, /reviewed inventory/);
  rejects((bad) => { bad.files['profile/Cookies'] = sha('injected'); }, /Credential store/);
  rejects((bad) => { bad.files['sidecar/regression/refused'] = sha('injected'); }, /Protected directory/);
  rejects((bad) => { bad.targetProfile = 'C:\\Window\\CON.txt'; }, /non-portable/);
  rejects((bad) => { bad.files[directory + '/Plan.md'] = sha('injected'); }, /Case-colliding/);

  put(root, 'inventory.json', spec);
  const hook = path.join(root, 'interrupt.cjs');
  put(root, 'interrupt.cjs', `
    const fs = require('node:fs');
    const real = fs.writeFileSync;
    fs.writeFileSync = (file, bytes, options) => {
      if (String(file).includes('.project-migration-') && String(file).endsWith('PLAN.md')) {
        real(file, bytes.slice(0, 10), options);
        process.kill(process.pid, 'SIGKILL');
      }
      return real(file, bytes, options);
    };
  `);
  assert.notEqual(run(['pack', source, specPath, output], ['--require', hook]).status, 0);
  assert.equal(fs.existsSync(output), false);
  const { seal } = ok('pack', source, specPath, output);
  assert.equal(pack().status, 1);
  const damaged = path.join(output, 'profile', directory, 'PLAN.md');
  fs.truncateSync(damaged, 7);
  assert.match(run(['enable', output, seal]).stderr, /missing, damaged or unexpected/);
  assert.equal(fs.existsSync(targetProfile), false);
  assert.deepEqual(snapshotProof(source, spec, directory), original);
});

test('rebinds Windows drive paths, spaces, Unicode and exact Mac workspace roots', (t) => {
  const { root, ok } = isolate(t);
  const { source, output, specPath, spec, directory } = fixture(root, 'C:\\dev\\新 Project\\Profile');
  spec.workspaces = { [repo]: 'D:\\代码\\Repo', [worktree]: 'D:\\任务 Windows\\worker' };
  put(root, 'inventory.json', spec);
  const { seal } = ok('pack', source, specPath, output);
  assert.equal(ok('verify', output, seal).targetProfile, spec.targetProfile);
  const { record } = JSON.parse(fs.readFileSync(path.join(output, 'profile', directory, 'record.json')));
  assert.equal(record.cwd, 'D:\\代码\\Repo');
  assert.equal(record.tasks[0].workers[0].worktree, 'D:\\任务 Windows\\worker');
  assert.equal(ok('chat', path.join(output, 'profile'), leadId).cwd, 'D:\\代码\\Repo');
});

test('applies only the reviewed Git delta and preserves commits, stash, index and linked worktree', (t) => {
  const { root, env, ok, run } = isolate(t);
  const { source, output, specPath, spec } = fixture(root);
  const mac = path.join(root, 'mac');
  const win = path.join(root, 'seed');
  const local = path.join(mac, 'repo');
  const linked = path.join(mac, 'worker');
  fs.mkdirSync(local, { recursive: true });
  const git = (dir, ...args) => {
    const result = spawnSync('git', ['-C', dir, '-c', 'user.name=Synthetic Migration',
      '-c', 'user.email=synthetic@users.noreply.github.com', '-c', 'core.autocrlf=false', ...args],
    { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trimEnd();
  };
  git(local, 'init', '-b', 'main');
  put(local, 'file.txt', 'baseline\n');
  git(local, 'add', 'file.txt');
  git(local, 'commit', '-m', 'baseline');
  git(local, 'worktree', 'add', '-b', 'worker', linked);
  fs.cpSync(mac, win, { recursive: true });
  const mainOnTarget = path.join(win, 'repo');
  const workerOnTarget = path.join(win, 'worker');
  const metadata = 'repo/.git/worktrees/worker';

  // The earlier Windows rehearsal has already recovered the Git objects
  // and indexes. Its worktree moved and needs the final reciprocal pointers.
  put(win, 'worker/.git', 'gitdir: old-recovery-path\n');
  put(win, metadata + '/gitdir', 'old-recovery-path/.git\n');
  put(local, 'file.txt', 'unpublished commit\n');
  git(local, 'commit', '-am', 'unpushed');
  const head = git(local, 'rev-parse', 'HEAD');
  put(local, 'file.txt', 'stash text\n');
  git(local, 'stash', 'push', '-m', 'kept stash');
  const stash = git(local, 'rev-parse', 'refs/stash');
  put(linked, 'file.txt', 'staged text\n');
  git(linked, 'add', 'file.txt');
  put(linked, 'file.txt', 'unstaged text\n');
  put(linked, 'untracked.txt', 'untracked text\n');

  const names = [
    'repo/file.txt', 'repo/.git/index', 'repo/.git/refs/heads/main', 'repo/.git/refs/stash',
    'repo/.git/logs/HEAD', 'repo/.git/logs/refs/heads/main', 'repo/.git/logs/refs/stash',
    'worker/file.txt', 'worker/untracked.txt', metadata + '/index', metadata + '/gitdir', 'worker/.git',
    ...inventory(path.join(local, '.git/objects')).map((row) => 'repo/.git/objects/' + row.path),
  ];
  const objectsBefore = inventory(path.join(mainOnTarget, '.git/objects')).length;
  const entries = names.map((name) => {
    const previous = path.join(win, name);
    const before = fs.existsSync(previous) ? hashFile(previous) : null;
    const sourceFile = path.join(source, 'git', name);
    let bytes = fs.readFileSync(path.join(mac, name));
    if (name === 'worker/.git') bytes = Buffer.from('gitdir: ' + repo + '/.git/worktrees/worker\n');
    if (name === metadata + '/gitdir') bytes = Buffer.from(worktree + '/.git\n');
    fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
    fs.writeFileSync(sourceFile, bytes);
    return { path: name, before, source: sha(bytes) };
  });
  spec.workspaces = { [repo]: mainOnTarget, [worktree]: workerOnTarget };
  spec.git = { target: win, entries, reviewedObjects: true, worktrees: [{ checkout: 'worker', metadata }] };
  put(root, 'inventory.json', spec);
  const { seal } = ok('pack', source, specPath, output);
  assert.match(run(['enable', output, seal]).stderr, /Apply the verified Git delta first/);
  assert.equal(ok('verify', output, seal).gitFiles, entries.filter((row) => row.before !== row.source).length);
  put(win, 'worker/untracked.txt', 'a conflicting local addition');
  assert.match(run(['apply-git', output, seal]).stderr, /differs from/);
  assert.equal(inventory(path.join(mainOnTarget, '.git/objects')).length, objectsBefore);
  fs.unlinkSync(path.join(win, 'worker/untracked.txt'));

  const hook = path.join(root, 'git-interrupt.cjs');
  put(root, 'git-interrupt.cjs', `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (to.replaceAll(require('node:path').sep, '/').endsWith('/baseline/worker/file.txt')) {
        process.kill(process.pid, 'SIGKILL');
      }
    };
  `);
  const interrupted = run(['apply-git', output, seal], ['--require', hook]);
  assert.notEqual(interrupted.status, 0, interrupted.stderr);
  assert.equal(fs.existsSync(path.join(win, 'worker/file.txt')), false);
  // The test owns this dead process and its isolated claim directory.
  fs.rmdirSync(win + '.git-migration-claim');
  ok('apply-git', output, seal);
  ok('apply-git', output, seal);
  assert.equal(ok('enable', output, seal).paused, true);
  assert.equal(git(mainOnTarget, 'rev-parse', 'HEAD'), head);
  assert.equal(git(mainOnTarget, 'rev-parse', 'refs/stash'), stash);
  assert.equal(git(mainOnTarget, 'show', 'refs/stash:file.txt'), 'stash text');
  assert.equal(git(workerOnTarget, 'branch', '--show-current'), 'worker');
  assert.equal(git(workerOnTarget, 'status', '--porcelain'), 'MM file.txt\n?? untracked.txt');
  assert.equal(git(workerOnTarget, 'show', ':file.txt'), 'staged text');
  assert.equal(fs.readFileSync(path.join(workerOnTarget, 'file.txt'), 'utf8'), 'unstaged text\n');
  assert.equal(fs.readFileSync(path.join(workerOnTarget, 'untracked.txt'), 'utf8'), 'untracked text\n');
  git(mainOnTarget, 'fsck', '--full');

  put(mainOnTarget, 'new-windows.txt', 'Windows-only work\n');
  git(mainOnTarget, 'add', 'new-windows.txt');
  git(mainOnTarget, 'commit', '-m', 'new Windows work');
  const windowsHead = git(mainOnTarget, 'rev-parse', 'HEAD');
  ok('rollback', spec.targetProfile, path.join(root, 'parked-with-git'), seal);
  assert.equal(git(mainOnTarget, 'rev-parse', 'HEAD'), windowsHead);
  assert.equal(fs.readFileSync(path.join(local, 'file.txt'), 'utf8'), 'unpublished commit\n');
  assert.equal(git(local, 'rev-parse', 'HEAD'), head);
});
