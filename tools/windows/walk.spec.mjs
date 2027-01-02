import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';
import { passWelcome } from '../linux/app.mjs';
import { prepareWalkCodex } from './walk-codex.mjs';

const project = 'Windows Project walkthrough';
const task = 'Write the walkthrough note';
const approvalPrompt = 'Request the Windows walkthrough approval.';

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
}

function recorded(home, file = 'walk-codex.jsonl') {
  const log = join(home, file);
  return existsSync(log)
    ? readFileSync(log, 'utf8').split('\n').slice(0, -1).filter(Boolean).map((line) => JSON.parse(line))
    : [];
}

function terminal(page) {
  return { input: page.locator('.xterm-helper-textarea'), screen: page.locator('.xterm-rows') };
}

test('Windows opens, edits, commits and reopens a real Project', async () => {
  const testInfo = test.info();
  const scratch = mkdtempSync(join(tmpdir(), 'DROIDEX 桌面走查-'));
  const repo = join(scratch, '开发仓库');
  const home = join(scratch, 'Codex 工具');
  const profile = join(scratch, '桌面资料');
  const shim = prepareWalkCodex(home, repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'DROIDEX Windows walkthrough');
  git(repo, 'config', 'user.email', 'walkthrough@example.invalid');
  git(repo, 'commit', '--allow-empty', '-m', 'First commit');

  const launch = async () => {
    const instance = await electron.launch({
      args: [resolve('electron/main.cjs')],
      env: {
        ...process.env,
        CODEX_PATH: shim,
        DROIDEX_USER_DATA_DIR: profile,
        DROIDEX_WINDOWS_CODEX_HOME: home,
        DROIDEX_WINDOWS_CODEX_OFFLINE: '1',
        BRIDGE_PORT: '0',
      },
    });
    await instance.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox = (...args) => {
        const buttons = args.at(-1)?.buttons;
        if (buttons?.join('|') === 'Cancel|Quit') {
          return Promise.resolve({ response: 1, checkboxChecked: false });
        }
        return show(...args);
      };
    });
    return instance;
  };
  let app = await launch();
  let page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  let worker;
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  const shot = (name) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  const prompt = async (text) => {
    await page.getByRole('textbox', { name: 'Prompt' }).click();
    await page.keyboard.type(text);
    await click('button', 'Send prompt');
  };
  try {
    await test.step('open the desktop and chat in Chinese through an npm-style CMD launcher', async () => {
      await expect(page.getByRole('heading', { name: 'Welcome to' })).toBeVisible();
      await passWelcome(page);
      await page.evaluate((folder) => {
        localStorage.setItem('droid-workspaces', JSON.stringify([folder]));
        for (const card of ['bot-welcome', 'bot', 'sign-ins', 'suggestions', 'remote-launch'])
          localStorage.setItem(`droid-sidebar-card-seen:${card}`, '1');
      }, repo);
      await page.reload();
      await click('button', 'New chat in 开发仓库');
      await prompt('你好，Windows');
      await expect(page.getByText('Fake Codex received your message.')).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => recorded(home).some(({ text }) => text?.includes('你好，Windows'))).toBe(true);
      await expect(page.getByRole('button', { name: 'Start voice mode' })).toBeVisible();
      await shot('1-chat');
    });

    await test.step('deny a command approval through the chat', async () => {
      await prompt(approvalPrompt);
      await expect.poll(() => recorded(home).some(({ text }) => text?.includes(approvalPrompt))).toBe(true);
      const request = page.getByRole('group', { name: 'Codex wants to run a command' });
      await expect(request.getByText('Windows walkthrough approval', { exact: true })).toBeVisible();
      await shot('2-approval');
      await request.getByRole('button', { name: /^Deny\b/ }).click();
      await expect.poll(() => recorded(home).find(({ tool }) => tool === 'windows-approval')?.result?.decision).toBe('decline');
    });

    await test.step('interrupt a real command in the desktop terminal', async () => {
      await click('button', 'Toggle utility pane');
      await click('menuitem', 'Terminal');
      const { input, screen } = terminal(page);
      await expect(screen).toHaveText(/\S/);
      await input.pressSequentially('node -e "console.log(\'waiting-for-cancel\'); setTimeout(()=>{}, 120000)"');
      await input.press('Enter');
      await expect(screen.locator('> div').filter({ hasText: /^waiting-for-cancel\s*$/ })).toHaveCount(1);
      await input.press('Control+C');
      await input.pressSequentially('echo after-cancel');
      await input.press('Enter');
      await expect(screen.locator('> div').filter({ hasText: /^after-cancel\s*$/ })).toHaveCount(1);
      await shot('3-terminal-interrupt');
    });

    await test.step('create a Project and let its worker write in its branch', async () => {
      await page.getByRole('button', { name: 'New project', exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('textbox').first().fill(project);
      await dialog.getByPlaceholder('/path/to/repository').fill(repo);
      await dialog.getByLabel('Goal').fill(`${project}. Write the walkthrough note using the Codex Walk model.`);
      await click('button', 'Create project');
      await click('button', 'Project options');
      await click('menuitem', 'Settings…');
      await page.getByRole('switch', { name: 'Unattended mode' }).click();
      await page.keyboard.press('Escape');
      await shot('4-project-open');
      await expect.poll(() => recorded(home).find(({ checked }) => checked)?.windowsWorktree, { timeout: 60_000 }).toBeTruthy();
      worker = recorded(home).find(({ checked }) => checked).windowsWorktree;
      expect(readFileSync(join(worker, 'walkthrough.mjs'), 'utf8')).toContain('已验收');
      expect(git(repo, 'worktree', 'list', '--porcelain')).toContain('branch refs/heads/integration/windows-project-walkthrough');
      const branch = git(worker, 'branch', '--show-current').trim();
      expect(branch).toBeTruthy();
      expect(git(worker, 'rev-parse', 'HEAD').trim()).toBe(git(repo, 'rev-parse', 'HEAD').trim());
      await shot('4-project-worktree');
    });

    await test.step('commit the worker change through the desktop Git bridge', async () => {
      expect(git(worker, 'status', '--porcelain').trim()).toBe('?? walkthrough.mjs');
      const result = await page.evaluate((dir) =>
        window.droidex.gitCommit(dir, { message: 'Windows walkthrough' }), worker);
      expect(result).toMatchObject({ ok: true });
      expect(git(worker, 'log', '-1', '--format=%s').trim()).toBe('Windows walkthrough');
      expect(git(worker, 'status', '--porcelain')).toBe('');
      await expect.poll(() => recorded(home).find(({ tool }) => tool === 'report')?.result?.success).toBe(true);
      await shot('5-commit');
    });

    await test.step('reopen the app and clean the saved worktree without losing the commit', async () => {
      const branch = git(worker, 'branch', '--show-current').trim();
      await app.close();
      app = await launch();
      page = await app.firstWindow();
      page.setDefaultTimeout(20_000);
      await page.getByTestId('sidebar-project').filter({ hasText: project }).click();
      await expect(page.getByText(task).first()).toBeVisible();
      await expect(page.getByText('Finish setting up Droid to start running agents.')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Autonomy: Auto-accept edits' })).toBeVisible();
      const result = await page.evaluate(async ({ repo, worker }) =>
        window.droidex.gitRemoveWorktree(repo, { path: worker }), { repo, worker });
      expect(result).toMatchObject({ ok: true });
      expect(existsSync(worker)).toBe(false);
      expect(git(repo, 'log', '-1', '--format=%s', branch).trim()).toBe('Windows walkthrough');
      await shot('6-project-reopened');
    });
  } finally {
    writeFileSync(testInfo.outputPath('fake-codex-activity.json'), JSON.stringify(
      recorded(home).map(({ text, completed, checked, tool, result, workerCheckError }) => ({
        receivedApprovalPrompt: text?.includes(approvalPrompt),
        receivedProjectGoal: text?.includes(project),
        receivedLeadWake: text?.includes('The user sent a message (wake '),
        turnCompleted: completed !== undefined,
        checked,
        workerCheckError,
        tool,
        decision: tool === 'windows-approval' ? result?.decision : undefined,
        projectToolSuccess: result?.success,
        projectToolError: result?.success === false
          ? result.contentItems?.find(({ type }) => type === 'inputText')?.text?.slice(0, 400)
          : undefined,
      })), null, 2,
    ));
    await app.close();
  }
});

