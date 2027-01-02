import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { SharedSessionSummary } from '../../../packages/remote/src/index.js';
import {
  assertPathWithinAuthorizedRootsLexical,
  createComputerAuthorizedDirs,
  validateRemotePathSyntax,
} from './computerAuthorizedDirs.js';
import { createComputerRemoteClient } from './computerClient.js';
import { createComputerRemoteHost, type ComputerSessionBackend } from './computerHost.js';
import { createComputerSessionPolicy } from './computerSessionPolicy.js';
import { createComputerUploadsHost } from './computerUploadsHost.js';

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
);
const SAMPLE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9,
]);

function createMemoryVault() {
  let stored: string | null = null;
  return {
    load: async () => stored,
    save: async (value: string) => {
      stored = value;
    },
  };
}

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createSignal() {
  const listeners = new Set<() => void>();
  return {
    notify() {
      for (const listener of [...listeners]) listener();
    },
    wait(check: () => boolean, timeoutMs = 5_000): Promise<void> {
      if (check()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(onChange);
          reject(new Error('Timed out waiting for condition.'));
        }, timeoutMs);
        timer.unref();
        const onChange = () => {
          if (!check()) return;
          clearTimeout(timer);
          listeners.delete(onChange);
          resolve();
        };
        listeners.add(onChange);
      });
    },
  };
}

function initGitRepo(repoDir: string): void {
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
  execFileSync('git', ['branch', 'feature/existing'], {
    cwd: repoDir,
    env: gitEnv,
    stdio: 'ignore',
  });
}

function createProjectsFakeBackend(initial: SharedSessionSummary[] = []) {
  const sessions = new Map<string, SharedSessionSummary>(
    initial.map((item) => [item.appSessionId, item]),
  );
  const createdCalls: unknown[] = [];
  const sentMessages: {
    appSessionId: string;
    text: string;
    fileBlock?: { paths: string[]; after: number };
  }[] = [];
  let seq = 0;
  let nextCreateGate: {
    started: ReturnType<typeof createDeferred>;
    release: ReturnType<typeof createDeferred>;
  } | null = null;

  const backend: ComputerSessionBackend = {
    async listSessions() {
      return [...sessions.values()];
    },
    async hasKnownSession(appSessionId: string) {
      return sessions.has(appSessionId);
    },
    async loadHistory() {
      return { transcripts: [] };
    },
    async sendMessage(appSessionId, text, _signal, sendOptions) {
      sentMessages.push({
        appSessionId,
        text,
        ...(sendOptions?.fileBlock ? { fileBlock: sendOptions.fileBlock } : {}),
      });
    },
    async createSession(input) {
      createdCalls.push(input);
      const gate = nextCreateGate;
      if (gate) {
        nextCreateGate = null;
        gate.started.resolve();
        await gate.release.promise;
      }
      const id = `sess-created-${String(++seq)}`;
      const now = Date.now();
      const summary: SharedSessionSummary = {
        appSessionId: id,
        title: input.title,
        cwd: input.cwd,
        workspaceKind: 'folder',
        provider: input.provider ?? 'codex',
        ...(input.modelId ? { modelId: input.modelId } : {}),
        phase: 'intake',
        createdAt: now,
        updatedAt: now,
      };
      sessions.set(id, summary);
      return summary;
    },
  };

  return {
    backend,
    createdCalls,
    sentMessages,
    holdNextCreate() {
      const gate = { started: createDeferred(), release: createDeferred() };
      nextCreateGate = gate;
      return gate;
    },
  };
}

async function pairHostAndClient(
  host: Awaited<ReturnType<typeof createComputerRemoteHost>>,
  client: Awaited<ReturnType<typeof createComputerRemoteClient>>,
  signal: ReturnType<typeof createSignal>,
  deviceName = 'Mac Client',
): Promise<{ hostPin: string; deviceId: string }> {
  const created = await host.createInvite();
  const pairing = await client.pairWithInvite(created.invite, deviceName);
  await signal.wait(() => host.snapshot().pending.length > 0);
  const pendingItem = host.snapshot().pending.find((item) => item.deviceName === deviceName);
  assert.ok(pendingItem);
  await host.decidePairing(pendingItem.id, true);
  await pairing.approved;
  return { hostPin: pairing.hostPin, deviceId: pendingItem.deviceId };
}

