const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const { createRootAccessRegistry } = require('./filesPathSecurity.cjs');
const {
  createLocalHtmlAccess,
  openLocalHtml,
  parseLocalHtmlTarget,
  registerLocalHtmlIpc,
} = require('./localHtml.cjs');

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const PROJECT_MISSING = '33333333-3333-4333-8333-333333333333';

function git(cwd, args) {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
}

function createGitFixture(root) {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'apps', 'web'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'apps', 'other'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'README.md'), 'root\n');
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'index.html'), '<h1>web</h1>\n');
  fs.writeFileSync(path.join(repo, 'apps', 'other', 'index.html'), '<h1>other</h1>\n');
  git(repo, ['init', '-q']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'init']);

  const projectACwd = path.join(repo, '.worktrees', 'integration-a', 'repo');
  const workerAWorktree = path.join(repo, '.worktrees', 'thread-project-a-t14-w33', 'repo');
  const projectBCwd = path.join(repo, '.worktrees', 'integration-b', 'repo');
  const workerBWorktree = path.join(repo, '.worktrees', 'thread-project-b-t1-w1', 'repo');
  const extraWorktree = path.join(repo, '.worktrees', 'unregistered-wt', 'repo');

  for (const [branch, dest] of [
    ['integration/a', projectACwd],
    ['thread/a-t14-w33', workerAWorktree],
    ['integration/b', projectBCwd],
    ['thread/b-t1-w1', workerBWorktree],
    ['feature/unregistered', extraWorktree],
  ]) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    git(repo, ['worktree', 'add', '-q', '-b', branch, dest]);
  }

  return { repo, projectACwd, workerAWorktree, projectBCwd, workerBWorktree, extraWorktree };
}

test('project mode scopes access to current project and own task worktrees', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-local-html-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { repo, projectACwd, workerAWorktree, projectBCwd, workerBWorktree, extraWorktree } =
    createGitFixture(root);
  const outsideDir = path.join(root, 'outside');
  const windowFilesDir = path.join(root, 'window-files');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(windowFilesDir, { recursive: true });

  const projectAHtml = path.join(projectACwd, 'preview', 'hello world.html');
  const workerAHtml = path.join(workerAWorktree, 'tide10', 'dist', '月蚀狂潮-逐潮领航.html');
  const mainRepoHtml = path.join(repo, 'main-checkout.html');
  const projectBHtml = path.join(projectBCwd, 'other-project.html');
  const workerBHtml = path.join(workerBWorktree, 'other-worker.html');
  const extraWorktreeHtml = path.join(extraWorktree, 'unregistered.html');
  const outsideHtml = path.join(outsideDir, 'secret.html');
  const windowFilesHtml = path.join(windowFilesDir, 'other-tab.html');

  for (const file of [
    projectAHtml,
    workerAHtml,
    mainRepoHtml,
    projectBHtml,
    workerBHtml,
    extraWorktreeHtml,
    outsideHtml,
    windowFilesHtml,
  ]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '<!doctype html><title>ok</title>\n');
  }

  const recordsPath = path.join(root, 'records.json');
  fs.writeFileSync(
    recordsPath,
    JSON.stringify([
      {
        id: PROJECT_A,
        cwd: projectACwd,
        tasks: [
          {
            id: 'T14',
            workers: [
              { id: 'W33', worktree: workerAWorktree },
              { id: 'W99', worktree: path.join(root, 'deleted-worktree') },
            ],
          },
        ],
      },
      {
        id: PROJECT_B,
        cwd: projectBCwd,
        tasks: [{ id: 'T1', workers: [{ id: 'W1', worktree: workerBWorktree }] }],
      },
    ]),
  );

  // Even when another folder is authorized in the same window's Files registry,
  // project mode must ignore filesRootAccess completely.
  const filesRootAccess = createRootAccessRegistry();
  await filesRootAccess.authorize(windowFilesDir);

  const opened = [];
  const baseOptions = {
    projectsRecordsPath: recordsPath,
    filesRootAccess,
    activeProjectId: PROJECT_A,
    openUrl: async (fileUrl) => {
      opened.push(fileUrl);
    },
  };

  // Current project directory (spaces + query + hash)
  await openLocalHtml(
    { url: `${projectAHtml}?mode=demo&lang=zh#stage-2`, projectId: PROJECT_A },
    baseOptions,
  );
  assert.equal(
    opened.at(-1),
    `${pathToFileURL(fs.realpathSync(projectAHtml)).href}?mode=demo&lang=zh#stage-2`,
  );

  // Own project's explicitly registered task worktree (Chinese filename + file:// + query + hash)
  const workerUrl = `${pathToFileURL(workerAHtml).href}?seed=42#harbor`;
  await openLocalHtml({ url: workerUrl, projectId: PROJECT_A }, baseOptions);
  assert.equal(
    opened.at(-1),
    `${pathToFileURL(fs.realpathSync(workerAHtml)).href}?seed=42#harbor`,
  );

  // Denied targets for Project A
  const deniedTargets = [
    ['main checkout (unregistered)', mainRepoHtml],
    ['other project cwd', projectBHtml],
    ['other project worker worktree', workerBHtml],
    ['unregistered sibling git worktree', extraWorktreeHtml],
    ['window-wide Files authorized folder', windowFilesHtml],
    ['out-of-tree path', outsideHtml],
    ['out-of-tree missing path', path.join(outsideDir, 'does-not-exist.html')],
  ];
  for (const [label, target] of deniedTargets) {
    await assert.rejects(
      () => openLocalHtml({ url: target, projectId: PROJECT_A }, baseOptions),
      { code: 'EACCES', message: /outside authorized project folders/ },
      label,
    );
  }
  assert.equal(opened.length, 2);
});

