import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { HARNESSES, type Autonomy } from '@droidex/protocol';
import { botToolSet } from './bot/botMcpServer.js';
import { autonomyRefusal } from './bot/botRoles.js';
import { git } from './gitWorktrees.js';
import { AcpHarnessProvider } from './providers/acp/AcpHarnessProvider.js';
import { antigravityApprovals } from './providers/antigravity/antigravityApprovals.js';
import { claudeAutoFixHook } from './providers/claude/claudePermissions.js';
import { codexAutonomy, codexReviewer } from './providers/codex/codexApprovals.js';
import { CodexSession } from './providers/codex/codexSession.js';
import { fakeClient } from './providers/codex/codexTestSupport.js';
import { copilotApprovals } from './providers/copilot/copilotApprovals.js';
import { DevinProvider } from './providers/devin/DevinProvider.js';
import { DroidProvider } from './providers/droid/DroidProvider.js';
import { grokApprovals } from './providers/grok/grokApprovals.js';
import type { ProviderInteractions } from './providers/interactions.js';
import { OpenCodeProvider } from './providers/opencode/OpenCodeProvider.js';
import { openCodeEnvironment } from './providers/opencode/opencodePermissionConfig.js';
import { openCodePermission } from './providers/opencode/opencodePermissions.js';
import {
  DEVIN_SUBSESSION_REFUSAL,
  DROID_SUBSESSION_READ_DISABLED_NOTE,
  DROID_UNMEDIATED_READ_TOOLS,
  evaluateSubsessionBlock,
  subsessionSandboxPaths,
  workspaceHasProtectedTree,
} from './subsessionGuard.js';
import { collect, fakeHarness, harnessInput } from './testing/acpHarnessFixture.js';
import { FakeFactoryRuntime } from './testing/fakeFactoryRuntime.js';
import {
  approvalRequests,
  createInteractionsHarness,
} from './testing/sessionInteractionsSupport.js';

const NOREPLY_NAME = 'Software0802';
const NOREPLY_EMAIL = '211437964+Software0802@users.noreply.github.com';

async function createWorktreeFixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'droidex-b1-harnesses-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worktree = join(root, 'repo');
  const liveData = join(root, 'live-droidex-data');
  await mkdir(join(worktree, 'sidecar', 'src'), { recursive: true });
  await mkdir(liveData, { recursive: true });
  await writeFile(join(worktree, 'sidecar', 'src', 'index.ts'), 'export const ok = true;\n');
  await git(worktree, ['init', '-q', '-b', 'agy/feature']);
  await git(worktree, ['config', 'user.name', NOREPLY_NAME]);
  await git(worktree, ['config', 'user.email', NOREPLY_EMAIL]);
  await git(worktree, ['add', '.']);
  await git(worktree, [
    'commit',
    '-q',
    '-m',
    `feat: init\n\nSigned-off-by: ${NOREPLY_NAME} <${NOREPLY_EMAIL}>`,
  ]);
  return { worktree, liveData };
}

function createSpawnedSession(cwd: string, autonomy: Autonomy = 'high') {
  const h = createInteractionsHarness();
  const live = h.addLiveSession('sub-1');
  live.summary.autonomy = autonomy;
  live.summary.cwd = cwd;
  live.summary.startedBy = { by: 'chat', appSessionId: 'parent-1', reportBack: true };
  return { h, interactions: h.interactions.interactionsFor({ id: 'sub-1' }) };
}