test('continuing chat sends a synthetic attachment once through the durable ledger', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-attachment-ledger-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const signal = createSignal();
  const gate = createDeferred();
  const started = createDeferred();
  const delivered: string[] = [];
  const backend: ComputerSessionBackend = {
    async listSessions() { return [{ appSessionId: 'chat', title: 'Synthetic', cwd: root, provider: 'codex', phase: 'running', createdAt: 1, updatedAt: 1 }]; },
    async hasKnownSession(id) { return id === 'chat'; },
    async loadHistory() { return { transcripts: [] }; },
    async sendMessage(_id, text, _signal, options) {
      assert.equal(options?.fileBlock?.paths.length, 1);
      if (text.includes('late rejection')) throw new Error('Synthetic backend refusal');
      delivered.push(await fs.readFile(options!.fileBlock!.paths[0]!, 'utf8'));
      started.resolve();
      await gate.promise;
    },
  };
  const policy = createComputerSessionPolicy({ filePath: path.join(root, 'policy.json') });
  const vault = createMemoryVault();
  const host = await createComputerRemoteHost({
    load: vault.load, save: vault.save, policy, backend,
    uploadsHost: createComputerUploadsHost({ storeDir: path.join(root, 'uploads') }),
    ledgerPath: path.join(root, 'ledger.sqlite'), defaultListenPort: 4166,
    promptStorage: { seal: (text) => Buffer.from(text).toString('base64'), open: (text) => Buffer.from(text, 'base64').toString() },
    changed: () => signal.notify(),
  });
  t.after(() => host.close());
  await host.setEnabled(true);
  await policy.setSessionShared('chat', true);
  const clientVault = createMemoryVault();
  const client = await createComputerRemoteClient({ load: clientVault.load, save: clientVault.save });
  t.after(() => client.close());
  const { hostPin } = await pairHostAndClient(host, client, signal);
  const upload = await client.uploadAttachment(hostPin, { appSessionId: 'chat', kind: 'file', fileName: 'synthetic.txt', mimeType: 'text/plain', dataBase64: Buffer.from('synthetic content').toString('base64') });
  const first = client.sendMessage(hostPin, 'chat', 'inspect', 'stable-id', undefined, [upload.attachmentId]);
  await started.promise;
  const retry = client.sendMessage(hostPin, 'chat', 'inspect', 'stable-id', undefined, [upload.attachmentId]);
  const pending = await client.sendMessageSafe(hostPin, 'chat', 'late rejection', 'rejected-id', undefined, [upload.attachmentId]);
  assert.equal(pending.outcome, 'unconfirmed');
  gate.resolve();
  await Promise.all([first, retry]);
  assert.deepEqual(delivered, ['synthetic content']);
  let status = await client.queryMessageStatus(hostPin, 'chat', 'rejected-id');
  for (let attempt = 0; status.status !== 'failed' && attempt < 100; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    status = await client.queryMessageStatus(hostPin, 'chat', 'rejected-id');
  }
  assert.equal(status.status, 'failed');
  const rejectedAgain = await client.sendMessageSafe(hostPin, 'chat', 'late rejection', 'rejected-id', undefined, [upload.attachmentId]);
  assert.equal(rejectedAgain.outcome, 'rejected');
  assert.deepEqual(delivered, ['synthetic content']);
});