test('project mode rejects unverifiable active project and unreadable records', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-local-html-auth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projDir = path.join(root, 'proj-a');
  const otherDir = path.join(root, 'proj-b');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });
  const projHtml = path.join(projDir, 'index.html');
  const otherHtml = path.join(otherDir, 'index.html');
  fs.writeFileSync(projHtml, '<h1>a</h1>\n');
  fs.writeFileSync(otherHtml, '<h1>b</h1>\n');

  const recordsPath = path.join(root, 'records.json');
  fs.writeFileSync(
    recordsPath,
    JSON.stringify([
      { id: PROJECT_A, cwd: projDir, tasks: [] },
      { id: PROJECT_B, cwd: otherDir, tasks: [] },
    ]),
  );

  const filesRootAccess = createRootAccessRegistry();
  const token = await filesRootAccess.authorize(projDir);
  const openUrl = async () => {
    assert.fail('openUrl must not run when verification fails');
  };

  // No active project bound in main
  await assert.rejects(
    () =>
      openLocalHtml(
        { url: projHtml, projectId: PROJECT_A },
        { projectsRecordsPath: recordsPath, filesRootAccess, activeProjectId: null, openUrl },
      ),
    { code: 'EACCES', message: /Current project context could not be verified/ },
  );

  // Client claims Project B while main's active project is Project A
  await assert.rejects(
    () =>
      openLocalHtml(
        { url: otherHtml, projectId: PROJECT_B },
        { projectsRecordsPath: recordsPath, filesRootAccess, activeProjectId: PROJECT_A, openUrl },
      ),
    { code: 'EACCES', message: /Current project context could not be verified/ },
  );

  // Active project missing from records.json (must not fall back to filesRootAccess)
  await assert.rejects(
    () =>
      openLocalHtml(
        { url: projHtml, projectId: PROJECT_MISSING },
        {
          projectsRecordsPath: recordsPath,
          filesRootAccess,
          activeProjectId: PROJECT_MISSING,
          openUrl,
        },
      ),
    { code: 'EACCES', message: /Could not verify the current project record/ },
  );

  // Unreadable / missing records.json (must not fall back to filesRootAccess)
  await assert.rejects(
    () =>
      openLocalHtml(
        { url: projHtml, projectId: PROJECT_A },
        {
          projectsRecordsPath: path.join(root, 'missing-records.json'),
          filesRootAccess,
          activeProjectId: PROJECT_A,
          openUrl,
        },
      ),
    { code: 'EACCES', message: /Could not verify the current project record/ },
  );

  // Corrupt JSON records.json
  const corruptPath = path.join(root, 'corrupt.json');
  fs.writeFileSync(corruptPath, '{bad json');
  await assert.rejects(
    () =>
      openLocalHtml(
        { url: projHtml, projectId: PROJECT_A },
        { projectsRecordsPath: corruptPath, filesRootAccess, activeProjectId: PROJECT_A, openUrl },
      ),
    { code: 'EACCES', message: /Could not verify the current project record/ },
  );

  // Neither projectId nor accessToken, and both together
  await assert.rejects(
    () => openLocalHtml({ url: projHtml }, { projectsRecordsPath: recordsPath, filesRootAccess }),
    { code: 'EACCES', message: /requires an active project or an authorized workspace/ },
  );
  await assert.rejects(
    () =>
      openLocalHtml(
        { url: projHtml, projectId: PROJECT_A, accessToken: token },
        { projectsRecordsPath: recordsPath, filesRootAccess, activeProjectId: PROJECT_A, openUrl },
      ),
    /Invalid local HTML authorization context/,
  );
});

