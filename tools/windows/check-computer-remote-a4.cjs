// Real Electron isolated check for A4 (Projects, Worktrees, Idempotent Sessions,
// Uploads, Path Security including real Windows Junctions/Drive/UNC, and Approval Security).
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { createComputerRemote } = require('../../electron/computerRemote.cjs');

const hostModule = path.resolve(__dirname, '../../sidecar/dist/remoteHost.mjs');
const useFakeSafeStorage = process.env.DROIDEX_TEST_FAKE_SAFE_STORAGE === '1';

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
);

function createTestSafeStorage() {
  if (!useFakeSafeStorage) return safeStorage;
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test_stub',
    encryptString: (text) => Buffer.from(Buffer.from(text, 'utf8').map((b) => b ^ 0x5a)),
    decryptString: (bytes) => Buffer.from(bytes.map((b) => b ^ 0x5a)).toString('utf8'),
  };
}

async function waitFor(predicate, timeoutMs = 8_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function initGitRepo(repoDir) {
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Test Dev',
    GIT_AUTHOR_EMAIL: 'test@users.noreply.github.com',
    GIT_COMMITTER_NAME: 'Test Dev',
    GIT_COMMITTER_EMAIL: 'test@users.noreply.github.com',
  };
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, env: gitEnv, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test Dev'], {
    cwd: repoDir,
    env: gitEnv,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.email', 'test@users.noreply.github.com'], {
    cwd: repoDir,
    env: gitEnv,
    stdio: 'ignore',
  });
  execFileSync('git', ['commit', '--allow-empty', '-m', 'Initial commit'], {
    cwd: repoDir,
    env: gitEnv,
    stdio: 'ignore',
  });
  execFileSync('git', ['branch', 'feature/a4-test'], {
    cwd: repoDir,
    env: gitEnv,
    stdio: 'ignore',
  });
}