test('queued attachment survives host restart without the volatile upload registry', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-attachment-restart-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const signal = createSignal();
  const waiting = createDeferred();
  const delivered = createDeferred();
  const hostVault = createMemoryVault();
  const clientVault = createMemoryVault();
  const policy = createComputerSessionPolicy({ filePath: path.join(root, 'policy.json') });
  let calls = 0;
  const backend: ComputerSessionBackend = {
    async listSessions() { return [{ appSessionId: 'chat', title: 'Synthetic', cwd: root, provider: 'codex', phase: 'running', createdAt: 1, updatedAt: 1 }]; },
    async hasKnownSession(id) { return id === 'chat'; },
    async loadHistory() { return { transcripts: [] }; },
    async sendMessage(_id, _text, _signal, options) {
      calls++;
      assert.equal(await fs.readFile(options!.fileBlock!.paths[0]!, 'utf8'), 'restart content');
      delivered.resolve();
    },
  };
  const makeHost = (currentBackend: ComputerSessionBackend) => createComputerRemoteHost({
    load: hostVault.load, save: hostVault.save, policy, backend: currentBackend,
    uploadsHost: createComputerUploadsHost({ storeDir: path.join(root, 'uploads') }),
    ledgerPath: path.join(root, 'ledger.sqlite'), defaultListenPort: 4166,
    promptStorage: { seal: (text) => Buffer.from(text).toString('base64'), open: (text) => Buffer.from(text, 'base64').toString() },
    changed: () => signal.notify(),
  });
  const firstHost = await makeHost({ ...backend, async waitForIdle(_id, abort) { waiting.resolve(); await new Promise<void>((resolve) => abort.addEventListener('abort', () => resolve(), { once: true })); } });
  t.after(() => firstHost.close());
  await firstHost.setEnabled(true);
  await policy.setSessionShared('chat', true);
  const client = await createComputerRemoteClient({ load: clientVault.load, save: clientVault.save });
  t.after(() => client.close());
  const { hostPin } = await pairHostAndClient(firstHost, client, signal);
  const upload = await client.uploadAttachment(hostPin, { appSessionId: 'chat', kind: 'file', fileName: 'restart.txt', mimeType: 'text/plain', dataBase64: Buffer.from('restart content').toString('base64') });
  const pending = client.sendMessageSafe(hostPin, 'chat', 'inspect', 'restart-id', undefined, [upload.attachmentId]);
  await waiting.promise;
  assert.equal((await client.sendMessage(hostPin, 'chat', 'inspect', 'restart-id', undefined, [upload.attachmentId])).status, 'queued');
  await firstHost.close();
  await pending;
  const secondHost = await makeHost(backend);
  t.after(() => secondHost.close());
  await secondHost.setEnabled(true);
  await delivered.promise;
  await client.connectHost(hostPin);
  const retry = await client.sendMessage(hostPin, 'chat', 'inspect', 'restart-id', undefined, [upload.attachmentId]);
  assert.equal(retry.status, 'completed');
  assert.equal(retry.duplicate, true);
  assert.equal(calls, 1);
});