test('registered subdirectories stay in their real worktree without elevation', async (t) => {
  if (process.platform === 'win32') return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-local-html-symlink-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { repo, projectACwd, workerAWorktree } = createGitFixture(root);
  const outside = path.join(root, 'outside');
  const outsideNested = path.join(outside, 'nested');
  const outsideFakeRepo = path.join(outside, 'fake-repo');
  fs.mkdirSync(outsideNested, { recursive: true });
  fs.mkdirSync(path.join(outsideFakeRepo, '.git'), { recursive: true });
  const outsideHtml = path.join(outside, 'secret.html');
  const outsideNestedHtml = path.join(outsideNested, 'secret.html');
  const outsideFakeRepoHtml = path.join(outsideFakeRepo, 'secret.html');
  fs.writeFileSync(outsideHtml, '<h1>secret</h1>\n');
  fs.writeFileSync(outsideNestedHtml, '<h1>secret nested</h1>\n');
  fs.writeFileSync(outsideFakeRepoHtml, '<h1>secret fake repo</h1>\n');

  // Symlinked subdirectory directly at leaf and via intermediate directory inside worktree.
  const leafEscapeDir = path.join(workerAWorktree, 'apps', 'escaped-leaf');
  const midEscapeLink = path.join(workerAWorktree, 'apps', 'escaped-mid');
  fs.symlinkSync(outside, leafEscapeDir, 'dir');
  fs.symlinkSync(outside, midEscapeLink, 'dir');

  // Symlinked HTML inside real subdirectory pointing outside and to a non-HTML script inside.
  const realSubdir = path.join(projectACwd, 'apps', 'web');
  const siblingSubdir = path.join(projectACwd, 'apps', 'other');
  const escapedFileLink = path.join(realSubdir, 'escape.html');
  const scriptInside = path.join(realSubdir, 'run.sh');
  const scriptLink = path.join(realSubdir, 'tricky.html');
  fs.writeFileSync(scriptInside, '#!/bin/sh\n');
  fs.symlinkSync(outsideHtml, escapedFileLink, 'file');
  fs.symlinkSync(scriptInside, scriptLink, 'file');

  // Fake worktree via symlinked .worktrees-alt inside repo
  const escapedWorktreesParent = path.join(repo, '.worktrees', 'symlinked-slot');
  fs.symlinkSync(outside, escapedWorktreesParent, 'dir');

  const recordsPath = path.join(root, 'records.json');
  fs.writeFileSync(
    recordsPath,
    JSON.stringify([
      {
        id: PROJECT_A,
        cwd: realSubdir,
        tasks: [
          {
            id: 'T1',
            workers: [
              { id: 'W1', worktree: path.join(workerAWorktree, 'apps', 'web') },
              { id: 'W2', worktree: leafEscapeDir },
              { id: 'W3', worktree: path.join(midEscapeLink, 'nested') },
              { id: 'W4', worktree: path.join(midEscapeLink, 'fake-repo') },
              { id: 'W5', worktree: path.join(escapedWorktreesParent, 'fake-repo') },
            ],
          },
        ],
      },
    ]),
  );

  const opened = [];
  const options = {
    projectsRecordsPath: recordsPath,
    activeProjectId: PROJECT_A,
    openUrl: async (fileUrl) => {
      opened.push(fileUrl);
    },
  };

  // Legitimate files inside verified real subdirectories work
  await openLocalHtml({ url: path.join(realSubdir, 'index.html'), projectId: PROJECT_A }, options);
  await openLocalHtml(
    { url: path.join(workerAWorktree, 'apps', 'web', 'index.html'), projectId: PROJECT_A },
    options,
  );
  assert.equal(opened.length, 2);

  // Sibling outside the registered subdirectory is denied
  await assert.rejects(
    () =>
      openLocalHtml({ url: path.join(siblingSubdir, 'index.html'), projectId: PROJECT_A }, options),
    { code: 'EACCES' },
  );

  // Escaped registered subdirectories must NEVER be elevated to authorized roots
  for (const target of [
    path.join(leafEscapeDir, 'secret.html'),
    path.join(midEscapeLink, 'nested', 'secret.html'),
    path.join(midEscapeLink, 'fake-repo', 'secret.html'),
    path.join(escapedWorktreesParent, 'fake-repo', 'secret.html'),
    outsideHtml,
    outsideNestedHtml,
    outsideFakeRepoHtml,
  ]) {
    await assert.rejects(() => openLocalHtml({ url: target, projectId: PROJECT_A }, options), {
      code: 'EACCES',
    });
  }

  // Symlinked file escaping the real subdirectory and symlink to non-HTML file are denied
  await assert.rejects(
    () => openLocalHtml({ url: escapedFileLink, projectId: PROJECT_A }, options),
    /escapes root/,
  );
  await assert.rejects(
    () => openLocalHtml({ url: scriptLink, projectId: PROJECT_A }, options),
    /Refusing to open non-HTML local file/,
  );

  // If project cwd itself is a symlinked subdirectory escaping its worktree, fail explicitly
  const badCwdRecords = path.join(root, 'bad-cwd-records.json');
  fs.writeFileSync(
    badCwdRecords,
    JSON.stringify([{ id: PROJECT_A, cwd: path.join(midEscapeLink, 'nested'), tasks: [] }]),
  );
  await assert.rejects(
    () =>
      openLocalHtml(
        { url: path.join(midEscapeLink, 'nested', 'secret.html'), projectId: PROJECT_A },
        { ...options, projectsRecordsPath: badCwdRecords },
      ),
    { code: 'EACCES', message: /Could not verify the current project folder/ },
  );
});

