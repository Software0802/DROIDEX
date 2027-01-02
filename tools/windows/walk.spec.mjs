import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';
import { passWelcome, setTheme, settle } from '../linux/app.mjs';
import { clickOnScreen } from './nativeWindowsEvents.cjs';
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

// Keeps hold of the tray the app makes for itself, and of what its menu says.
function watchTray(app) {
  return app.evaluate(({ Tray }) => {
    const { setContextMenu } = Tray.prototype;
    Tray.prototype.setContextMenu = function (menu) {
      globalThis.shownTray = { icon: this, labels: menu.items.map(({ label }) => label) };
      return setContextMenu.call(this, menu);
    };
  });
}

// Opening the menu stands in for the right click on the icon; the rest is the app's own.
async function pickFromTray(app, text, picture) {
  const pid = await app.evaluate(() => process.pid);
  await Promise.all([
    app.evaluate(() => globalThis.shownTray.icon.popUpContextMenu()),
    clickOnScreen(pid, text, picture),
  ]);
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

    await test.step('keep the terminal running while the window is closed, and come back to it', async () => {
      await click('button', 'Settings');
      await click('button', 'Remote');
      const keepRunning = page.getByRole('switch', { name: 'Keep running when the window closes' });
      await expect(keepRunning).toHaveAttribute('aria-checked', 'false');
      await expect(page.getByRole('switch', { name: 'Start DROIDEX at login' })).toBeDisabled();
      const whyNot = page.getByText('Only the installed app can start at login.');
      await expect(whyNot).toBeVisible();
      await watchTray(app);
      await keepRunning.click();
      await expect(keepRunning).toHaveAttribute('aria-checked', 'true');
      for (const theme of ['Light', 'Dark']) {
        await click('button', 'Appearance');
        await click('button', theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme.toLowerCase());
        await click('button', 'Remote');
        await whyNot.scrollIntoViewIfNeeded();
        await settle(page);
        await shot(`3-availability-${theme.toLowerCase()}`);
      }
      await click('button', 'Back to app');

      const isVisible = () =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.isVisible()));
      const { input, screen } = terminal(page);
      const marker = `droidex-while-closed-${process.pid}`;
      await input.pressSequentially(
        `node -e "setTimeout(()=>{console.log(6*7+'-while-closed');require('fs').writeFileSync(require('os').tmpdir()+'/${marker}','')},4000)"`,
      );
      await input.press('Enter');
      const bridge = await page.evaluate(() => window.droidex.bridgeInfo());
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await expect.poll(isVisible).toEqual([false]);
      await expect.poll(() => existsSync(join(tmpdir(), marker)), { timeout: 30_000 }).toBe(true);
      expect(await isVisible()).toEqual([false]);
      // Starting DROIDEX again is how it comes back without the tray.
      execFileSync(await app.evaluate(() => process.execPath), [resolve('electron/main.cjs')], {
        env: { ...process.env, DROIDEX_USER_DATA_DIR: profile },
        timeout: 30_000,
        windowsHide: true,
      });
      await expect.poll(isVisible).toEqual([true]);
      await expect(screen.locator('> div').filter({ hasText: /^42-while-closed\s*$/ })).toHaveCount(1);
      expect(await page.evaluate(() => window.droidex.bridgeInfo())).toEqual(bridge);
      await shot('3-back-from-the-tray');
      await pickFromTray(app, 'Remote settings', testInfo.outputPath('3-tray-menu.png'));
      await expect(keepRunning).toBeVisible();
      await click('button', 'Back to app');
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

test('Windows asks in its own dialog before the tray ends remote access', async () => {
  const testInfo = test.info();
  const app = await electron.launch({
    args: [resolve('electron/main.cjs')],
    env: {
      ...process.env,
      DROIDEX_USER_DATA_DIR: mkdtempSync(join(tmpdir(), 'DROIDEX 托盘走查-')),
      BRIDGE_PORT: '0',
    },
  });
  let isOpen = true;
  app.once('close', () => {
    isOpen = false;
  });
  const pid = await app.evaluate(() => process.pid);
  mkdirSync(testInfo.outputDir, { recursive: true });
  const isVisible = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.isVisible()));
  const quitFromTray = async (answer) => {
    const picture = (name) => testInfo.outputPath(`${answer}-${name}.png`);
    await pickFromTray(app, 'Quit DROIDEX', picture('tray-menu'));
    await clickOnScreen(pid, answer, picture('question'));
  };
  try {
    const page = await app.firstWindow();
    // The window is there before its page, whose arrival would cut off the question below.
    await page.waitForURL(/index\.html/);
    await watchTray(app);
    // Quitting asks about agents instead while the sidecar cannot say that none is working.
    await page.evaluate(() => window.droidex.bridgeInfo());
    await page.evaluate(() => window.droidex.setComputerRemoteEnabled({ enabled: true }));
    await expect.poll(() => app.evaluate(() => globalThis.shownTray?.labels)).toEqual([
      'DROIDEX',
      'Remote host running',
      expect.stringMatching(/ · Signed in to Windows$/),
      '',
      'Open DROIDEX',
      'Remote settings',
      'Quit DROIDEX',
    ]);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await expect.poll(isVisible).toEqual([false]);

    await quitFromTray('Cancel');
    await expect.poll(isVisible).toEqual([true]);
    expect(await page.evaluate(async () => (await window.droidex.getComputerRemoteState()).status)).toBe('listening');

    await quitFromTray('Quit');
    await expect.poll(() => isOpen).toBe(false);
  } finally {
    if (isOpen) process.kill(pid);
  }
});