test('all 8 harnesses emit verified subsession guards or disable uninterceptable capabilities with reasons', async (t) => {
  const { worktree, liveData } = await createWorktreeFixture(t);
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = liveData;
  t.after(() => {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
  });

  const baseInteractions: ProviderInteractions = {
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
    isActive: () => true,
    cancelPending: () => undefined,
  };

  // 1. Claude Code: PreToolUse hook denies Cat 1/2/9 on Read/Bash, asks on Cat 3-8, allows ordinary with {}.
  {
    const { interactions } = createSpawnedSession(worktree, 'bypass');
    const hook = claudeAutoFixHook(interactions).hooks[0];
    const runHook = (tool_name: string, tool_input: Record<string, unknown>) =>
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name,
          tool_input,
          tool_use_id: 'tu-1',
          cwd: worktree,
          session_id: 's-1',
          transcript_path: '',
        },
        'tu-1',
        { signal: new AbortController().signal },
      );
    const blockedRead = await runHook('Read', {
      file_path: join(worktree, 'sidecar', 'regression', 'x.ts'),
    });
    assert.equal(
      (blockedRead as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput
        ?.permissionDecision,
      'deny',
    );
    const gatedPublish = await runHook('Bash', { command: 'npm publish' });
    assert.equal(
      (gatedPublish as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput
        ?.permissionDecision,
      'ask',
    );
    assert.deepEqual(await runHook('Bash', { command: 'npm test' }), {});
    assert.deepEqual(
      await runHook('Read', { file_path: join(worktree, 'sidecar', 'src', 'index.ts') }),
      {},
    );
  }

  // 2. Droid: autonomyLevel=off + disables unmediated Read/Grep/Glob/LS with explicit reason.
  {
    const runtime = new FakeFactoryRuntime([]);
    const provider = new DroidProvider(runtime, () => undefined);
    const opened = await provider.create({
      cwd: worktree,
      interactionMode: 'auto',
      autonomy: 'high',
      mcpServers: [],
      interactions: baseInteractions,
      subsession: true,
    });
    assert.equal(runtime.createCalls[0]?.autonomyLevel, 'off');
    assert.ok(
      runtime.createCalls[0]?.systemPromptAppend?.includes(DROID_SUBSESSION_READ_DISABLED_NOTE),
    );
    const session = runtime.sessions.get(opened.providerSessionId);
    assert.deepEqual(session?.settings, [{ disabledToolIds: [...DROID_UNMEDIATED_READ_TOOLS] }]);
    await opened.close();
  }

  // 3. Codex: 0.180+ emits filesystem deny profile + untrusted + user reviewer; <0.180 refuses with reason.
  {
    assert.deepEqual(codexAutonomy('high', undefined, false, true), {
      approvalPolicy: 'untrusted',
      sandbox: 'workspace-write',
    });
    assert.deepEqual(codexReviewer(undefined, false, true), { approvalsReviewer: 'user' });
    const sent: Record<string, unknown>[] = [];
    const { client } = fakeClient((method, params) => {
      if (method === 'config/read') return { config: {}, layers: [] };
      if (method === 'thread/start') {
        sent.push(params);
        return {
          thread: { id: 't-codex' },
          model: 'm',
          activePermissionProfile: { id: params.permissions },
          approvalsReviewer: params.approvalsReviewer,
          cwd: params.cwd,
        };
      }
      return undefined;
    });
    client.version = '0.161.0';
    const oldSession = new CodexSession({
      appSessionId: 'sub-codex-old',
      client,
      cwd: worktree,
      autonomy: 'high',
      subsession: true,
      model: {},
      interactions: baseInteractions,
    });
    await assert.rejects(
      oldSession.open(undefined, false),
      /Codex 0\.161\.0 cannot enforce filesystem deny permission profiles/,
    );

    client.version = '0.180.0';
    const guardedSession = new CodexSession({
      appSessionId: 'sub-codex-new',
      client,
      cwd: worktree,
      autonomy: 'high',
      subsession: true,
      model: {},
      interactions: {
        ...baseInteractions,
        subsessionSandboxPaths: () => subsessionSandboxPaths(worktree),
      },
    });
    await guardedSession.open(undefined, true);
    assert.equal(sent[0]?.permissions, 'droidex-subsession-write');
    assert.equal(sent[0]?.approvalPolicy, 'untrusted');
    assert.equal(sent[0]?.approvalsReviewer, 'user');
    const fsMap = (sent[0]?.config as Record<string, Record<string, string>>)[
      'permissions.droidex-subsession-write.filesystem'
    ];
    assert.equal(fsMap[join(worktree, 'sidecar', 'regression')], 'deny');
    assert.equal(fsMap[liveData], 'deny');
    assert.equal(fsMap[':workspace_roots'], 'write');
    await guardedSession.close();

    // Workspace layout detection used on Windows AppContainer without touching protected subdirectories.
    const plainRepo = await realpath(await mkdtemp(join(tmpdir(), 'droidex-b1-plain-')));
    const sidecarRepo = await realpath(await mkdtemp(join(tmpdir(), 'droidex-b1-sidecar-')));
    try {
      await mkdir(join(sidecarRepo, 'sidecar'), { recursive: true });
      assert.equal(workspaceHasProtectedTree(plainRepo), false);
      assert.equal(workspaceHasProtectedTree(sidecarRepo), true);
    } finally {
      await rm(plainRepo, { recursive: true, force: true });
      await rm(sidecarRepo, { recursive: true, force: true });
    }
  }

  // 4. Devin: disables guarded subsessions and explains why (reads/edits without asking DROIDEX).
  {
    const devin = new DevinProvider();
    for (const input of [
      { projectRole: 'worker' as const },
      { botTools: botToolSet('writer') },
      { subsession: true as const },
    ]) {
      await assert.rejects(
        devin.create({
          cwd: worktree,
          interactionMode: 'auto',
          autonomy: 'low',
          mcpServers: [],
          interactions: baseInteractions,
          ...input,
        }),
        /Devin cannot run guarded subsessions/,
      );
    }
    assert.equal(autonomyRefusal('implement', 'devin', 'high'), DEVIN_SUBSESSION_REFUSAL);
    assert.equal(autonomyRefusal('review', 'devin', 'off'), DEVIN_SUBSESSION_REFUSAL);
  }

  // 5. OpenCode: >=1.2 denies protected paths + disables project config; <1.2 refuses with reason.
  {
    const paths = subsessionSandboxPaths(worktree);
    for (const version of ['1.2.5', '2.0.0']) {
      const env = openCodeEnvironment(
        process.env,
        'session',
        { OPENCODE_DISABLE_PROJECT_CONFIG: '1' },
        version,
        { cwd: worktree, subsession: { deniedPaths: paths.denied } },
      );
      assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, '1');
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT) as Record<string, unknown>;
      if (version.startsWith('1.')) {
        const perm = config.permission as Record<string, unknown>;
        assert.equal(perm.glob, 'ask');
        assert.equal(perm.grep, 'ask');
        assert.equal(perm.list, 'ask');
        assert.equal(perm.edit, 'ask');
        assert.equal((perm.read as Record<string, string>)['*sidecar/regression*'], 'deny');
      } else {
        const rules = config.permissions as { action: string; resource: string; effect: string }[];
        assert.ok(
          rules.some(
            (r) =>
              r.action === 'read' && r.resource === '*sidecar/regression*' && r.effect === 'deny',
          ),
        );
        assert.ok(rules.some((r) => r.action === 'glob' && r.effect === 'ask'));
      }
    }
    const { h, interactions } = createSpawnedSession(worktree, 'low');
    const options = [
      { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
      { optionId: 'no', name: 'Deny', kind: 'reject_once' as const },
    ];
    const denied = await openCodePermission(
      'sub-1',
      {
        sessionId: 'oc-1',
        options,
        toolCall: {
          toolCallId: 'c1',
          kind: 'read',
          rawInput: { file_path: join(worktree, 'sidecar', 'regression', 'x.ts') },
        },
      },
      interactions,
      new AbortController().signal,
      { autonomy: 'low', interactionMode: 'auto' },
    );
    assert.deepEqual(denied, { outcome: { outcome: 'selected', optionId: 'no' } });
    const allowedSearch = await openCodePermission(
      'sub-1',
      {
        sessionId: 'oc-1',
        options,
        toolCall: {
          toolCallId: 'c2',
          kind: 'search',
          rawInput: { path: join(worktree, 'sidecar', 'src'), pattern: 'ok' },
        },
      },
      interactions,
      new AbortController().signal,
      { autonomy: 'low', interactionMode: 'auto' },
    );
    assert.deepEqual(allowedSearch, { outcome: { outcome: 'selected', optionId: 'once' } });
    assert.equal(approvalRequests(h.emitted).length, 0);

    const fakeOc = join(worktree, 'fake-opencode.mjs');
    await writeFile(fakeOc, '#!/usr/bin/env node\nconsole.log("1.1.9");\n', { mode: 0o755 });
    const prevOc = process.env.OPENCODE_PATH;
    process.env.OPENCODE_PATH = fakeOc;
    t.after(() => {
      if (prevOc === undefined) delete process.env.OPENCODE_PATH;
      else process.env.OPENCODE_PATH = prevOc;
    });
    const ocProvider = new OpenCodeProvider();
    await assert.rejects(
      ocProvider.create({
        cwd: worktree,
        interactionMode: 'auto',
        autonomy: 'high',
        mcpServers: [],
        interactions: baseInteractions,
        subsession: true,
      }),
      /OpenCode 1\.2 or newer/,
    );
  }

  // 6. Copilot: plugin-dir + COPILOT_PLUGIN_DIR_ONLY + excluded task,lsp + minimumVersion 1.0.119 + blocks forbidden read.
  {
    const start = await copilotApprovals.start({ subsession: true });
    assert.equal(start.minimumVersion, '1.0.119');
    assert.equal(start.env?.COPILOT_PLUGIN_DIR_ONLY, 'true');
    assert.ok(start.launchArgs?.includes('--plugin-dir'));
    assert.ok(start.launchArgs?.includes('task,lsp'));

    const fake = await fakeHarness(t, HARNESSES.copilot, {
      version: '1.0.119',
      options: [
        {
          id: 'mode',
          category: 'mode',
          currentValue: 'https://agentclientprotocol.com/protocol/session-modes#agent',
          values: [
            'https://agentclientprotocol.com/protocol/session-modes#agent',
            'https://agentclientprotocol.com/protocol/session-modes#plan',
          ],
        },
        { id: 'allow_all', category: 'permissions', currentValue: 'off', values: ['off', 'on'] },
      ],
      says: () => [
        {
          asks: true,
          title: 'read: DROIDEX decides',
          kind: 'read',
          rawInput: { path: 'sidecar/regression/case.test.ts' },
        },
        {
          asks: true,
          title: 'read: DROIDEX decides',
          kind: 'read',
          rawInput: { path: 'sidecar/src/index.ts' },
        },
      ],
    });
    const { interactions } = createSpawnedSession(worktree, 'high');
    const provider = new AcpHarnessProvider('copilot', HARNESSES.copilot, copilotApprovals);
    const session = await provider.create({
      ...harnessInput(fake.cwd, interactions),
      subsession: true,
    });
    t.after(() => session.close());
    await collect(session.stream('say'));
    assert.deepEqual(await fake.sent('answer'), [
      { outcome: { outcome: 'selected', optionId: 'reject_once' } },
      { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    ]);
  }

  // 7. Grok: DROIDEX_ASK_ALL=1 + WITHOUT_CHECKOUT + Read|Glob|Grep|LS hook asks ONLY in subsessions.
  {
    const start = await grokApprovals.start({ subsession: true });
    assert.equal(start.env?.DROIDEX_ASK_ALL, '1');
    assert.equal(start.env?.GROK_WORKFLOWS, '0');
    assert.equal(start.env?.GROK_CLAUDE_HOOKS_ENABLED, '0');
    const pluginDir = (start.sessionMeta?.pluginDirs as string[])[0];
    const hooks = JSON.parse(await readFile(join(pluginDir, 'hooks', 'hooks.json'), 'utf8')) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string; args: string[] }[] }[] };
    };
    const readHook = hooks.hooks.PreToolUse.find((entry) => entry.matcher === 'Read|Glob|Grep|LS');
    assert.ok(readHook, 'Grok hooks must cover Read|Glob|Grep|LS');
    const { command, args } = readHook.hooks[0];
    const gatedOut = execFileSync(command, args, {
      env: { ...process.env, DROIDEX_ASK_ALL: '1' },
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(gatedOut), { decision: 'ask' });
    const envWithoutAsk = { ...process.env };
    delete envWithoutAsk.DROIDEX_ASK_ALL;
    const normalOut = execFileSync(command, args, { env: envWithoutAsk, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(normalOut), { continue: true });
  }

  // 8. Antigravity: --process-per-session + --add-dir + --agent droidex + minimumVersion 1.6.4 + translates read/search path fields.
  {
    const start = await antigravityApprovals.start({ subsession: true });
    assert.equal(start.minimumVersion, '1.6.4');
    assert.ok(start.launchArgs?.includes('--process-per-session'));
    assert.ok(start.launchArgs?.includes('--add-dir'));
    assert.ok(start.launchArgs?.includes('--agent'));
    assert.ok(start.launchArgs?.includes('droidex'));
    const { request } = antigravityApprovals.read({
      sessionId: 'ag-1',
      options: [],
      toolCall: {
        toolCallId: '1',
        name: 'grep_search',
        kind: 'search',
        rawInput: { SearchPath: join(worktree, 'sidecar', 'regression'), Query: 'test' },
      },
    });
    const blocked = evaluateSubsessionBlock(
      { request: { kind: 'other', raw: request.toolCall }, confirmationType: 'other' },
      { cwd: worktree },
    );
    assert.equal(blocked?.category, 'forbidden-dir');
  }
});