const takeoverProject = 'Project allowance takeover';
const takeoverReport = 'I continued the uncommitted draft in the same checkout.';

// This program is written to the takeover test's scratch directory and run as
// the second harness. Its only network connection is to the Project MCP server
// supplied by the real sidecar for this worker.
async function fakeGrok({ logPath, scenario, clientUrl, transportUrl, report }) {
  const { appendFileSync } = await import('node:fs');
  const { createInterface } = await import('node:readline');
  const log = (entry) => appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
  const [command, mode] = process.argv.slice(2);
  log({ command, mode });
  if (command === '--version') {
    console.log('grok 1.0.45');
    return;
  }
  if (command === 'usage' && mode === '--json') {
    const usedPercent = 70;
    log({ allowance: usedPercent });
    console.log(JSON.stringify({
      status: 'ok',
      usedPercent,
      period: 'five_hour',
      resetsAt: new Date(scenario.resetsAt * 1000).toISOString(),
    }));
    return;
  }
  if (command !== 'agent' || mode !== 'stdio') throw new Error('Expected a synthetic Grok command.');

  const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const idForSession = `walk-grok-${process.pid}`;
  const configOptions = [{
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'grok-4.7',
    options: [{ value: 'grok-4.7', name: 'Grok 4.7' }],
  }];
  let checkout;
  let projectServer;
  let permission;

  async function takeOver(prompt) {
    const text = prompt.map((block) => block.text ?? '').join('\n');
    if (
      !projectServer ||
      !text.includes('You are continuing T1 from another agent.') ||
      !text.includes(scenario.handoff)
    ) {
      throw new Error('The fixture expected a Project takeover prompt.');
    }
    const url = new URL(projectServer.url);
    if (projectServer.type !== 'http' || url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
      throw new Error('The fixture only calls the supplied loopback MCP server.');
    log({ takeoverPrompt: idForSession, checkout });

    const input = { status: 'blocked', message: report, summary: report };
    const update = (body) => send({
      method: 'session/update',
      params: { sessionId: idForSession, update: body },
    });
    const toolCall = {
      toolCallId: 'takeover-report',
      title: 'use_tool',
      kind: 'other',
      status: 'pending',
      rawInput: { tool_name: `${projectServer.name}__report`, tool_input: input },
      _meta: { 'x.ai/tool': { name: 'use_tool' } },
    };
    update({ sessionUpdate: 'tool_call', ...toolCall });
    const outcome = await new Promise((resolvePermission) => {
      permission = resolvePermission;
      send({
        id: 'report-permission',
        method: 'session/request_permission',
        params: {
          sessionId: idForSession,
          toolCall,
          options: [
            { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' },
          ],
        },
      });
    });
    if (outcome?.outcome !== 'selected' || outcome.optionId !== 'allow_once')
      throw new Error('The takeover report was not allowed.');

    const { Client } = await import(clientUrl);
    const { StreamableHTTPClientTransport } = await import(transportUrl);
    const client = new Client({ name: 'synthetic-grok', version: '1.0.0' });
    const headers = Object.fromEntries(projectServer.headers.map(({ name, value }) => [name, value]));
    try {
      await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
      const result = await client.callTool({ name: 'report', arguments: input });
      const content = result.content[0]?.text;
      const success = result.isError !== true && JSON.parse(content).sent === true;
      log({ reported: idForSession, success, content });
      if (!success) throw new Error('The real Project tools rejected the takeover report.');
      update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'completed' });
    } finally {
      await client.close();
    }
    return { stopReason: 'end_turn', usage: { totalTokens: 30, inputTokens: 20, outputTokens: 10 } };
  }

  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params, result } = JSON.parse(line);
    if (!method && id === 'report-permission') {
      permission?.(result?.outcome);
      return;
    }
    if (id === undefined) return;
    switch (method) {
      case 'initialize':
        send({
          id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'Synthetic Grok', version: '1.0.45' },
            authMethods: [],
            agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
          },
        });
        break;
      case 'session/new':
        checkout = params.cwd;
        projectServer = params.mcpServers.find(({ name }) => name.startsWith('droidex-project-'));
        if (projectServer) log({ takeoverOpened: idForSession, checkout });
        send({ id, result: { sessionId: idForSession, configOptions } });
        break;
      case 'session/set_config_option':
        send({ id, result: { configOptions } });
        break;
      case 'session/close':
        send({ id, result: {} });
        break;
      case 'session/prompt':
        void takeOver(params.prompt).then(
          (reply) => send({ id, result: reply }),
          (error) => {
            log({ takeoverError: error.message });
            send({ id, error: { code: -32000, message: error.message } });
          },
        );
        break;
      default:
        send({ id, error: { code: -32601, message: `Unexpected fixture method ${method}` } });
    }
  });
}

