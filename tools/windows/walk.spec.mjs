import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { passWelcome, setTheme, settle } from '../linux/app.mjs';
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

test('a Project member sign-in request explains the step and stops on denial', async () => {
  const testInfo = test.info();
  const scratch = mkdtempSync(join(tmpdir(), 'DROIDEX 登录走查-'));
  const repo = join(scratch, '开发仓库');
  const home = join(scratch, 'Codex 工具');
  const profile = join(scratch, '桌面资料');
  const shim = prepareWalkCodex(home, repo);
  const env = { ...process.env, USERPROFILE: home, PATH: `${repo};${process.env.PATH}` };
  writeFileSync(join(repo, 'gh.cmd'), [
    '@echo off',
    'if "%1"=="probe" (echo probe>"%USERPROFILE%\\gh-probe" & exit /b 0)',
    'echo invoked>"%USERPROFILE%\\gh-sign-in-invoked"',
    'exit /b 91',
    '',
  ].join('\r\n'));
  execFileSync(process.env.ComSpec, ['/d', '/c', 'gh probe'], { cwd: repo, env, windowsHide: true });
  expect(existsSync(join(home, 'gh-probe'))).toBe(true);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'DROIDEX Windows walkthrough');
  git(repo, 'config', 'user.email', 'walkthrough@example.invalid');
  git(repo, 'add', 'gh.cmd');
  git(repo, 'commit', '-m', 'Synthetic fixture');
  const app = await electron.launch({
    args: [resolve('electron/main.cjs')],
    env: {
      ...env,
      CODEX_PATH: shim,
      DROIDEX_USER_DATA_DIR: profile,
      DROIDEX_WINDOWS_CODEX_HOME: home,
      DROIDEX_WINDOWS_CODEX_OFFLINE: '1',
      BRIDGE_PORT: '0',
    },
  });
  try {
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox = (...args) =>
        args.at(-1)?.buttons?.join('|') === 'Cancel|Quit'
          ? Promise.resolve({ response: 1, checkboxChecked: false })
          : show(...args);
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await passWelcome(page);
    await page.evaluate(() => {
      for (const card of ['bot-welcome', 'bot', 'sign-ins', 'suggestions', 'remote-launch'])
        localStorage.setItem(`droid-sidebar-card-seen:${card}`, '1');
    });
    await page.getByRole('button', { name: 'New project', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').first().fill('Windows sign-in approval walkthrough');
    await dialog.getByPlaceholder('/path/to/repository').fill(repo);
    await dialog.getByLabel('Goal').fill('Windows sign-in approval walkthrough. Check the synthetic approval.');
    await page.getByRole('button', { name: 'Create project', exact: true }).click();
    await page.getByRole('button', { name: 'Project options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Settings…', exact: true }).click();
    await page.getByRole('switch', { name: 'Unattended mode' }).click();
    await page.keyboard.press('Escape');
    const card = page.getByTestId('project-prompt');
    await expect(card).toContainText('Wants to sign in to an account, which only you can allow.', { timeout: 60000 });
    await expect(card).toContainText('gh auth login');
    await expect.poll(() => recorded(home).some(({ signInRequest }) => signInRequest === 'gh auth login')).toBe(true);
    for (const theme of ['Light', 'Dark']) {
      await setTheme(page, theme);
      await expect(card).toBeVisible();
      await expect(card).toContainText('Wants to sign in to an account, which only you can allow.');
      await expect(card).toContainText('gh auth login');
      await settle(page);
      await page.screenshot({ path: testInfo.outputPath(`sign-in-${theme.toLowerCase()}.png`) });
    }
    expect(existsSync(join(home, 'gh-sign-in-invoked'))).toBe(false);
    await card.getByRole('button', { name: 'Deny', exact: true }).click();
    await expect.poll(() => recorded(home).find(({ tool }) => tool === 'windows-sign-in')?.result?.decision).toBe('decline');
    expect(existsSync(join(home, 'gh-sign-in-invoked'))).toBe(false);
    writeFileSync(testInfo.outputPath('sign-in-result.json'), JSON.stringify({
      requested: recorded(home).some(({ signInRequest }) => signInRequest === 'gh auth login'),
      decision: recorded(home).find(({ tool }) => tool === 'windows-sign-in')?.result?.decision,
      sentinelProbe: existsSync(join(home, 'gh-probe')),
      sentinelInvoked: existsSync(join(home, 'gh-sign-in-invoked')),
    }, null, 2));
  } finally {
    await app.close();
  }
});