test('Windows and POSIX path security rejects unauthorized dirs, cross-drive, drive-relative, UNC, device prefixes, ADS, traversal, and external symlinks', async (t) => {
  const winRoots = ['C:\\dev\\work'];
  assert.equal(
    assertPathWithinAuthorizedRootsLexical('C:\\dev\\work\\repo-a', winRoots, 'win32')
      .normalizedPath,
    'C:\\dev\\work\\repo-a',
  );
  assert.equal(
    assertPathWithinAuthorizedRootsLexical('c:/dev/work/repo-a', winRoots, 'win32').normalizedPath,
    'c:\\dev\\work\\repo-a',
  );

  const forbiddenWinPaths = [
    'C:\\other\\repo',
    'C:\\dev\\work-evil\\repo',
    'D:\\dev\\work\\repo-a',
    'E:\\repo',
    'C:work\\repo-a',
    'c:foo',
    '\\dev\\work\\repo-a',
    '\\\\server\\share\\repo',
    '//server/share/repo',
    '\\\\127.0.0.1\\c$\\dev\\work',
    '\\\\?\\C:\\dev\\work\\repo-a',
    '\\\\.\\C:\\dev\\work\\repo-a',
    '\\??\\C:\\dev\\work\\repo-a',
    'C:\\dev\\work\\repo-a:secret',
    'C:\\dev\\work\\..\\secret',
    'C:\\dev\\work\\CON\\repo',
    'C:\\dev\\work\\NUL',
    'C:\\dev\\work\\bad\0null',
  ];
  for (const candidate of forbiddenWinPaths) {
    assert.throws(
      () => assertPathWithinAuthorizedRootsLexical(candidate, winRoots, 'win32'),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'path_not_authorized',
      `Expected Windows path to be rejected: ${candidate}`,
    );
  }

  for (const badPosix of [
    '\\\\server\\share',
    '//server/share',
    'C:\\dev\\repo',
    'C:foo',
    'relative/path',
    '/tmp/auth/../outside',
  ]) {
    assert.throws(
      () => validateRemotePathSyntax(badPosix, 'posix'),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'path_not_authorized',
      `Expected POSIX syntax check to reject: ${badPosix}`,
    );
  }

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a4-pathsec-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const authRoot = path.join(root, 'authorized');
  const siblingEvil = path.join(root, 'authorized-evil');
  const outsideDir = path.join(root, 'outside-secret');
  const validProject = path.join(authRoot, 'project-alpha');
  const internalTarget = path.join(validProject, 'sub');
  await fs.mkdir(internalTarget, { recursive: true });
  await fs.mkdir(siblingEvil, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });

  const escapeSymlink = path.join(authRoot, 'symlink-outside');
  const danglingSymlink = path.join(authRoot, 'dangling-outside');
  const internalSymlink = path.join(authRoot, 'symlink-inside');
  const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(outsideDir, escapeSymlink, symlinkType);
  await fs.symlink(path.join(root, 'nonexistent-outside'), danglingSymlink, symlinkType);
  await fs.symlink(internalTarget, internalSymlink, symlinkType);

  const dirs = createComputerAuthorizedDirs({
    filePath: path.join(root, 'authorized-dirs.json'),
  });
  await assert.rejects(() => dirs.addDirectory(path.parse(root).root), /root/i);

  const added = await dirs.addDirectory(authRoot, 'My Dev Root');
  assert.equal(added.directories.length, 1);

  const ok = await dirs.assertAuthorizedDirectory(validProject);
  assert.equal(ok.resolvedPath, await fs.realpath(validProject));

  const okInternal = await dirs.assertAuthorizedDirectory(internalSymlink);
  assert.equal(okInternal.resolvedPath, await fs.realpath(internalTarget));

  for (const blocked of [
    outsideDir,
    siblingEvil,
    escapeSymlink,
    danglingSymlink,
    '\\\\server\\share\\proj',
    '//server/share/proj',
    '\\\\?\\C:\\dev',
    '\\\\.\\C:\\dev',
    'C:foo',
    path.join(validProject, '..', '..', 'outside-secret'),
  ]) {
    await assert.rejects(
      () => dirs.assertAuthorizedDirectory(blocked),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'path_not_authorized',
      `Expected assertAuthorizedDirectory to reject: ${blocked}`,
    );
  }
});

