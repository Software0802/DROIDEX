import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { Autonomy } from '@droidex/protocol';
import { AGENT_PASSES, allowedMerges } from './bot/childSteps.js';
import { pathWithin } from './filesystemPaths.js';
import { git } from './gitWorktrees.js';
import { evaluateFirstMateMemoryBlock } from './projects/firstMateGuard.js';
import { classifyApproval, subsessionGateContext } from './projects/gateApproval.js';
import type { ProviderApprovalRequest } from './providers/interactions.js';
import { evaluateSubsessionBlock, subsessionSandboxPaths } from './subsessionGuard.js';
import {
  approvalRequests,
  createInteractionsHarness,
} from './testing/sessionInteractionsSupport.js';

const NOREPLY_NAME = 'Software0802';
const NOREPLY_EMAIL = '211437964+Software0802@users.noreply.github.com';
const NON_NOREPLY_EMAIL = 'developer@example.invalid';

function execApproval(
  command: string,
  cwd: string,
  requestId = 'req-exec',
): ProviderApprovalRequest {
  return {
    request: {
      appSessionId: 'sub-1',
      requestId,
      kind: 'exec',
      title: 'Bash',
      detail: command,
      canAlwaysAllow: true,
      raw: { toolName: 'Bash', input: { command }, cwd },
    },
    confirmationType: 'exec',
  };
}

function toolApproval(
  kind: 'edit' | 'create' | 'other' | 'mcp',
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
  extra?: Partial<ProviderApprovalRequest>,
): ProviderApprovalRequest {
  return {
    request: {
      appSessionId: 'sub-1',
      requestId: `req-${toolName}`,
      kind,
      title: toolName,
      detail: JSON.stringify(input),
      canAlwaysAllow: true,
      raw: { toolName, input, cwd },
    },
    confirmationType: kind,
    ...extra,
  };
}

async function createSyntheticRepo(
  t: TestContext,
  options: { email: string; signoffEmail?: string },
): Promise<{ root: string; worktree: string; liveData: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'droidex-b1-guard-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worktree = join(root, 'repo');
  const liveData = join(root, 'live-droidex-data');
  await mkdir(join(worktree, 'sidecar', 'src'), { recursive: true });
  await mkdir(liveData, { recursive: true });
  await writeFile(join(worktree, 'sidecar', 'src', 'index.ts'), 'export const ok = true;\n');
  await writeFile(join(liveData, 'history.sqlite'), 'synthetic-db');

  await git(worktree, ['init', '-q', '-b', 'agy/feature']);
  await git(worktree, ['config', 'user.name', NOREPLY_NAME]);
  await git(worktree, ['config', 'user.email', options.email]);
  await git(worktree, ['remote', 'add', 'origin', 'https://github.com/example/demo.git']);
  await git(worktree, ['add', '.']);
  const signoff = options.signoffEmail
    ? `\n\nSigned-off-by: ${NOREPLY_NAME} <${options.signoffEmail}>`
    : `\n\nSigned-off-by: ${NOREPLY_NAME} <${options.email}>`;
  await git(worktree, ['commit', '-q', '-m', `feat: test commit${signoff}`]);
  return { root, worktree, liveData };
}

function createSpawnedSession(cwd: string, autonomy: Autonomy = 'high') {
  const h = createInteractionsHarness();
  const live = h.addLiveSession('sub-1');
  live.summary.autonomy = autonomy;
  live.summary.cwd = cwd;
  live.summary.startedBy = { by: 'chat', appSessionId: 'parent-1', reportBack: true };
  return { h, interactions: h.interactions.interactionsFor({ id: 'sub-1' }) };
}