test('ordinary workspace mode stays within its single accessToken root', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-local-html-workspace-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { repo, extraWorktree } = createGitFixture(root);
  const ws2 = path.join(root, 'workspace-2');
  fs.mkdirSync(ws2, { recursive: true });
  const ws1Html = path.join(repo, 'apps', 'web', 'index.html');
  const ws1WorktreeHtml = path.join(extraWorktree, 'apps', 'web', 'index.html');
  const ws2Html = path.join(ws2, 'index.html');
  fs.writeFileSync(ws2Html, '<h1>ws2</h1>\n');

  const filesRootAccess = createRootAccessRegistry();
  const token1 = await filesRootAccess.authorize(repo);
  // Authorizing a second workspace in the same window must not widen token1.
  await filesRootAccess.authorize(ws2);

  const opened = [];
  const options = {
    filesRootAccess,
    openUrl: async (fileUrl) => {
      opened.push(fileUrl);
    },
  };

  await openLocalHtml({ url: `${ws1Html}?tab=1#top`, accessToken: token1 }, options);
  assert.equal(opened.at(-1), `${pathToFileURL(fs.realpathSync(ws1Html)).href}?tab=1#top`);

  // Another workspace authorized in the same window is rejected under token1
  await assert.rejects(() => openLocalHtml({ url: ws2Html, accessToken: token1 }, options), {
    code: 'EACCES',
  });

  // A linked Git worktree outside token1's root is NOT expanded in ordinary mode
  const outsideWorktree = path.join(root, 'sibling-git-wt');
  git(repo, ['worktree', 'add', '-q', '-b', 'feature/outside-wt', outsideWorktree]);
  const outsideWtHtml = path.join(outsideWorktree, 'apps', 'web', 'index.html');
  await assert.rejects(() => openLocalHtml({ url: outsideWtHtml, accessToken: token1 }, options), {
    code: 'EACCES',
  });

  // Files inside repo/.worktrees/... are physically inside repo, so wait: verify
  // token scoped to extraWorktree cannot access repo or sibling worktree.
  const tokenWt = await filesRootAccess.authorize(extraWorktree);
  await openLocalHtml({ url: ws1WorktreeHtml, accessToken: tokenWt }, options);
  await assert.rejects(() => openLocalHtml({ url: ws1Html, accessToken: tokenWt }, options), {
    code: 'EACCES',
  });

  // Clearing registry revokes the token immediately
  filesRootAccess.clear();
  await assert.rejects(() => openLocalHtml({ url: ws1Html, accessToken: token1 }, options), {
    code: 'EACCES',
    message: /has not been authorized/,
  });
});