function prepareWalkGrok(home, scenario) {
  mkdirSync(home, { recursive: true });
  const fromSidecar = createRequire(resolve('sidecar/package.json'));
  const clientModule = (name) =>
    pathToFileURL(fromSidecar.resolve(`@modelcontextprotocol/sdk/client/${name}.js`)).href;
  const config = {
    logPath: join(home, 'walk-grok.jsonl'),
    scenario,
    clientUrl: clientModule('index'),
    transportUrl: clientModule('streamableHttp'),
    report: takeoverReport,
  };
  writeFileSync(join(home, 'grok.mjs'), `await (${fakeGrok.toString()})(${JSON.stringify(config)});\n`);
  const shim = join(home, 'Grok.CMD');
  writeFileSync(shim, `@echo off\r\n"${process.execPath}" "%~dp0grok.mjs" "%~1" "%~2"\r\n`);
  return shim;
}

test('Windows Project replaces a spent worker once and keeps its uncommitted draft', async () => {
  const testInfo = test.info();
  const scratch = mkdtempSync(join(tmpdir(), 'droidex-allowance-walk-'));
  const repo = join(scratch, 'workspace');
  const home = join(scratch, 'home');
  const codexHome = join(scratch, 'codex');
  const grokHome = join(scratch, 'grok');
  const scenario = {
    task: 'Preserve the allowance draft',
    file: 'allowance-draft.txt',
    draft: 'Uncommitted work from Codex.\n',
    handoff: 'The draft is ready in the checkout and still uncommitted.',
    resetsAt: Math.floor(Date.now() / 1000) + 7200,
  };
  const codex = prepareWalkCodex(codexHome, repo);
  const grok = prepareWalkGrok(grokHome, scenario);
  writeFileSync(join(codexHome, 'walk-allowance.json'), JSON.stringify(scenario));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'DROIDEX allowance walkthrough');
  git(repo, 'config', 'user.email', 'walkthrough@example.invalid');
  git(repo, 'commit', '--allow-empty', '-m', 'Initial checkout');
  mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true });
  mkdirSync(join(home, 'AppData', 'Local'), { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    DROIDEX_USER_DATA_DIR: join(scratch, 'profile'),
    DROIDEX_WINDOWS_CODEX_HOME: codexHome,
    DROIDEX_WINDOWS_CODEX_OFFLINE: '1',
    CODEX_PATH: codex,
    GROK_PATH: grok,
    BRIDGE_PORT: '0',
  };
  for (const key of [
    'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'FACTORY_API_KEY',
    'GH_TOKEN', 'GITHUB_TOKEN', 'GROK_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY',
  ])
    delete env[key];

  const app = await electron.launch({ args: [resolve('electron/main.cjs')], env });
  const oldLog = () => recorded(codexHome);
  const nextLog = () => recorded(grokHome, 'walk-grok.jsonl');
  try {
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox = (...args) =>
        args.at(-1)?.buttons?.join('|') === 'Cancel|Quit'
          ? Promise.resolve({ response: 1, checkboxChecked: false })
          : show(...args);
    });
    const page = await app.firstWindow();
    await passWelcome(page);
    await page.getByRole('button', { name: 'New project', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New project', exact: true });
    await dialog.getByRole('textbox').first().fill(takeoverProject);
    await dialog.getByPlaceholder('/path/to/repository').fill(repo);
    await dialog.getByLabel('Goal').fill('Keep the draft if a worker runs out of allowance.');
    await dialog.getByText('Lead', { exact: true }).locator('..').getByRole('button').click();
    const picker = page.getByRole('dialog', { name: 'Lead model' });
    await expect(picker.getByRole('radio', { name: /^Grok\b/ })).toBeEnabled();
    await picker.getByRole('radio', { name: /^Codex\b/ }).click();
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Create project', exact: true }).click();

    await expect.poll(() => oldLog().find(({ takeoverWorktree }) => takeoverWorktree), { timeout: 60_000 }).toBeTruthy();
    const { takeoverWorktree: checkout, takeoverThread } = oldLog().find(({ takeoverWorktree }) => takeoverWorktree);
    const branch = git(checkout, 'branch', '--show-current').trim();
    expect(branch).toBeTruthy();
    expect(git(checkout, 'status', '--porcelain').trim()).toBe(`?? ${scenario.file}`);
    expect(oldLog().some(({ allowance }) => allowance === 1)).toBe(true);
    await expect.poll(() => nextLog().some(({ allowance }) => allowance === 70)).toBe(true);
    expect(nextLog().filter(({ takeoverOpened }) => takeoverOpened)).toHaveLength(0);
    writeFileSync(join(codexHome, 'walk-allowance-spent'), '');

    await expect.poll(() => nextLog().filter(({ reported }) => reported), { timeout: 60_000 })
      .toEqual([expect.objectContaining({ success: true })]);
    expect(oldLog().filter(({ allowanceExhausted }) => allowanceExhausted))
      .toEqual([expect.objectContaining({ allowanceExhausted: takeoverThread })]);
    expect(nextLog().filter(({ takeoverOpened }) => takeoverOpened))
      .toEqual([expect.objectContaining({ checkout })]);
    expect(nextLog().filter(({ takeoverPrompt }) => takeoverPrompt))
      .toEqual([expect.objectContaining({ checkout })]);
    expect(git(checkout, 'branch', '--show-current').trim()).toBe(branch);
    expect(git(checkout, 'status', '--porcelain').trim()).toBe(`?? ${scenario.file}`);
    expect(readFileSync(join(checkout, scenario.file), 'utf8')).toBe(scenario.draft);

    await page.getByRole('button', { name: new RegExp(`^Open ${scenario.task},`, 'i') }).click();
    const task = page.getByTestId('project-task-view');
    await expect(task.getByText('T1 blocked', { exact: true })).toBeVisible();
    await expect(task.getByRole('button', { name: `Open ${scenario.task}`, exact: true })).toHaveCount(1);
  } finally {
    try {
      writeFileSync(testInfo.outputPath('allowance-takeover-activity.json'), JSON.stringify({
        codex: oldLog().filter(({ allowance, takeoverWorktree, allowanceExhausted }) =>
          allowance !== undefined || takeoverWorktree || allowanceExhausted),
        grok: nextLog(),
      }, null, 2));
    } finally {
      await app.close();
    }
  }
});
