import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { passWelcome } from '../linux/app.mjs';
import { prepareWalkCodex } from './walk-codex.mjs';
import { prepareBotAutomationCodex } from './bot-automation-codex.mjs';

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

function recorded(home) {
  const log = join(home, 'walk-codex.jsonl');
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

test('a scheduled Bot automation receives only its own memory', async () => {
  test.setTimeout(300_000);
  const testInfo = test.info();
  const scratch = mkdtempSync(join(tmpdir(), 'DROIDEX-bot-automation-'));
  const repo = join(scratch, 'repo');
  const home = join(scratch, 'codex');
  const profile = join(scratch, 'profile');
  const appData = join(scratch, 'appdata');
  const localAppData = join(scratch, 'local-appdata');
  mkdirSync(appData);
  mkdirSync(localAppData);
  const shim = prepareWalkCodex(home, repo);
  prepareBotAutomationCodex(home);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Synthetic walkthrough');
  git(repo, 'config', 'user.email', 'walkthrough@example.invalid');
  git(repo, 'commit', '--allow-empty', '-m', 'Initial synthetic repository');

  const app = await electron.launch({
    args: [resolve('electron/main.cjs')],
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: appData,
      LOCALAPPDATA: localAppData,
      CODEX_HOME: join(home, 'synthetic-user'),
      CODEX_PATH: shim,
      DROIDEX_USER_DATA_DIR: profile,
      DROIDEX_WINDOWS_CODEX_HOME: home,
      DROIDEX_WINDOWS_CODEX_OFFLINE: '1',
      BRIDGE_PORT: '0',
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  const successful = (tool) => recorded(home).some((entry) => entry.tool === tool && entry.result?.success);
  try {
    await passWelcome(page);
    await page.evaluate(() => {
      for (const card of ['bot-welcome', 'bot', 'sign-ins', 'suggestions', 'remote-launch'])
        localStorage.setItem(`droid-sidebar-card-seen:${card}`, '1');
    });
    await page.reload();

    await page.getByRole('button', { name: 'New project', exact: true }).first().click();
    const projectDialog = page.getByRole('dialog');
    await projectDialog.getByRole('textbox').first().fill('Synthetic isolation project');
    await projectDialog.getByPlaceholder('/path/to/repository').fill(repo);
    await projectDialog.getByLabel('Goal').fill('SYNTHETIC_PROJECT_SEED');
    await click('button', 'Create project');
    await expect.poll(() => successful('remember'), { timeout: 60_000 }).toBe(true);

    await page.getByRole('button', { name: /^Bots(?:,|$)/ }).click();
    await click('button', 'Skip setup');
    await click('button', 'New bot');
    const botDialog = page.getByRole('dialog', { name: 'New bot' });
    await botDialog.getByPlaceholder('Support Bot').fill('Synthetic B');
    await botDialog.getByPlaceholder('What it does, in a sentence or two.').fill('Synthetic B role');
    await botDialog.getByRole('button', { name: 'Create bot' }).click();
    await click('button', 'Skip setup');
    const send = async (name, text) => {
      await page.getByRole('textbox', { name: `Message ${name}` }).fill(text);
      await click('button', 'Send');
    };
    await send('Synthetic B', 'SYNTHETIC_SEED_B');
    await expect.poll(() => successful('memory_save')).toBe(true);
    await page.getByRole('region', { name: 'Bots' }).getByRole('button', { name: /^Bot(?:\s|$)/ }).first().click();
    await send('Bot', 'SYNTHETIC_SEED_A');
    await expect.poll(() => recorded(home).filter((entry) => entry.tool === 'memory_save' && entry.result?.success).length).toBe(2);
    await expect.poll(() => successful('automation_create')).toBe(true);

    await page.getByTestId('automations-nav').click();
    await expect(page.getByText('Synthetic Bot automation', { exact: true })).toBeVisible();
    await expect.poll(() => recorded(home).find((entry) => entry.text?.includes('SYNTHETIC_AUTOMATION_EXECUTE')), {
      timeout: 100_000,
    }).toBeTruthy();
    const entries = recorded(home);
    const turn = entries.find((entry) => entry.text?.includes('SYNTHETIC_AUTOMATION_EXECUTE'));
    const opened = entries.find((entry) => entry.threadId === turn.turn && entry.botAutomationOpen);
    expect(opened?.botAutomationOpen).toContain('SYNTHETIC_A_MEMORY');
    expect(opened?.botAutomationOpen).not.toContain('SYNTHETIC_B_MEMORY');
    expect(opened?.botAutomationOpen).not.toContain('SYNTHETIC_PROJECT_MEMORY');
    writeFileSync(testInfo.outputPath('bot-automation-result.json'), JSON.stringify({
      projectMemorySaved: true,
      otherBotMemorySaved: true,
      automationCreated: true,
      scheduledTurnObserved: true,
      ownMemoryPresent: true,
      otherBotMemoryPresent: false,
      projectMemoryPresent: false,
    }, null, 2));
  } finally {
    await app.close();
  }
});