// Seed only the isolated test profile, before its sidecar starts. The real
// Project service then reads these records and makes the dispatch itself.
const performanceCases = [
  { name: 'nine records', a: [0, 9], b: [7, 10], chosen: 'Walk' },
  { name: 'ten records and twenty points', a: [5, 10], b: [7, 10], chosen: 'Walk B', evidence: '7/10 records versus 5/10' },
  { name: 'nineteen points', a: [50, 100], b: [69, 100], chosen: 'Walk' },
  { name: 'twenty points', a: [50, 100], b: [70, 100], chosen: 'Walk B', evidence: '70/100 records versus 50/100' },
  { name: 'allowance is not room', a: [5, 10], b: [7, 10], limited: true, chosen: 'Walk' },
];

function seedPerformance(profile, repo, sample, scratch) {
  const fixture = join(scratch, 'seed-performance.mjs');
  const service = new URL('../../sidecar/src/projects/ProjectService.ts', import.meta.url).href;
  const library = new URL('../../sidecar/src/library/LibraryService.ts', import.meta.url).href;
  writeFileSync(fixture, `
import { ProjectService } from ${JSON.stringify(service)};
import { LibraryService } from ${JSON.stringify(library)};
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [profile, repo, sampleJson] = process.argv.slice(2);
const sample = JSON.parse(sampleJson);
const root = join(profile, 'projects');
const projects = await ProjectService.open(root, () => {});
const project = await projects.create({ name: 'Windows performance dispatch', goal: 'Windows performance dispatch', cwd: repo, lead: { provider: 'codex', modelId: 'gpt-walk' } });
const routes = {};
const entries = [];
let next = 100;
const at = Date.now() - 10000;
for (const [model, [success, total]] of [['gpt-walk', sample.a], ['gpt-walk-b', sample.b]]) {
  for (let i = 0; i < total; i += 1) {
    const workerId = 'W' + String(next++);
    routes[workerId] = { kind: 'implement', level: 'medium', levelBy: 'lead', levelWhy: 'Synthetic normal work.', model, modelBy: 'level', modelWhy: 'Synthetic route.', others: [], unplaced: 0, at };
    entries.push({ runKey: 'synthetic:' + workerId, lastSettlementKey: 'done:' + workerId, role: 'worker', taskId: 'T1', workerId, taskTitle: 'Synthetic task', workKind: 'implement', difficulty: { scope: null, crossProcess: null, unknown: null, risk: null }, agent: 'codex', model, effort: 'medium', startedAt: at + 1, endedAt: at + 2, waitMs: 0, activeMs: 1, outcome: i < success ? 'success' : 'failed', reworkCount: 0, mistakes: [] });
  }
}
await projects.replace({ ...projects.leadRecord(project.id), dispatch: { routes, stops: [] } });
const lib = new LibraryService(profile);
lib.setMetaKey('model_benchmark:ledger:' + project.id, JSON.stringify({ version: 1, projectId: project.id, projectTitle: 'Windows performance dispatch', updatedAt: at, entries }));
lib.close();
mkdirSync(root, { recursive: true });
writeFileSync(join(root, 'dispatch.json'), JSON.stringify({ own: true, review: false, levels: { premium: [], high: [], medium: ['codex/gpt-walk', 'codex/gpt-walk-b'], low: [] }, seen: ['codex/gpt-walk', 'codex/gpt-walk-b'] }));
await projects.queueWake(project.id, { kind: 'message', text: 'Windows performance dispatch', messageId: 'synthetic-goal' });
`);
  execFileSync(process.execPath, ['--import', pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href, fixture, profile, repo, JSON.stringify(sample)], {
    cwd: resolve('.'),
    env: { ...process.env, HOME: scratch, USERPROFILE: scratch, DROIDEX_USER_DATA_DIR: profile, DROIDEX_DATA_ROOT: join(scratch, 'dedicated') },
    encoding: 'utf8', timeout: 60_000, windowsHide: true,
  });
}