function makeFakeBackend() {
  const sessions = new Map();
  const listeners = new Set();
  const createdCalls = [];
  const sentMessages = [];
  const approvalCalls = [];
  const questionCalls = [];
  const stoppedSessions = [];
  let seq = 0;

  return {
    createdCalls,
    sentMessages,
    approvalCalls,
    questionCalls,
    stoppedSessions,
    emit(appSessionId, event) {
      for (const listener of listeners) listener(appSessionId, event);
    },
    async listSessions() {
      return [...sessions.values()];
    },
    async hasKnownSession(id) {
      return sessions.has(id);
    },
    async loadHistory() {
      return { transcripts: [] };
    },
    async sendMessage(appSessionId, text, _signal, sendOptions) {
      sentMessages.push({ appSessionId, text, fileBlock: sendOptions?.fileBlock });
    },
    async createSession(input) {
      createdCalls.push(input);
      await new Promise((resolve) => setTimeout(resolve, 35));
      const id = `win-a4-${String(++seq)}`;
      const summary = {
        appSessionId: id,
        title: input.title,
        cwd: input.cwd,
        workspaceKind: 'folder',
        provider: input.provider ?? 'codex',
        phase: 'intake',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      sessions.set(id, summary);
      return summary;
    },
    async stopSession(appSessionId) {
      stoppedSessions.push(appSessionId);
    },
    async respondToApproval(appSessionId, requestId, outcome) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      approvalCalls.push({ appSessionId, requestId, outcome });
    },
    async respondToQuestion(appSessionId, requestId, cancelled, answers) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      questionCalls.push({ appSessionId, requestId, cancelled, answers });
    },
    subscribeEvents(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const isolatedElectronProfile = fsSync.mkdtempSync(
  path.join(os.tmpdir(), 'droidex-win-remote-a4-app-'),
);
app.setPath('userData', isolatedElectronProfile);

app.whenReady().then(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-win-remote-a4-'));
  const winDir = path.join(root, 'host-profile');
  const macDir = path.join(root, 'client-profile');
  const authRoot = path.join(root, 'authorized-dev');
  const repoDir = path.join(authRoot, 'demo-project');
  const outsideDir = path.join(root, 'outside-secret');
  const siblingEvil = path.join(root, 'authorized-dev-evil');
  await fs.mkdir(winDir, { recursive: true });
  await fs.mkdir(macDir, { recursive: true });
  await fs.mkdir(repoDir, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });
  await fs.mkdir(siblingEvil, { recursive: true });
  initGitRepo(repoDir);
  initGitRepo(outsideDir);

  // Real NTFS junction on Windows / real symlink on POSIX pointing outside the authorized root!
  const escapeLink = path.join(authRoot, 'junction-escape');
  await fs.symlink(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');

  const backend = makeFakeBackend();
  const activeSafeStorage = createTestSafeStorage();
  const build = (dir, listenPort) => {
    const handlers = new Map();
    const remote = createComputerRemote({
      app: { getPath: () => dir },
      safeStorage: activeSafeStorage,
      hostModule,
      createBackend: () => backend,
      ...(listenPort ? { defaultListenPort: listenPort } : {}),
    });
    remote.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
    return { remote, handlers };
  };

  const hostInst = build(winDir, 4225);
  const clientInst = build(macDir);
  let exitCode = 0;

  try {
    assert.equal(activeSafeStorage.isEncryptionAvailable(), true);

    // 1. Configure authorized directory locally on Windows host only.
    const addedDirs = await hostInst.handlers.get('computer-remote-authorized-dirs-add')({
      path: authRoot,
      label: 'Authorized Dev',
    });
    assert.equal(addedDirs.directories.length, 1);

    // Enable remote & pair Mac over real loopback encrypted WebSocket (port 4225 in A4 range 4220-4239).
    await hostInst.handlers.get('computer-remote-set-enabled')({ enabled: true });
    const { invite } = await hostInst.handlers.get('computer-remote-create-invite')();
    await clientInst.handlers.get('computer-remote-pair-invite')({
      invite,
      deviceName: 'Mac A4 Fixture',
    });
    await waitFor(
      async () => (await hostInst.handlers.get('computer-remote-state')()).pending.length === 1,
      6_000,
      'pending pairing',
    );
    const pendingId = (await hostInst.handlers.get('computer-remote-state')()).pending[0].id;
    await hostInst.handlers.get('computer-remote-decide')({ pendingId, approved: true });
    await waitFor(
      async () =>
        (await clientInst.handlers.get('computer-remote-state')()).pairedHosts[0]?.status ===
        'connected',
      6_000,
      'connected host',
    );
    const hostPin = (await clientInst.handlers.get('computer-remote-state')()).pairedHosts[0]
      .hostPin;

    // 2. Project listing omits external junction/symlink; valid repo is returned.
    const listed = await clientInst.handlers.get('computer-remote-projects-list')({ hostPin });
    assert.deepEqual(
      listed.projects.map((p) => p.name),
      ['demo-project'],
    );
    const projectPath = listed.projects[0].path;

    // 3. Path escape matrix: unauthorized, prefix-trap, other drive, drive-relative, UNC, device prefix, real junction/symlink!
    const otherDrive =
      process.platform === 'win32'
        ? `${projectPath[0].toUpperCase() === 'C' ? 'D' : 'C'}:\\dev\\demo-project`
        : 'D:\\dev\\demo-project';
    for (const badPath of [
      outsideDir,
      siblingEvil,
      escapeLink,
      otherDrive,
      'C:relative-path',
      '\\\\server\\share\\repo',
      '//server/share/repo',
      '\\\\?\\C:\\Windows',
      '\\\\.\\C:\\Windows',
    ]) {
      await assert.rejects(
        () =>
          clientInst.handlers.get('computer-remote-project-branches')({
            hostPin,
            projectPath: badPath,
          }),
        /authorized|UNC|drive|symlink|junction|prefix|not allowed/i,
        `Expected rejected path: ${badPath}`,
      );
    }

    // 4. Branch checkout & worktree creation inside authorized dir.
    const checkedOut = await clientInst.handlers.get('computer-remote-project-branch-checkout')({
      hostPin,
      projectPath,
      branch: 'feature/a4-test',
    });
    assert.equal(checkedOut.currentBranch, 'feature/a4-test');

    const wt = await clientInst.handlers.get('computer-remote-project-worktree-create')({
      hostPin,
      projectPath,
      branch: 'feat/win-wt',
      base: 'main',
      newBranch: true,
    });
    assert.equal(wt.branch, 'feat/win-wt');

    // 5. Idempotent session creation under concurrent requests & retry!
    const parallelCreates = await Promise.all(
      Array.from({ length: 4 }, () =>
        clientInst.handlers.get('computer-remote-session-create')({
          hostPin,
          clientRequestId: 'win-idempotent-1',
          cwd: wt.worktreePath,
          title: 'Remote Win Task',
        }),
      ),
    );
    assert.equal(backend.createdCalls.length, 1);
    const createdId = parallelCreates[0].session.appSessionId;
    for (const entry of parallelCreates) {
      assert.equal(entry.session.appSessionId, createdId);
    }

    // 6. Upload PNG + text -> verify integrity on disk + send with attachmentIds + reject malicious filename!
    const pngSha = crypto.createHash('sha256').update(SAMPLE_PNG).digest('hex');
    const uploadedPng = await clientInst.handlers.get('computer-remote-attachment-upload')({
      hostPin,
      appSessionId: createdId,
      kind: 'image',
      fileName: 'screen.png',
      mimeType: 'image/png',
      dataBase64: SAMPLE_PNG.toString('base64'),
      sha256: pngSha,
    });
    assert.equal(uploadedPng.sha256, pngSha);
    await clientInst.handlers.get('computer-remote-session-send')({
      hostPin,
      appSessionId: createdId,
      text: 'Inspect uploaded screenshot',
      attachmentIds: [uploadedPng.attachmentId],
    });
    assert.equal(backend.sentMessages.length, 1);
    assert.equal(backend.sentMessages[0].fileBlock.paths.length, 1);
    assert.deepEqual(await fs.readFile(backend.sentMessages[0].fileBlock.paths[0]), SAMPLE_PNG);

    await assert.rejects(
      () =>
        clientInst.handlers.get('computer-remote-attachment-upload')({
          hostPin,
          appSessionId: createdId,
          kind: 'file',
          fileName: '..\\..\\escape.txt',
          mimeType: 'text/plain',
          dataBase64: Buffer.from('bad').toString('base64'),
        }),
      /path separators|traversal/i,
    );

    // 7. Approval concurrency race + host-only blocks + high-risk gate + question + stop!
    const sub = await clientInst.handlers.get('computer-remote-session-subscribe')({
      hostPin,
      appSessionId: createdId,
    });
    const hostGeneration = sub.hostGeneration;
    assert.ok(hostGeneration);

    backend.emit(createdId, {
      type: 'approval.requested',
      request: {
        appSessionId: createdId,
        requestId: 'apr-win-race',
        kind: 'edit',
        title: 'Edit file',
        detail: 'src/index.ts',
        canAlwaysAllow: true,
        raw: { filePath: 'src/index.ts' },
      },
    });
    // Always-allow rejected remotely!
    await assert.rejects(
      () =>
        clientInst.handlers.get('computer-remote-approval-respond')({
          hostPin,
          appSessionId: createdId,
          interactionRequestId: 'apr-win-race',
          hostGeneration,
          decision: 'always_allow',
        }),
      /locally on the host/i,
    );

    // Concurrent race between Windows local IPC and Mac remote IPC -> strictly 1 winner!
    const [winWin, macWin] = await Promise.all([
      hostInst.handlers.get('computer-remote-host-approval-resolve')({
        appSessionId: createdId,
        interactionRequestId: 'apr-win-race',
        decision: 'allow_once',
      }),
      clientInst.handlers.get('computer-remote-approval-respond')({
        hostPin,
        appSessionId: createdId,
        interactionRequestId: 'apr-win-race',
        hostGeneration,
        decision: 'deny',
      }),
    ]);
    assert.equal(backend.approvalCalls.length, 1);
    assert.equal([winWin.applied, macWin.applied].filter(Boolean).length, 1);
    assert.deepEqual(winWin.settlement, macWin.settlement);

    // High-risk (merge to main) rejected remotely, allowed locally on Windows!
    backend.emit(createdId, {
      type: 'approval.requested',
      request: {
        appSessionId: createdId,
        requestId: 'apr-win-merge',
        kind: 'exec',
        title: 'Push main',
        detail: 'git push origin main',
        canAlwaysAllow: false,
        raw: { command: 'git push origin main' },
      },
    });
    await assert.rejects(
      () =>
        clientInst.handlers.get('computer-remote-approval-respond')({
          hostPin,
          appSessionId: createdId,
          interactionRequestId: 'apr-win-merge',
          hostGeneration,
          decision: 'allow_once',
        }),
      (err) => err instanceof Error && err.code === 'host_only_action',
    );
    const localMerge = await hostInst.handlers.get('computer-remote-host-approval-resolve')({
      appSessionId: createdId,
      interactionRequestId: 'apr-win-merge',
      decision: 'allow_once',
    });
    assert.equal(localMerge.applied, true);

    // Ordinary question + remote stop!
    backend.emit(createdId, {
      type: 'question.requested',
      question: {
        appSessionId: createdId,
        requestId: 'q-win-1',
        questions: [
          {
            index: 0,
            question: 'Continue with unit tests?',
            options: [{ label: 'Yes' }, { label: 'No' }],
          },
        ],
      },
    });
    const qRes = await clientInst.handlers.get('computer-remote-question-respond')({
      hostPin,
      appSessionId: createdId,
      interactionRequestId: 'q-win-1',
      hostGeneration,
      cancelled: false,
      answers: [{ index: 0, selected: ['Yes'] }],
    });
    assert.equal(qRes.applied, true);
    assert.equal(backend.questionCalls.length, 1);

    await clientInst.handlers.get('computer-remote-session-stop')({
      hostPin,
      appSessionId: createdId,
    });
    assert.deepEqual(backend.stoppedSessions, [createdId]);

    console.log(
      `Computer Remote A4 Electron (${process.platform}) check passed: authorized dirs, junction/UNC/drive blocks, branches/worktrees, idempotent sessions, uploads, approvals & stop verified.`,
    );
  } catch (error) {
    exitCode = 1;
    console.error(error);
  } finally {
    await clientInst.remote.close().catch(() => {});
    await hostInst.remote.close().catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    await fs.rm(isolatedElectronProfile, { recursive: true, force: true }).catch(() => {});
    app.exit(exitCode);
  }
});