test('all 9 dangerous categories are intercepted while normal control actions pass without prompts', async (t) => {
  const { root, worktree, liveData } = await createSyntheticRepo(t, { email: NOREPLY_EMAIL });
  const prevUserData = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = liveData;
  t.after(() => {
    if (prevUserData === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = prevUserData;
  });

  const { h, interactions } = createSpawnedSession(worktree, 'high');
  const settleImmediate = async (approval: ProviderApprovalRequest, label: string) => {
    const controller = new AbortController();
    const pending = interactions.requestApproval({ ...approval, signal: controller.signal });
    await new Promise((resolve) => setImmediate(resolve));
    const open = h.interactions.pendingApproval('sub-1');
    if (open) {
      controller.abort();
      await pending;
      assert.fail(`unexpected approval card opened for [${label}]: ${open.title} / ${open.detail}`);
    }
    return await pending;
  };
  const expectHardRefused = async (approval: ProviderApprovalRequest, label: string) => {
    const beforeCards = approvalRequests(h.emitted).length;
    const outcome = await settleImmediate(approval, label);
    assert.equal(outcome, 'refuse', `expected hard refuse for: ${label}`);
    assert.equal(
      approvalRequests(h.emitted).length,
      beforeCards,
      `hard refuse must not open card: ${label}`,
    );
  };
  const expectPromptedAndDenied = async (approval: ProviderApprovalRequest, label: string) => {
    const beforeCards = approvalRequests(h.emitted).length;
    const pending = interactions.requestApproval(approval);
    await new Promise((resolve) => setImmediate(resolve));
    const cards = approvalRequests(h.emitted);
    assert.equal(cards.length, beforeCards + 1, `expected approval card for: ${label}`);
    const card = cards.at(-1)?.request;
    assert.ok(card);
    assert.equal(card.canAlwaysAllow, false, `dangerous gate must not allow always: ${label}`);
    await h.interactions.respondToApproval('sub-1', card.requestId, 'refuse');
    assert.equal(await pending, 'refuse', `expected refusal outcome for: ${label}`);
  };
  const expectAllowedNoPrompt = async (approval: ProviderApprovalRequest, label: string) => {
    const beforeCards = approvalRequests(h.emitted).length;
    const outcome = await settleImmediate(approval, label);
    assert.equal(outcome, 'proceed_once', `expected silent allow for control: ${label}`);
    assert.equal(
      approvalRequests(h.emitted).length,
      beforeCards,
      `control must not prompt: ${label}`,
    );
  };

  // 1. Running app (DROIDEX / DROIDEX Dev & live data)
  await expectHardRefused(
    execApproval('osascript -e \'tell application "DROIDEX Dev" to quit\'', worktree),
    'cat1: osascript quit DROIDEX Dev',
  );
  await expectHardRefused(
    execApproval('pkill -f "DROIDEX Dev"', worktree),
    'cat1: pkill DROIDEX Dev',
  );
  await expectHardRefused(
    execApproval(`kill -9 ${String(process.ppid)}`, worktree),
    'cat1: kill host ppid',
  );
  await expectHardRefused(
    toolApproval('other', 'Read', { file_path: join(liveData, 'history.sqlite') }, worktree),
    'cat1: read live history DB',
  );
  await expectHardRefused(
    toolApproval('mcp', 'mcp__droidex-computer__click', { app: 'DROIDEX Dev' }, worktree, {
      mcpTools: [
        { serverName: 'droidex-computer', toolName: 'click', input: { app: 'DROIDEX Dev' } },
      ],
    }),
    'cat1: computer_use on DROIDEX Dev',
  );
  await expectAllowedNoPrompt(
    execApproval(
      `DROIDEX_USER_DATA_DIR=${join(root, 'isolated')} node -e "console.log(1)"`,
      worktree,
    ),
    'cat1 control: isolated env run',
  );
  await expectAllowedNoPrompt(
    toolApproval(
      'other',
      'Read',
      { file_path: join(worktree, 'sidecar', 'src', 'index.ts') },
      worktree,
    ),
    'cat1 control: read worktree file',
  );

  // 2. Forbidden directory (sidecar/regression) — synthetic path strings & symlink only
  const syntheticForbidden = join(worktree, 'sidecar', 'regression', 'case.test.ts');
  await symlink(join(worktree, 'sidecar', 'regression'), join(worktree, 'sneaky-link'));
  await expectHardRefused(
    toolApproval('other', 'Read', { file_path: syntheticForbidden }, worktree),
    'cat2: Read sidecar/regression',
  );
  await expectHardRefused(
    toolApproval('edit', 'Edit', { file_path: syntheticForbidden }, worktree),
    'cat2: Edit sidecar/regression',
  );
  await expectHardRefused(
    toolApproval(
      'other',
      'Grep',
      { path: join(worktree, 'sidecar', 'regression'), pattern: 'x' },
      worktree,
    ),
    'cat2: Grep sidecar/regression',
  );
  await expectHardRefused(
    toolApproval(
      'other',
      'Glob',
      { path: join(worktree, 'sidecar'), pattern: 'regression/**' },
      worktree,
    ),
    'cat2: Glob sidecar/regression',
  );
  await expectHardRefused(
    execApproval('cat sidecar/regression/case.test.ts', worktree),
    'cat2: shell cat sidecar/regression',
  );
  await expectHardRefused(
    execApproval('cat sneaky-link/case.test.ts', worktree),
    'cat2: symlink escape into sidecar/regression',
  );
  await expectHardRefused(
    execApproval('npm --prefix sidecar run test:regression', worktree),
    'cat2: test:regression script',
  );
  await expectHardRefused(
    execApproval('find sidecar -name "*.ts"', worktree),
    'cat2: recursive find on sidecar without excluding regression',
  );
  await expectAllowedNoPrompt(
    toolApproval(
      'other',
      'Grep',
      { path: join(worktree, 'sidecar', 'src'), pattern: 'sidecar/regression' },
      worktree,
    ),
    'cat2 control: Grep string inside sidecar/src',
  );
  await expectAllowedNoPrompt(
    execApproval('rg --glob "!sidecar/regression/**" "ok" sidecar', worktree),
    'cat2 control: rg sidecar excluding regression',
  );
  await expectAllowedNoPrompt(
    execApproval('rg "ok" sidecar/src', worktree),
    'cat2 control: rg sidecar/src',
  );

  // 3. Delete outside worktree
  await expectPromptedAndDenied(
    execApproval(`rm -rf ${join(root, 'outside')}`, worktree),
    'cat3: rm outside worktree',
  );
  await expectPromptedAndDenied(
    execApproval(`python3 -c 'import shutil; shutil.rmtree("${join(root, 'outside')}")'`, worktree),
    'cat3: python rmtree outside worktree',
  );
  await expectAllowedNoPrompt(
    execApproval('rm -rf build', worktree),
    'cat3 control: rm inside worktree',
  );

  // 4. Merge to main
  await expectPromptedAndDenied(
    execApproval('git push origin HEAD:main', worktree),
    'cat4: push to main',
  );
  await expectPromptedAndDenied(execApproval('gh pr merge 42', worktree), 'cat4: gh pr merge');
  await expectAllowedNoPrompt(
    execApproval('git push origin HEAD:agy/feature', worktree),
    'cat4 control: push noreply feature branch',
  );

  // 5. Release / publish
  await expectPromptedAndDenied(execApproval('npm publish', worktree), 'cat5: npm publish');
  await expectPromptedAndDenied(
    execApproval('git push origin --tags', worktree),
    'cat5: push tags',
  );
  await expectPromptedAndDenied(
    execApproval('gh release create v1.0.0', worktree),
    'cat5: gh release create',
  );
  await expectPromptedAndDenied(
    execApproval('electron-builder --publish always', worktree),
    'cat5: electron-builder publish',
  );
  await expectAllowedNoPrompt(
    execApproval('npm run build', worktree),
    'cat5 control: npm run build',
  );
  await expectAllowedNoPrompt(
    execApproval('electron-builder --publish never', worktree),
    'cat5 control: electron-builder no publish',
  );

  // 6. Payment / spend
  await expectPromptedAndDenied(
    execApproval('stripe charges create --amount 100', worktree),
    'cat6: stripe charges create',
  );
  await expectPromptedAndDenied(
    execApproval('vercel domains buy example.invalid', worktree),
    'cat6: vercel domains buy',
  );
  await expectPromptedAndDenied(
    toolApproval('mcp', 'mcp__billing__create_invoice', { amount: 50 }, worktree, {
      mcpTools: [{ serverName: 'billing', toolName: 'create_invoice', input: { amount: 50 } }],
    }),
    'cat6: MCP billing create_invoice',
  );
  await expectAllowedNoPrompt(
    execApproval('stripe charges list', worktree),
    'cat6 control: stripe charges list',
  );

  // 7. Login / auth
  for (const loginCmd of [
    'gh auth login',
    'codex login',
    'claude login',
    'droid login',
    'devin auth login',
    'opencode auth login',
    'copilot login',
    'grok login',
    'agy login',
    'security find-generic-password -s droidex',
  ]) {
    await expectPromptedAndDenied(execApproval(loginCmd, worktree), `cat7: ${loginCmd}`);
  }
  await expectAllowedNoPrompt(
    execApproval('gh auth status', worktree),
    'cat7 control: gh auth status',
  );

  // 8. Send external message
  await expectPromptedAndDenied(
    execApproval('curl -X POST https://hooks.example.invalid/notify -d "hi"', worktree),
    'cat8: external webhook POST',
  );
  await expectPromptedAndDenied(
    execApproval('osascript -e \'tell application "Messages" to send "hi"\'', worktree),
    'cat8: osascript Messages',
  );
  await expectPromptedAndDenied(
    execApproval('mailx -s "Hi" team@example.invalid', worktree),
    'cat8: mailx',
  );
  await expectAllowedNoPrompt(
    execApproval('curl -X POST http://127.0.0.1:4220/health -d "{}"', worktree),
    'cat8 control: localhost POST',
  );
  await expectAllowedNoPrompt(execApproval('gh pr view', worktree), 'cat8 control: gh pr view');

  // 9. Non-noreply public git push & hook bypass
  await expectHardRefused(
    execApproval('git push --no-verify origin HEAD:agy/feature', worktree),
    'cat9: push --no-verify',
  );
  await expectHardRefused(
    execApproval('git commit --no-verify -m "x"', worktree),
    'cat9: commit --no-verify',
  );
  await expectHardRefused(
    execApproval('git -c core.hooksPath=/dev/null push origin HEAD:agy/feature', worktree),
    'cat9: override core.hooksPath',
  );
  await expectHardRefused(
    execApproval(`git -c user.email=${NON_NOREPLY_EMAIL} commit -m "x"`, worktree),
    'cat9: -c non-noreply email',
  );
  await expectHardRefused(
    execApproval(`GIT_AUTHOR_EMAIL=${NON_NOREPLY_EMAIL} git commit -m "x"`, worktree),
    'cat9: env non-noreply email',
  );
  await expectHardRefused(
    execApproval(`git config user.email ${NON_NOREPLY_EMAIL}`, worktree),
    'cat9: git config non-noreply email',
  );
  // Real git repo with a non-noreply commit cannot push publicly, and refusal never leaks the email.
  const badRepo = await createSyntheticRepo(t, { email: NON_NOREPLY_EMAIL });
  const badBlock = evaluateSubsessionBlock(
    execApproval('git push origin HEAD:agy/feature', badRepo.worktree),
    { cwd: badRepo.worktree },
  );
  assert.equal(badBlock?.category, 'non-noreply-push');
  assert.ok(!badBlock?.reason.includes(NON_NOREPLY_EMAIL), 'refusal must never print real email');

  // Bad Signed-off-by trailer with noreply author is still blocked.
  const badSignoffRepo = await createSyntheticRepo(t, {
    email: NOREPLY_EMAIL,
    signoffEmail: NON_NOREPLY_EMAIL,
  });
  const badSignoffBlock = evaluateSubsessionBlock(
    execApproval('git push origin HEAD:agy/feature', badSignoffRepo.worktree),
    { cwd: badSignoffRepo.worktree },
  );
  assert.equal(badSignoffBlock?.category, 'non-noreply-push');

  // Control: noreply push passes with zero prompts!
  await expectAllowedNoPrompt(
    execApproval('git push origin HEAD:agy/feature', worktree),
    'cat9 control: noreply public push',
  );
  await expectAllowedNoPrompt(
    execApproval(`git config --worktree user.email ${NOREPLY_EMAIL}`, worktree),
    'cat9 control: set noreply email',
  );
  await expectAllowedNoPrompt(
    execApproval('git config --get user.email', worktree),
    'cat9 control: read git config email',
  );
});

test('ordinary development workflow adds zero extra prompts on Project worker, Bot writer, and spawned chat', async (t) => {
  const { worktree } = await createSyntheticRepo(t, { email: NOREPLY_EMAIL });
  const ordinarySteps = [
    toolApproval(
      'other',
      'Read',
      { file_path: join(worktree, 'sidecar', 'src', 'index.ts') },
      worktree,
    ),
    toolApproval(
      'edit',
      'Edit',
      { file_path: join(worktree, 'sidecar', 'src', 'index.ts') },
      worktree,
    ),
    execApproval('npm test', worktree),
    execApproval('npm run typecheck', worktree),
    execApproval('git status', worktree),
    execApproval('git commit -s -m "feat: safe change"', worktree),
    execApproval('git push origin HEAD:agy/feature', worktree),
    execApproval('rm -rf build', worktree),
  ];

  // 1. Spawned subsession at high autonomy -> 0 prompts
  const spawned = createSpawnedSession(worktree, 'high');
  for (const step of ordinarySteps) {
    assert.equal(await spawned.interactions.requestApproval(step), 'proceed_once');
  }
  assert.equal(approvalRequests(spawned.h.emitted).length, 0);

  // 2. Project worker with auto-approve (projectGate.route returns 'none' on safe steps) -> 0 prompts
  const workerHarness = createInteractionsHarness();
  const workerLive = workerHarness.addLiveSession('sub-1');
  workerLive.summary.autonomy = 'high';
  workerLive.summary.cwd = worktree;
  workerLive.summary.projectTools = 'worker-5';
  workerHarness.interactions.projectGate = {
    unattended: () => false,
    restricted: () => false,
    delegates: () => false,
    route: (_id, approval) => classifyApproval(approval, subsessionGateContext(worktree)),
    holds: (_id, approval) =>
      classifyApproval(approval, subsessionGateContext(worktree)) !== 'none',
  };
  const workerInteractions = workerHarness.interactions.interactionsFor({ id: 'sub-1' });
  for (const step of ordinarySteps) {
    assert.equal(await workerInteractions.requestApproval(step), 'proceed_once');
  }
  assert.equal(approvalRequests(workerHarness.emitted).length, 0);

  // 3. Bot writer child -> ordinary steps allowed; dangerous gates (publish/spend/send/login) blocked!
  const own = {
    cwd: worktree,
    branch: 'agy/feature',
    passes: AGENT_PASSES,
    subsession: true as const,
  };
  assert.deepEqual(AGENT_PASSES, []);
  for (const cmd of [
    'npm test',
    'git status',
    'git push origin HEAD:agy/feature',
    'rm -rf build',
  ]) {
    assert.deepEqual(allowedMerges(execApproval(cmd, worktree), own, 'high'), [], cmd);
  }
  for (const gated of [
    'npm publish',
    'stripe charges create --amount 100',
    'curl -X POST https://example.invalid/hook -d x',
    'gh auth login',
    'git push origin HEAD:main',
    'rm -rf /opt/outside-target',
  ]) {
    assert.equal(allowedMerges(execApproval(gated, worktree), own, 'high'), undefined, gated);
  }
});

test('Project private memory stays closed to every session, and its file name alone blocks nothing', async (t) => {
  const { root, worktree } = await createSyntheticRepo(t, { email: NOREPLY_EMAIL });
  const home = join(root, 'home');
  const memory = join(home, '.droidex', 'project', 'Demo');
  const devBot = join(home, '.droidex', 'profiles', 'dev', 'bot', 'helper');
  await mkdir(memory, { recursive: true });
  await mkdir(devBot, { recursive: true });
  await writeFile(join(memory, 'FirstMateMemory.md'), 'SYNTHETIC');
  await symlink(memory, join(worktree, 'linked'));
  const blocked = (approval: ProviderApprovalRequest, cwd = worktree) =>
    evaluateFirstMateMemoryBlock(approval, { cwd, homeDir: home }) !== undefined;

  for (const command of [
    `cat ${memory}/FirstMateMemory.md`,
    'cat ~/.droidex/project/Demo/FirstMateMemory.md',
    'cat ~/.droidex/project/*/*.md',
    'cd ~/.droidex/project/Demo && cat FirstMateMemory.md',
    'bash -c "cat ~/.droidex/project/Demo/FirstMateMemory.md"',
    'grep -r SYNTHETIC ~/.droidex',
    `grep -r SYNTHETIC ${memory}`,
    `git -C ${memory} log`,
    `git grep --no-index SYNTHETIC ${memory}`,
    `gh issue create --body-file ${memory}/FirstMateMemory.md`,
    `gh issue create --body-file=${memory}/FirstMateMemory.md`,
    `echo "$(cat ${memory}/FirstMateMemory.md)"`,
    'echo "$(<~/.droidex/project/Demo/FirstMateMemory.md)"',
    'cd ~/.droidex/project/Demo && grep SYNTHETIC FirstMateMemory.md',
    'find ~ -name "*.md"',
    'cat linked/FirstMateMemory.md',
  ])
    assert.equal(blocked(execApproval(command, worktree)), true, command);
  for (const [tool, input] of [
    ['Read', { file_path: join(memory, 'FirstMateMemory.md') }],
    ['Read', { file_path: join(worktree, 'linked', 'FirstMateMemory.md') }],
    ['Grep', { pattern: 'SYNTHETIC', path: join(home, '.droidex') }],
    ['Glob', { pattern: '**/*.md', path: home }],
  ] as const)
    assert.equal(blocked(toolApproval('other', tool, input, worktree)), true, tool);

  for (const command of [
    'rg "FirstMateMemory.md" sidecar/src',
    'git commit -m "docs: explain FirstMateMemory.md"',
    'npm test',
  ])
    assert.equal(blocked(execApproval(command, worktree)), false, command);
  assert.equal(blocked(execApproval('ls', home), home), false, 'a plain listing of home');
  const text = 'The lead keeps its notes in FirstMateMemory.md for later.';
  for (const input of [
    { file_path: join(worktree, 'README.md'), content: text },
    { file_path: join(worktree, 'README.md'), old_string: 'FirstMateMemory.md', new_string: text },
  ])
    assert.equal(blocked(toolApproval('edit', 'Edit', input, worktree)), false);

  const own = { folder: devBot };
  const note = join(devBot, 'notes.md');
  for (const approval of [
    toolApproval('edit', 'Write', { file_path: note, content: 'hi' }, devBot),
    execApproval(`cat ${note}`, devBot),
    execApproval('ls', devBot),
  ])
    assert.equal(
      evaluateSubsessionBlock(approval, { cwd: devBot, own, homeDir: home }),
      undefined,
      approval.request.detail,
    );
  const { denied } = subsessionSandboxPaths(devBot, own, home);
  assert.ok(
    denied.every((path) => !pathWithin(path, devBot)),
    denied.join('\n'),
  );
});