for (const sample of performanceCases) {
  test(`Windows dispatch rationale: ${sample.name}`, async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'DROIDEX performance-'));
    const repo = join(scratch, 'repo');
    const home = join(scratch, 'codex');
    const profile = join(scratch, 'profile');
    const shim = prepareWalkCodex(home, repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'DROIDEX Windows walkthrough');
    git(repo, 'config', 'user.email', 'walkthrough@example.invalid');
    git(repo, 'commit', '--allow-empty', '-m', 'First commit');
    writeFileSync(join(home, 'walk-performance.json'), JSON.stringify(sample));
    seedPerformance(profile, repo, sample, scratch);
    const app = await electron.launch({
      args: [resolve('electron/main.cjs')],
      env: { ...process.env, HOME: scratch, USERPROFILE: scratch, CODEX_PATH: shim, DROIDEX_USER_DATA_DIR: profile, DROIDEX_DATA_ROOT: join(scratch, 'dedicated'), DROIDEX_WINDOWS_CODEX_HOME: home, DROIDEX_WINDOWS_CODEX_OFFLINE: '1', BRIDGE_PORT: '0' },
    });
    try {
      await app.evaluate(({ dialog }) => {
        const show = dialog.showMessageBox.bind(dialog);
        dialog.showMessageBox = (...args) => args.at(-1)?.buttons?.join('|') === 'Cancel|Quit'
          ? Promise.resolve({ response: 1, checkboxChecked: false }) : show(...args);
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(30_000);
      await passWelcome(page);
      await expect.poll(() => recorded(home).some(({ tool, result }) => tool === 'start_agent' && result?.success), { timeout: 90_000 }).toBe(true);
      await page.getByTestId('sidebar-project').filter({ hasText: 'Windows performance dispatch' }).click();
      await page.getByRole('button', { name: 'Project options', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Settings…', exact: true }).click();
      const rationale = page.getByTestId('project-routing-rationale');
      const toggle = rationale.getByText('Routing rationale', { exact: true });
      await toggle.click();
      await toggle.click();
      const dispatch = rationale.locator('li').filter({ hasText: 'Performance worker' }).first();
      await expect(dispatch.getByText(new RegExp(` · ${sample.chosen}$`))).toBeVisible();
      if (sample.evidence) await expect(dispatch.getByText(sample.evidence, { exact: false })).toBeVisible();
      else await expect(dispatch.getByText('completion without rework', { exact: false })).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath('dispatch-rationale.png') });
    } finally {
      await app.close();
    }
  });
}

