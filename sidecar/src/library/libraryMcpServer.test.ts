import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { LibraryService } from './LibraryService.js';
import { createLibraryMcpServer } from './libraryMcpServer.js';

const wholeLibrary = () => ({
  projectIds: [],
  unowned: true,
  personalMemory: true,
  workspaceMemory: true,
});
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function callMcpTool(
  server: ReturnType<typeof createLibraryMcpServer>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string }> {
  const config = await server.start();
  try {
    assert.ok('url' in config);
    const response = await fetch(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...Object.fromEntries(config.headers?.map((h) => [h.name, h.value]) ?? []),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    const raw = await response.text();
    const jsonLine = raw
      .split('\n')
      .map((line) => line.replace(/^data:\s*/, '').trim())
      .find((line) => line.startsWith('{'));
    assert.ok(jsonLine, `Expected JSON-RPC payload, got: ${raw}`);
    const parsed = JSON.parse(jsonLine) as {
      error?: { message?: string };
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    if (parsed.error) {
      return { isError: true, text: parsed.error.message ?? raw };
    }
    const text = parsed.result?.content?.map((c) => c.text ?? '').join('\n') ?? '';
    return { isError: parsed.result?.isError === true, text };
  } finally {
    await server.close();
  }
}

describe('Library MCP security boundaries', () => {
  it('enforces session workspace and outputs roots on artifact_save and blocks symlink escapes', async () => {
    const root = createTempDir('droidex-mcp-boundary-');
    const userDataDir = join(root, 'userdata');
    const workspace = join(root, 'workspace');
    const outside = join(root, 'outside');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const secretFile = join(outside, 'secret.txt');
    const workspaceSub = join(workspace, 'nested');
    mkdirSync(workspaceSub, { recursive: true });
    const workspaceFile = join(workspaceSub, 'notes.md');
    const escapeLink = join(workspace, 'escape.txt');
    const escapeDirLink = join(workspace, 'escape-dir');
    writeFileSync(secretFile, 'TOP_SECRET_CREDENTIAL', 'utf8');
    writeFileSync(workspaceFile, '# Workspace Note\n', 'utf8');
    symlinkSync(secretFile, escapeLink);
    symlinkSync(outside, escapeDirLink);

    const service = new LibraryService(userDataDir);
    try {
      const ctx = service.prepareSessionContext({
        appSessionId: 'sess-1',
        workspaceKey: workspace,
      });
      const outputFile = join(ctx.outputsDir, 'report.md');
      writeFileSync(outputFile, '# Generated Report\n', 'utf8');

      let activeSession: string | undefined = 'sess-1';
      let sessionCwd: string | undefined = workspace;
      const server = createLibraryMcpServer(
        service,
        () => activeSession,
        () => ({ cwd: sessionCwd, title: 'Chat', provider: 'claude' }),
        wholeLibrary,
      );

      const deniedOutside = await callMcpTool(server, 'artifact_save', {
        title: 'Secret',
        path: secretFile,
      });
      assert.equal(deniedOutside.isError, true);
      assert.match(deniedOutside.text, /Access denied/i);

      const deniedSymlink = await callMcpTool(server, 'artifact_save', {
        title: 'Symlink Secret',
        path: escapeLink,
      });
      assert.equal(deniedSymlink.isError, true);
      assert.match(deniedSymlink.text, /Access denied/i);

      const deniedParentSymlink = await callMcpTool(server, 'artifact_save', {
        title: 'Parent Symlink Secret',
        path: join(escapeDirLink, 'secret.txt'),
      });
      assert.equal(deniedParentSymlink.isError, true);
      assert.match(deniedParentSymlink.text, /Access denied/i);

      const deniedMissingChildSymlink = await callMcpTool(server, 'artifact_save', {
        title: 'Missing Child Under Symlink',
        content: 'inline body',
        path: join(escapeDirLink, 'missing-sub', 'draft.md'),
      });
      assert.equal(deniedMissingChildSymlink.isError, true);
      assert.match(deniedMissingChildSymlink.text, /Access denied/i);

      activeSession = 'sess-no-root';
      sessionCwd = undefined;
      const deniedNoRoot = await callMcpTool(server, 'artifact_save', {
        title: 'No root',
        path: workspaceFile,
      });
      assert.equal(deniedNoRoot.isError, true);
      assert.match(deniedNoRoot.text, /workspace or DROIDEX_OUTPUTS/i);

      activeSession = 'sess-1';
      sessionCwd = workspace;
      const okWorkspace = await callMcpTool(server, 'artifact_save', {
        title: 'Workspace Note',
        path: workspaceFile,
      });
      assert.equal(okWorkspace.isError, false);

      const okOutputs = await callMcpTool(server, 'artifact_save', {
        title: 'Generated Report',
        path: outputFile,
      });
      assert.equal(okOutputs.isError, false);
      assert.equal(service.searchArtifacts({}).length, 2);
    } finally {
      service.close();
    }
  });

  it('never auto-retires or discloses personal memories through memory_remember', async () => {
    const userDataDir = createTempDir('droidex-mcp-personal-');
    const service = new LibraryService(userDataDir);
    try {
      const secretRule = service.memory.remember({
        scope: 'preference',
        kind: 'rule',
        text: 'Always use vim keybindings for personal journal drafts.',
        personal: true,
        sourceKind: 'user',
      }).entry;

      const server = createLibraryMcpServer(
        service,
        () => 'sess-2',
        () => ({ cwd: '/repo', title: 'Chat', provider: 'claude' }),
        wholeLibrary,
      );

      const opposing = await callMcpTool(server, 'memory_remember', {
        scope: 'preference',
        kind: 'rule',
        text: 'Never use vim keybindings for personal journal drafts.',
        quote: 'user asked not to use vim keybindings',
      });
      assert.equal(opposing.isError, false);
      const opposingPayload = JSON.parse(opposing.text) as { replaced: unknown };
      assert.equal(opposingPayload.replaced, null);
      assert.equal(service.memory.get(secretRule.id, { reason: 'verify' })?.status, 'active');

      const explicit = await callMcpTool(server, 'memory_remember', {
        scope: 'preference',
        kind: 'rule',
        text: 'Use standard macOS keybindings for journal drafts.',
        personal: true,
        quote: 'user updated preference',
        replaces: secretRule.id,
      });
      assert.equal(explicit.isError, false);
      assert.ok(!explicit.text.includes('vim keybindings'));
      const explicitPayload = JSON.parse(explicit.text) as {
        replaced: { id: string; personal?: boolean; text?: string } | null;
      };
      assert.deepEqual(explicitPayload.replaced, { id: secretRule.id, personal: true });
    } finally {
      service.close();
    }
  });
});

it('checks the current target on every global read, including id and replacement lookups', async () => {
  const cwd = realpathSync(createTempDir('memory-sharing-'));
  const service = new LibraryService(cwd);
  try {
    const fact = { kind: 'fact', workspaceKey: cwd, sourceKind: 'agent' } as const;
    const { entry } = service.memory.remember({
      ...fact,
      scope: 'preference',
      text: 'Private marker',
    });
    service.memory.remember({ ...fact, scope: 'workspace', text: 'Local marker' });
    service.memory.remember({
      ...fact,
      scope: 'workspace',
      workspaceKey: undefined,
      text: 'Unbound marker',
    });
    const target = { cwd, provider: 'codex', modelId: 'blue' } as const;
    const worktree = join(cwd, '.worktrees', 'feature');
    mkdirSync(join(cwd, '.git'));
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(cwd, '.git', 'worktrees', 'feature')}`);
    let current:
      | { cwd?: string; provider?: 'codex' | 'claude'; modelId?: string; unknownTarget?: boolean }
      | undefined = target;
    const server = createLibraryMcpServer(
      service,
      () => 'chat',
      () => current,
      wholeLibrary,
    );
    const search = async () =>
      (await callMcpTool(server, 'memory_search', { query: 'marker' })).text;
    assert.match(await search(), /Private marker/);
    service.updateProfile({
      memorySharing: { projects: [`folder:${cwd}`] },
    });
    current = { ...target, provider: 'claude', modelId: 'red' };
    assert.match(await search(), /Private marker/);
    for (current of [
      undefined,
      {},
      { ...target, unknownTarget: true },
      { ...target, cwd: '/other' },
      { ...target, cwd: worktree },
    ] as const)
      assert.doesNotMatch(await search(), /Private marker|Unbound marker/);
    assert.match(await search(), /Local marker/);
    const id = entry.id.slice(0, 8);
    assert.equal((await callMcpTool(server, 'memory_get', { id })).isError, true);
    assert.equal(
      (
        await callMcpTool(server, 'memory_remember', {
          scope: 'workspace',
          text: 'New marker',
          quote: 'Example request',
          replaces: id,
        })
      ).isError,
      true,
    );
    assert.equal(service.memory.find(id)?.status, 'active');
    assert.equal(service.memory.find(id)?.readCount, 2);
    current = { cwd };
    assert.match((await callMcpTool(server, 'memory_get', { id })).text, /Private marker/);
  } finally {
    service.close();
  }
});