test('remote open project, branch checkout, worktree creation, idempotent session create (click/retry/concurrent), and path boundary enforcement', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a4-proj-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const authRoot = path.join(root, 'dev');
  const repoDir = path.join(authRoot, 'sample-repo');
  const outsideRepo = path.join(root, 'outside-repo');
  await fs.mkdir(repoDir, { recursive: true });
  await fs.mkdir(outsideRepo, { recursive: true });
  initGitRepo(repoDir);
  initGitRepo(outsideRepo);

  const escapeLink = path.join(authRoot, 'evil-symlink-repo');
  await fs.symlink(outsideRepo, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');

  const signal = createSignal();
  const fake = createProjectsFakeBackend();
  const policy = createComputerSessionPolicy({ filePath: path.join(root, 'policy.json') });
  const authorizedDirs = createComputerAuthorizedDirs({
    filePath: path.join(root, 'authorized-dirs.json'),
  });
  await authorizedDirs.addDirectory(authRoot, 'Dev Workspace');
  const uploadsHost = createComputerUploadsHost({ storeDir: path.join(root, 'uploads') });

  const host = await createComputerRemoteHost({
    load: createMemoryVault().load,
    save: createMemoryVault().save,
    policy,
    backend: fake.backend,
    authorizedDirs,
    uploadsHost,
    defaultListenPort: 4166,
    changed: () => signal.notify(),
  });
  t.after(() => host.close());
  await host.setEnabled(true);

  const client = await createComputerRemoteClient({
    load: createMemoryVault().load,
    save: createMemoryVault().save,
  });
  t.after(() => client.close());
  const { hostPin } = await pairHostAndClient(host, client, signal, 'MacBook Pro');

  const listed = await client.listProjects(hostPin);
  assert.equal(listed.authorizedDirs.length, 1);
  assert.deepEqual(
    listed.projects.map((p) => p.name),
    ['sample-repo'],
  );
  assert.equal(listed.projects[0]?.isGitRepo, true);
  assert.equal(listed.projects[0]?.currentBranch, 'main');

  const repoRealPath = listed.projects[0]!.path;
  const branchInfo = await client.getProjectBranches(hostPin, repoRealPath);
  assert.equal(branchInfo.isGitRepo, true);
  assert.equal(branchInfo.currentBranch, 'main');
  assert.ok(branchInfo.localBranches.some((b) => b.name === 'feature/existing'));

  const switched = await client.checkoutBranch(hostPin, {
    projectPath: repoRealPath,
    branch: 'feature/existing',
  });
  assert.equal(switched.currentBranch, 'feature/existing');

  const worktreeRequest = {
    clientRequestId: crypto.randomUUID(),
    projectPath: repoRealPath,
    branch: 'feat/remote-wt',
    base: 'main',
    newBranch: true,
  };
  const [wt, concurrentWt] = await Promise.all([
    client.createWorktree(hostPin, worktreeRequest),
    client.createWorktree(hostPin, worktreeRequest),
  ]);
  assert.deepEqual(concurrentWt, wt);
  assert.deepEqual(await client.createWorktree(hostPin, worktreeRequest), wt);
  await assert.rejects(
    client.createWorktree(hostPin, { ...worktreeRequest, branch: 'feat/different' }),
    /differs/,
  );
  assert.equal(wt.branch, 'feat/remote-wt');
  assert.equal(await authorizedDirs.isAuthorizedDirectory(wt.worktreePath), true);

  const upload = await client.uploadAttachment(hostPin, {
    kind: 'file',
    fileName: 'sample.txt',
    mimeType: 'text/plain',
    dataBase64: Buffer.from('synthetic attachment').toString('base64'),
  });

  // Deterministic concurrent duplicate session creation using controlled gate promise.
  const gate = fake.holdNextCreate();
  const concurrentPending = Promise.all(
    Array.from({ length: 5 }, () =>
      client.createSession(hostPin, {
        clientRequestId: 'req-idempotent-001',
        cwd: wt.worktreePath,
        title: 'Worktree Session',
        goal: 'Inspect tests',
        provider: 'codex',
        attachmentIds: [upload.attachmentId],
      }),
    ),
  );
  await gate.started.promise;
  gate.release.resolve();
  const concurrentResults = await concurrentPending;

  assert.equal(fake.createdCalls.length, 1);
  const created = fake.createdCalls[0] as {
    goal: string;
    fileBlock: { paths: string[]; after: number };
  };
  assert.equal(created.fileBlock.paths.length, 1);
  assert.equal(await fs.readFile(created.fileBlock.paths[0]!, 'utf8'), 'synthetic attachment');
  assert.match(created.goal, /Inspect tests/);
  const firstId = concurrentResults[0]!.session.appSessionId;
  for (const res of concurrentResults) {
    assert.equal(res.session.appSessionId, firstId);
  }
  assert.equal(concurrentResults.filter((r) => !r.deduplicated).length, 1);

  // Sequential retry returns exact same session without creating another.
  const retried = await client.createSession(hostPin, {
    clientRequestId: 'req-idempotent-001',
    cwd: wt.worktreePath,
    title: 'Worktree Session',
  });
  assert.equal(retried.session.appSessionId, firstId);
  assert.equal(retried.deduplicated, true);
  assert.equal(fake.createdCalls.length, 1);

  const sharedSessions = await client.listSessions(hostPin);
  assert.ok(sharedSessions.some((s) => s.appSessionId === firstId));

  const second = await client.createSession(hostPin, {
    clientRequestId: 'req-idempotent-002',
    cwd: repoRealPath,
    title: 'Second Session',
  });
  assert.notEqual(second.session.appSessionId, firstId);
  assert.equal(fake.createdCalls.length, 2);

  await assert.rejects(() =>
    client.createSession(hostPin, {
      clientRequestId: 'req-missing-attachment',
      cwd: repoRealPath,
      goal: 'Keep this draft',
      attachmentIds: ['att-not-uploaded'],
    }),
  );
  assert.equal(fake.createdCalls.length, 2);

  for (const badPath of [
    outsideRepo,
    escapeLink,
    '\\\\server\\share\\repo',
    '//server/share/repo',
    'D:\\other\\repo',
    'C:relative',
  ]) {
    await assert.rejects(
      () => client.getProjectBranches(hostPin, badPath),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'path_not_authorized',
    );
    await assert.rejects(
      () =>
        client.createSession(hostPin, {
          clientRequestId: `bad-${crypto.randomUUID()}`,
          cwd: badPath,
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'path_not_authorized',
    );
  }

  for (const escalatedAutonomy of ['low', 'medium', 'high', 'bypass']) {
    await assert.rejects(
      () =>
        client.createSession(hostPin, {
          clientRequestId: `esc-${escalatedAutonomy}`,
          cwd: repoRealPath,
          autonomy: escalatedAutonomy,
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'host_only_action',
    );
  }

  await assert.rejects(
    () =>
      client.sendRawRequestForTest(hostPin, {
        type: 'authorized_dirs.add',
        requestId: 'forbid-dir-1',
        payload: { path: outsideRepo },
      }),
    (err: unknown) =>
      err instanceof Error && (err as { code?: string }).code === 'host_only_action',
  );
  assert.equal(authorizedDirs.snapshot().directories.length, 1);
});

test('attachment and image uploads preserve integrity, bind to session.send, and reject malicious filenames/traversal/spoofed images', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-a4-upload-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const authRoot = path.join(root, 'dev');
  await fs.mkdir(authRoot, { recursive: true });

  const signal = createSignal();
  const fake = createProjectsFakeBackend([
    {
      appSessionId: 'sess-up-1',
      title: 'Upload Chat',
      cwd: authRoot,
      provider: 'codex',
      phase: 'intake',
      createdAt: 1,
      updatedAt: 1,
    },
    {
      appSessionId: 'sess-up-2',
      title: 'Other Chat',
      cwd: authRoot,
      provider: 'codex',
      phase: 'intake',
      createdAt: 1,
      updatedAt: 1,
    },
  ]);

  const policy = createComputerSessionPolicy({ filePath: path.join(root, 'policy.json') });
  const authorizedDirs = createComputerAuthorizedDirs({
    filePath: path.join(root, 'authorized-dirs.json'),
  });
  await authorizedDirs.addDirectory(authRoot);
  const uploadsHost = createComputerUploadsHost({
    storeDir: path.join(root, 'chat-attachments'),
    maxFileBytes: 64 * 1024,
  });

  const host = await createComputerRemoteHost({
    load: createMemoryVault().load,
    save: createMemoryVault().save,
    policy,
    backend: fake.backend,
    authorizedDirs,
    uploadsHost,
    defaultListenPort: 4166,
    promptStorage: { seal: (text) => Buffer.from(text).toString('base64'), open: (text) => Buffer.from(text, 'base64').toString() },
    changed: () => signal.notify(),
  });
  t.after(() => host.close());
  await host.setEnabled(true);
  await policy.setSessionShared('sess-up-1', true);
  await policy.setSessionShared('sess-up-2', true);

  const client = await createComputerRemoteClient({
    load: createMemoryVault().load,
    save: createMemoryVault().save,
  });
  t.after(() => client.close());
  const { hostPin } = await pairHostAndClient(host, client, signal, 'Mac Upload');

  const pngSha = crypto.createHash('sha256').update(SAMPLE_PNG).digest('hex');
  const uploadedPng = await client.uploadAttachment(hostPin, {
    appSessionId: 'sess-up-1',
    kind: 'image',
    fileName: '截图 (1).png',
    mimeType: 'image/png',
    dataBase64: SAMPLE_PNG.toString('base64'),
    sha256: pngSha,
  });
  assert.equal(uploadedPng.sha256, pngSha);
  const storedPng = uploadsHost.getRecordForTest?.(uploadedPng.attachmentId);
  assert.ok(storedPng);
  assert.deepEqual(await fs.readFile(storedPng.hostPath), SAMPLE_PNG);

  const jpegUploaded = await client.uploadAttachment(hostPin, {
    appSessionId: 'sess-up-1',
    kind: 'image',
    fileName: 'photo.jpg',
    mimeType: 'image/jpeg',
    dataBase64: SAMPLE_JPEG.toString('base64'),
  });
  assert.equal(jpegUploaded.sizeBytes, SAMPLE_JPEG.length);

  const textPayload = Buffer.from('你好，远程上传测试内容\nline 2', 'utf8');
  const textSha = crypto.createHash('sha256').update(textPayload).digest('hex');
  const uploadedText = await client.uploadAttachment(hostPin, {
    appSessionId: 'sess-up-1',
    kind: 'file',
    fileName: 'report.txt',
    mimeType: 'text/plain',
    dataBase64: textPayload.toString('base64'),
    sha256: textSha,
  });
  const storedText = uploadsHost.getRecordForTest?.(uploadedText.attachmentId);
  assert.ok(storedText);
  assert.deepEqual(await fs.readFile(storedText.hostPath), textPayload);

  const binPayload = crypto.randomBytes(2048);
  const binSha = crypto.createHash('sha256').update(binPayload).digest('hex');
  const uploadedBin = await client.uploadAttachment(hostPin, {
    appSessionId: 'sess-up-1',
    kind: 'file',
    fileName: 'dump.bin',
    mimeType: 'application/octet-stream',
    dataBase64: binPayload.toString('base64'),
    sha256: binSha,
  });
  const storedBin = uploadsHost.getRecordForTest?.(uploadedBin.attachmentId);
  assert.ok(storedBin);
  assert.deepEqual(await fs.readFile(storedBin.hostPath), binPayload);

  await client.sendMessage(hostPin, 'sess-up-1', '请查看附件', 'msg-att-1', undefined, [
    uploadedPng.attachmentId,
    uploadedText.attachmentId,
    uploadedBin.attachmentId,
  ]);
  assert.equal(fake.sentMessages.length, 1);
  assert.deepEqual(fake.sentMessages[0]?.fileBlock, {
    paths: [storedPng.hostPath, storedText.hostPath, storedBin.hostPath],
    after: 0,
  });

  await assert.rejects(
    () =>
      client.sendMessage(hostPin, 'sess-up-2', 'steal attachment', undefined, undefined, [
        uploadedPng.attachmentId,
      ]),
    (err: unknown) => err instanceof Error && (err as { code?: string }).code === 'upload_rejected',
  );

  const maliciousNames = [
    '../escape.txt',
    '..\\escape.txt',
    'nested/file.txt',
    'nested\\file.txt',
    'C:\\evil.txt',
    'file.txt:ads',
    'CON.txt',
    'NUL',
    'payload.exe',
    'script.bat',
    'bad\x00name.txt',
  ];
  for (const badName of maliciousNames) {
    await assert.rejects(
      () =>
        client.uploadAttachment(hostPin, {
          appSessionId: 'sess-up-1',
          kind: 'file',
          fileName: badName,
          mimeType: 'text/plain',
          dataBase64: Buffer.from('hello').toString('base64'),
        }),
      (err: unknown) =>
        err instanceof Error && (err as { code?: string }).code === 'upload_rejected',
      `Expected malicious filename to be rejected: ${badName}`,
    );
  }

  await assert.rejects(
    () =>
      client.uploadAttachment(hostPin, {
        appSessionId: 'sess-up-1',
        kind: 'image',
        fileName: 'fake.png',
        mimeType: 'image/png',
        dataBase64: Buffer.from('not really a png').toString('base64'),
      }),
    (err: unknown) => err instanceof Error && (err as { code?: string }).code === 'upload_rejected',
  );
  await assert.rejects(
    () =>
      client.uploadAttachment(hostPin, {
        appSessionId: 'sess-up-1',
        kind: 'file',
        fileName: 'badhash.txt',
        mimeType: 'text/plain',
        dataBase64: Buffer.from('hello').toString('base64'),
        sha256: '0'.repeat(64),
      }),
    (err: unknown) => err instanceof Error && (err as { code?: string }).code === 'upload_rejected',
  );
  await assert.rejects(
    () =>
      client.uploadAttachment(hostPin, {
        appSessionId: 'sess-up-1',
        kind: 'file',
        fileName: 'too-big.bin',
        mimeType: 'application/octet-stream',
        dataBase64: Buffer.alloc(65 * 1024, 1).toString('base64'),
      }),
    (err: unknown) => err instanceof Error && (err as { code?: string }).code === 'upload_rejected',
  );
});