test('IPC registration enforces assertRenderer and active-project lifecycle binding', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-local-html-ipc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const handlers = new Map();
  const ipcMain = {
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  };
  const trustedEvent = { sender: 'main', senderFrame: 'top' };
  const assertRenderer = (event) => {
    if (event !== trustedEvent) throw new Error('Desktop request rejected for unknown renderer.');
  };
  const access = createLocalHtmlAccess();
  registerLocalHtmlIpc({
    ipcMain,
    assertRenderer,
    app: { getPath: () => root },
    filesRootAccess: createRootAccessRegistry(),
    localHtmlAccess: access,
  });

  const setActive = handlers.get('local-html-set-active-project');
  const openHtml = handlers.get('open-local-html');
  assert.ok(setActive && openHtml);

  assert.throws(
    () => setActive({ sender: 'other' }, { projectId: PROJECT_A }),
    /unknown renderer/,
  );
  assert.throws(() => openHtml({ sender: 'other' }, { url: 'file:///a.html' }), /unknown renderer/);

  setActive(trustedEvent, { projectId: PROJECT_A });
  assert.equal(access.getActiveProjectId(), PROJECT_A);
  assert.throws(() => setActive(trustedEvent, { projectId: 'not-a-uuid' }), /Invalid project/);
  assert.equal(access.getActiveProjectId(), null);

  setActive(trustedEvent, { projectId: PROJECT_A });
  access.clearActiveProject();
  assert.equal(access.getActiveProjectId(), null);
});

test('target validation rejects unsafe URLs, non-HTML, dirs, and file swaps', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-local-html-targets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(parseLocalHtmlTarget('https://example.com/a.html'), null);
  assert.equal(parseLocalHtmlTarget('//server/share/a.html'), null);
  assert.equal(parseLocalHtmlTarget('\\\\server\\share\\a.html'), null);
  assert.equal(parseLocalHtmlTarget('file://example.com/tmp/a.html'), null);
  assert.equal(parseLocalHtmlTarget('file:///tmp/a%2Fb.html'), null);
  assert.equal(parseLocalHtmlTarget('/tmp/a.js'), null);
  assert.equal(parseLocalHtmlTarget('/tmp/a\n.html'), null);
  assert.deepEqual(parseLocalHtmlTarget('~/game/晴岬港 试玩.html?a=1#b', { homeDir: '/home/u' }), {
    filePath: path.join('/home/u', 'game/晴岬港 试玩.html'),
    search: '?a=1',
    hash: '#b',
  });

  const dirNamedHtml = path.join(root, 'folder.html');
  const goodHtml = path.join(root, 'good.html');
  fs.mkdirSync(dirNamedHtml);
  fs.writeFileSync(goodHtml, '<h1>good</h1>\n');

  const filesRootAccess = createRootAccessRegistry();
  const token = await filesRootAccess.authorize(root);

  await assert.rejects(
    () =>
      openLocalHtml(
        { url: dirNamedHtml, accessToken: token },
        { filesRootAccess, openUrl: async () => {} },
      ),
    /non-file local HTML target/,
  );

  // Post-open dev/ino mismatch must abort before launching browser
  const originalLstat = fsp.lstat;
  const originalOpen = fsp.open;
  let openedDescriptor = false;
  fsp.open = async (...args) => {
    const handle = await originalOpen(...args);
    openedDescriptor = true;
    return handle;
  };
  fsp.lstat = async (...args) => {
    const stat = await originalLstat(...args);
    if (!openedDescriptor) return stat;
    return { ...stat, ino: Number(stat.ino) + 1 };
  };
  try {
    await assert.rejects(
      () =>
        openLocalHtml(
          { url: goodHtml, accessToken: token },
          {
            filesRootAccess,
            openUrl: async () => {
              assert.fail('openUrl must not run after dev/ino mismatch');
            },
          },
        ),
      /File changed before open/,
    );
  } finally {
    fsp.open = originalOpen;
    fsp.lstat = originalLstat;
  }
});