test('Windows returns from a task design by keyboard', async () => {
  test.setTimeout(300_000);
  const testInfo = test.info();
  const scratch = mkdtempSync(join(tmpdir(), 'DROIDEX basis walkthrough-'));
  const repo = join(scratch, 'repo');
  const home = join(scratch, 'codex');
  const profile = join(scratch, 'profile');
  const shim = prepareWalkCodex(home, repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'DROIDEX Windows walkthrough');
  git(repo, 'config', 'user.email', 'walkthrough@example.invalid');
  git(repo, 'commit', '--allow-empty', '-m', 'First commit');
  const app = await electron.launch({
    args: [resolve('electron/main.cjs')],
    env: {
      ...process.env, CODEX_PATH: shim, DROIDEX_USER_DATA_DIR: profile,
      DROIDEX_WINDOWS_CODEX_HOME: home, DROIDEX_WINDOWS_CODEX_OFFLINE: '1', BRIDGE_PORT: '0',
    },
  });
  await app.evaluate(({ dialog }) => {
    const show = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = (...args) => args.at(-1)?.buttons?.join('|') === 'Cancel|Quit'
      ? Promise.resolve({ response: 1, checkboxChecked: false }) : show(...args);
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  const panel = page.getByTestId('project-panel');
  const row = (id) => panel.locator(`[data-panel-trigger="task:${id}"]`);
  const openTask = async (id) => {
    await expect(row(id)).toBeVisible();
    await row(id).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('project-task-view')).toBeVisible();
  };
  try {
    await expect(page.getByRole('heading', { name: 'Welcome to' })).toBeVisible();
    await passWelcome(page);
    await page.getByRole('button', { name: 'New project', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').first().fill('Windows basis walkthrough');
    await dialog.getByPlaceholder('/path/to/repository').fill(repo);
    await dialog.getByLabel('Goal').fill('Windows basis walkthrough: draw and build a synthetic design.');
    await page.getByRole('button', { name: 'Create project', exact: true }).click();
    await page.getByRole('button', { name: 'Project options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Settings…', exact: true }).click();
    await page.getByRole('switch', { name: 'Unattended mode' }).click();
    await page.keyboard.press('Escape');
    await expect.poll(() => {
      const result = recorded(home).find(({ tool }) => tool === 'canvas_write')?.result;
      if (!result?.success) return null;
      return JSON.parse(result.contentItems[0].text).build?.status;
    }, { timeout: 120_000 }).toBe('ready');

    await openTask('T1');
    await expect(page.getByRole('button', { name: 'Open design', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Open design', exact: true }).click();
    await expect(page.locator('.canvas-frame-name').filter({ hasText: 'Windows Canvas check' }).first()).toBeVisible();
    await page.getByTestId('sidebar-project').filter({ hasText: 'Windows basis walkthrough' }).click();
    await openTask('T1');
    const approve = page.getByRole('button', { name: 'Approve design', exact: true });
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(approve).toHaveCount(0, { timeout: 60_000 });
    await page.keyboard.press('Escape');
    await openTask('T3');
    await expect(page.getByTestId('project-task-basis')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await openTask('T4');
    await expect(page.getByTestId('project-task-basis')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect.poll(() => recorded(home).some(({ tool, result }) =>
      tool === 'start_agent' && result?.success && JSON.stringify(result).includes('T2')),
    { timeout: 90_000 }).toBe(true);

    const failures = [];
    for (const theme of ['Light', 'Dark']) {
      await setTheme(page, theme);
      await openTask('T2');
      const basis = page.getByRole('button', { name: /^Open design / });
      await expect(basis).toBeVisible();
      await basis.focus();
      await settle(page);
      await page.screenshot({ path: testInfo.outputPath(`basis-entry-${theme.toLowerCase()}.png`) });
      await page.keyboard.press('Enter');
      const board = page.getByTestId('canvas-board');
      await expect(board).toBeVisible();
      const prompt = page.getByRole('textbox', { name: 'Prompt' });
      await prompt.focus();
      await page.keyboard.press('Escape');
      await expect(board).toBeVisible();
      const picker = page.getByRole('button', { name: 'Zoom options' });
      await picker.click();
      await expect(page.getByRole('menu', { name: 'Zoom' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu', { name: 'Zoom' })).toHaveCount(0);
      await expect(board).toBeVisible();
      const frame = page.locator('[data-frame-header]').first();
      await frame.focus();
      await page.keyboard.press('Space');
      await expect(frame).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(board).toBeVisible();
      await expect(frame).toHaveAttribute('aria-pressed', 'false');
      await page.keyboard.press('Escape');
      const after = testInfo.outputPath(`basis-return-${theme.toLowerCase()}.png`);
      try {
        await expect(page.getByTestId('project-task-view')).toBeVisible({ timeout: 5_000 });
        await expect(basis).toBeFocused();
        await settle(page);
        await page.screenshot({ path: after });
        await page.keyboard.press('Escape');
      } catch (error) {
        await page.screenshot({ path: after });
        failures.push(`${theme}: ${String(error)}`);
        await page.getByTestId('sidebar-project').filter({ hasText: 'Windows basis walkthrough' }).click();
      }
    }
    expect(failures).toEqual([]);
  } finally {
    await page.screenshot({ path: testInfo.outputPath('basis-last-state.png') }).catch(() => {});
    await app.close();
  }
});

test('a Bot chat and its resume receive only their own memory, and a Bot’s automations say why they do not run', async () => {
  test.setTimeout(300_000);
  const scratch = mkdtempSync(join(tmpdir(), 'DROIDEX-bot-automation-'));
  const repo = join(scratch, 'repo');
  const home = join(scratch, 'codex');
  const profile = join(scratch, 'profile');
  const dedicated = join(scratch, 'dedicated');
  prepareWalkCodex(home, dedicated);
  const shim = prepareWalkCodex(home, repo);
  prepareBotAutomationCodex(home);
  // What the user wrote for their own chats, where their Codex keeps it.
  writeFileSync(join(home, 'AGENTS.md'), 'SYNTHETIC_USER_GUIDANCE\n');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'DROIDEX Windows walkthrough');
  git(repo, 'config', 'user.email', 'walkthrough@example.invalid');
  git(repo, 'commit', '--allow-empty', '-m', 'First commit');

  const botState = join(dedicated, 'bot', 'Bot', '.state');
  const noAutomations =
    'Bots can’t run automations yet. Automations use Droid, and DROIDEX can’t confirm it keeps memory apart between Bots.';
  const daily = {
    id: 'bot-daily',
    prompt: 'SYNTHETIC_AUTOMATION_EXECUTE',
    schedule: { kind: 'daily', time: '09:00' },
    timezone: 'UTC',
    modelId: 'gpt-walk',
    reasoningEffort: 'medium',
    autonomy: 'low',
  };
  const saveAutomation = (folder, automation) =>
    writeFileSync(
      join(folder, 'automations.json'),
      JSON.stringify({ version: 1, automations: [automation], runs: [], proposals: [] }),
    );
  const savedAutomation = (folder) =>
    JSON.parse(readFileSync(join(folder, 'automations.json'), 'utf8')).automations[0];

  const output = [];
  const launch = async () => {
    const app = await electron.launch({
      args: [resolve('electron/main.cjs')],
      env: {
        ...process.env,
        HOME: scratch,
        USERPROFILE: scratch,
        CODEX_PATH: shim,
        DROIDEX_USER_DATA_DIR: profile,
        DROIDEX_DATA_ROOT: dedicated,
        DROIDEX_WINDOWS_CODEX_HOME: home,
        DROIDEX_WINDOWS_CODEX_OFFLINE: '1',
        BRIDGE_PORT: '0',
      },
    });
    for (const stream of [app.process().stdout, app.process().stderr])
      stream.on('data', (chunk) => output.push(chunk));
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox = (...args) =>
        args.at(-1)?.buttons?.join('|') === 'Cancel|Quit'
          ? Promise.resolve({ response: 1, checkboxChecked: false })
          : show(...args);
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30_000);
    return { app, page };
  };
  const successes = (tool) =>
    recorded(home).filter((entry) => entry.tool === tool && entry.result?.success).length;
  const turnWith = (text) => recorded(home).find((entry) => entry.turn && entry.text.includes(text));
  const sendTo = async (page, name, text) => {
    await page.getByRole('textbox', { name: `Message ${name}` }).fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  };
  const shot = (page, name) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

  let { app, page } = await launch();
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  try {
    await passWelcome(page);
    await page.evaluate(() => {
      for (const card of ['bot-welcome', 'bot', 'sign-ins', 'suggestions', 'remote-launch'])
        localStorage.setItem(`droid-sidebar-card-seen:${card}`, '1');
    });
    await page.reload();

    await test.step('a Project lead saves its own memory', async () => {
      await page.getByRole('button', { name: 'New project', exact: true }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('textbox').first().fill('Synthetic isolation project');
      await dialog.getByPlaceholder('/path/to/repository').fill(repo);
      await dialog.getByLabel('Goal').fill('SYNTHETIC_PROJECT_SEED');
      await click('button', 'Create project');
      await expect.poll(() => successes('remember'), { timeout: 60_000 }).toBe(1);
    });

    await test.step('two Bots each save a memory, and one is refused an automation', async () => {
      await page.getByRole('button', { name: /^Bots(?:,|$)/ }).first().click();
      await click('button', 'Skip setup');
      await expect(page.getByRole('textbox', { name: 'Message Bot' })).toBeVisible();
      await click('button', 'New bot');
      const dialog = page.getByRole('dialog');
      await dialog.getByPlaceholder('Support Bot').fill('Synthetic B');
      await dialog
        .getByPlaceholder('What it does, in a sentence or two.')
        .fill('SYNTHETIC_B_ROLE');
      await dialog.getByRole('button', { name: 'Create bot' }).click();
      await expect(page.getByRole('button', { name: 'Skip setup' })).toHaveCount(0);
      await sendTo(page, 'Synthetic B', 'SYNTHETIC_SEED_B');
      await expect.poll(() => successes('memory_save'), { timeout: 60_000 }).toBe(1);
      await page
        .getByRole('region', { name: 'Bots' })
        .getByRole('button', { name: /^Bot(?:\s|$)/ })
        .first()
        .click();
      await sendTo(page, 'Bot', 'SYNTHETIC_SEED_A');
      await expect.poll(() => successes('memory_save'), { timeout: 60_000 }).toBe(2);
      const asked = () => recorded(home).find(({ tool }) => tool === 'automation_create');
      await expect.poll(asked).toBeTruthy();
      expect(asked().result.success).toBe(false);
      expect(JSON.stringify(asked().result)).toContain(noAutomations);
      await shot(page, '1-bots');
    });

    await test.step('the Bot resumes after a restart', async () => {
      await app.close();
      // As an earlier version left them: a Bot's automation, due meanwhile, and one of the user's.
      const owner = JSON.parse(readFileSync(join(botState, 'owner.json'), 'utf8'));
      const saved = { ...daily, botId: owner.id, title: 'Synthetic Bot automation' };
      const users = { ...daily, title: 'Synthetic user automation' };
      saveAutomation(botState, { ...saved, nextRunAt: Date.now() - 60_000 });
      saveAutomation(profile, { ...users, id: 'user-daily', nextRunAt: Date.now() + 3_600_000 });
      ({ app, page } = await launch());
      await page.getByRole('button', { name: /^Bots(?:,|$)/ }).first().click();
      await sendTo(page, 'Bot', 'SYNTHETIC_RESUME_A');
      await expect.poll(() => turnWith('SYNTHETIC_RESUME_A'), { timeout: 60_000 }).toBeTruthy();
      await shot(page, '2-bot-resumed');
    });

    await test.step('the saved automation of a Bot is kept, and its card says why it does not run', async () => {
      const row = (title) => page.getByRole('listitem').filter({ hasText: title });
      const ofBot = row('Synthetic Bot automation');
      const ofUser = row('Synthetic user automation');
      for (const theme of ['Light', 'Dark']) {
        await click('button', 'Settings');
        await click('button', 'Appearance');
        await click('button', theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme.toLowerCase());
        await click('button', 'Back to app');
        await page.getByTestId('automations-nav').click();
        await expect(ofBot).toContainText('Not running');
        await expect(ofBot).toContainText(noAutomations);
        await expect(ofUser).toContainText('Next');
        await expect(ofUser).not.toContainText('Not running');
        await settle(page);
        await shot(page, `3-automations-${theme.toLowerCase()}`);
      }
      expect(savedAutomation(botState)).toMatchObject({ ...daily, enabled: true, nextRunAt: null });

      await ofBot.hover();
      await expect(
        ofBot.getByRole('button', { name: noAutomations, exact: true }),
      ).toBeDisabled();
      await ofBot.getByRole('button', { name: 'Pause schedule' }).click();
      await ofBot.getByRole('button', { name: 'Resume schedule' }).click();
      await expect(page.getByRole('alert').filter({ hasText: noAutomations })).toBeVisible();
      await shot(page, '4-resume-refused');
      expect(savedAutomation(botState)).toMatchObject({ ...daily, enabled: false });
      expect(turnWith(daily.prompt)).toBeUndefined();
    });
  } catch (error) {
    await shot(page, 'failed');
    throw error;
  } finally {
    await app.close();
    writeFileSync(test.info().outputPath('app.log'), Buffer.concat(output));
    const log = join(home, 'walk-codex.jsonl');
    if (existsSync(log)) copyFileSync(log, test.info().outputPath('walk-codex.jsonl'));
  }

  const entries = recorded(home);
  // Codex is given the long form of this path, and the temporary folder may be named in the short one.
  const userHome = realpathSync.native(home);
  const received = Object.fromEntries(
    Object.entries({
      projectLead: 'SYNTHETIC_PROJECT_SEED',
      botB: 'SYNTHETIC_SEED_B',
      botA: 'SYNTHETIC_SEED_A',
      resumedA: 'SYNTHETIC_RESUME_A',
    }).map(([session, text]) => {
      const turn = entries.findIndex((entry) => entry.turn && entry.text.includes(text));
      const open = entries.slice(0, turn).findLast(({ opened }) => opened === entries[turn].turn);
      return [
        session,
        {
          resumed: open.resumed,
          sharesUserHome: open.codexHome === userHome,
          nativeMemory: open.nativeMemory,
          markers: [
            'SYNTHETIC_USER_GUIDANCE',
            'SYNTHETIC_PROJECT_MEMORY',
            'SYNTHETIC_A_MEMORY',
            'SYNTHETIC_B_MEMORY',
            'SYNTHETIC_B_ROLE',
          ].filter((marker) => open.given.includes(marker)),
        },
      ];
    }),
  );
  writeFileSync(
    test.info().outputPath('bot-memory-isolation.json'),
    JSON.stringify(received, null, 2),
  );
  console.log(JSON.stringify(received));
  const own = { sharesUserHome: false, nativeMemory: false };
  // The control: a chat that is no Bot's does read the user's own guidance.
  expect(received.projectLead).toMatchObject({
    sharesUserHome: true,
    markers: ['SYNTHETIC_USER_GUIDANCE'],
  });
  expect(received.botB).toMatchObject({ ...own, resumed: false, markers: ['SYNTHETIC_B_ROLE'] });
  expect(received.botA).toMatchObject({ ...own, resumed: false, markers: [] });
  expect(received.resumedA).toMatchObject({
    ...own,
    resumed: true,
    markers: ['SYNTHETIC_A_MEMORY'],
  });
});
