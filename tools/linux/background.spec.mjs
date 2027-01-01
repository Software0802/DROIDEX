// With the window closed to the top bar, a Bot does what it was scheduled to do
// and an unattended Project is carried through by its lead and worker. The fake
// Codex holds the worker until the window is gone, and writes down when each
// turn came, so what ran while closed is told apart from what ran after.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { dialogInBothThemes, inBothThemes, openApp, passWelcome } from './app.mjs';

const repository = process.env.DROIDEX_WALK_REPOSITORY;
const trayItem = process.env.DROIDEX_WALK_TRAY_ITEM;
const hold = path.join(homedir(), 'walk-hold');
const codexLog = path.join(homedir(), 'walk-codex.jsonl');

const entries = () =>
  existsSync(codexLog)
    ? readFileSync(codexLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
const resolved = () => entries().find((e) => e.tool === 'resolve_task' && e.result.success);
// The turn that delivers it: Bot is also told of the reminder as it is set.
const reminded = () =>
  entries().find((e) => e.turn && /Your reminder \S+ was due [^\n]*walk-reminder/.test(e.text));
const workerStarted = () => entries().find((e) => e.turn && e.text.startsWith('# T1:'));

const visibleWindows = () => {
  try {
    return execFileSync('xdotool', ['search', '--onlyvisible', '--name', 'DROIDEX']).toString();
  } catch {
    return '';
  }
};

test('the Bot and an unattended Project carry on with the window closed', async () => {
  test.setTimeout(900_000);
  rmSync(codexLog, { force: true });
  const app = await openApp();
  const { browser } = app;
  let { page } = app;
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  let due;

  await test.step('set up the welcome page and a folder', async () => {
    await passWelcome(page);
    await page.evaluate((folder) => {
      localStorage.setItem('droid-workspaces', JSON.stringify([folder]));
    }, repository);
    await page.reload();
  });

  await test.step('schedule something for the Bot', async () => {
    await page.getByRole('button', { name: /^Bots/ }).first().click();
    await page.getByRole('button', { name: 'Skip setup' }).click();
    await expect(page.getByRole('textbox', { name: 'Message Bot' })).toBeVisible();
    await page.getByRole('button', { name: 'Bot', exact: true }).last().click();
    await page
      .getByRole('tab', { name: 'Customize' })
      .or(page.getByRole('button', { name: 'Customize', exact: true }))
      .first()
      .click();
    await click('button', 'Schedule something');
    const form = page.getByRole('form', { name: 'Schedule something' });
    await form.getByLabel('What it should do').fill('walk-reminder: say hello');
    await page
      .getByRole('radio', { name: 'Every day' })
      .or(form.getByRole('button', { name: 'Every day' }))
      .first()
      .click();
    // Far enough ahead for the Project to be made and the window closed first.
    const at = await page.evaluate(() => {
      const time = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 180_000);
      const clock = [time.getHours(), time.getMinutes()].map((n) => String(n).padStart(2, '0'));
      return { due: time.getTime(), text: clock.join(':') };
    });
    due = at.due;
    await form.getByLabel('At', { exact: true }).fill(at.text);
    await form.getByRole('button', { name: 'Add' }).click();
    await expect(page.getByRole('button', { name: /^Edit: walk-reminder/ })).toBeVisible();
    await inBothThemes(page, 'bg-1-bot-scheduled');
  });

  await test.step('start an unattended Project whose worker waits', async () => {
    writeFileSync(hold, '');
    const newProject = () =>
      page.getByRole('button', { name: 'New project', exact: true }).first().click();
    await dialogInBothThemes(page, 'bg-2-new-project', newProject);
    await newProject();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').first().fill('Walk project');
    await dialog.getByPlaceholder('/path/to/repository').fill(repository);
    await dialog.getByLabel('Goal').fill('Write the walkthrough note.');
    await click('button', 'Create project');
    const settings = async () => {
      await click('button', 'Project options');
      await click('menuitem', 'Settings…');
    };
    await settings();
    await page.getByRole('switch', { name: 'Unattended mode' }).click();
    await expect(page.getByRole('switch', { name: 'Unattended mode' })).toBeChecked();
    await page.keyboard.press('Escape');
    await dialogInBothThemes(page, 'bg-3-unattended', settings);
    await expect.poll(workerStarted, { timeout: 60_000 }).toBeTruthy();
    await inBothThemes(page, 'bg-4-project-working');
    expect(resolved()).toBeUndefined();
  });

  let closedAt;
  await test.step('close the window, and let both run to the end', async () => {
    const closed = page.waitForEvent('close');
    execFileSync('bash', [
      '-c',
      'xdotool windowfocus --sync "$(xdotool search --onlyvisible --name DROIDEX | head -1)" && xdotool key --clearmodifiers ctrl+shift+w',
    ]);
    await closed;
    await expect.poll(visibleWindows).toBe('');
    closedAt = Date.now();
    expect(closedAt, 'the reminder came due before the window closed').toBeLessThan(due);
    rmSync(hold);
    await expect.poll(resolved, { timeout: 120_000 }).toBeTruthy();
    await expect.poll(reminded, { timeout: 420_000, intervals: [2000] }).toBeTruthy();
    expect(visibleWindows()).toBe('');
    expect(resolved().time).toBeGreaterThan(closedAt);
    expect(reminded().time).toBeGreaterThan(closedAt);
    writeFileSync(
      path.join(process.env.EVIDENCE_DIR, 'bg-closed-window.txt'),
      [
        `window closed ${new Date(closedAt).toISOString()}`,
        `task resolved ${new Date(resolved().time).toISOString()}`,
        `reminder due  ${new Date(due).toISOString()}`,
        `reminder ran  ${new Date(reminded().time).toISOString()}`,
        '',
      ].join('\n'),
    );
  });

  await test.step('reopen and see both results', async () => {
    execFileSync('python3', [
      path.join(import.meta.dirname, 'tray-host.py'),
      trayItem,
      'click',
      'Open DROIDEX Dev',
    ]);
    const reopened = () =>
      browser
        .contexts()[0]
        .pages()
        .find((candidate) => candidate.url().includes('index.html'));
    await expect.poll(reopened, { timeout: 30_000 }).toBeTruthy();
    page = reopened();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByTestId('sidebar-project').filter({ hasText: 'Walk project' }).click();
    await expect(page.getByText('Write the walkthrough note').first()).toBeVisible();
    await inBothThemes(page, 'bg-5-project-done');
    await page.getByRole('button', { name: /^Open Write the walkthrough note/ }).last().click();
    await inBothThemes(page, 'bg-6-project-task');
    await dialogInBothThemes(page, 'bg-6-project-after-unattended', async () => {
      await click('button', 'Project options');
      await click('menuitem', 'Settings…');
    });
    await page.getByRole('button', { name: /^Bots/ }).first().click();
    await expect(page.getByText('Fake Codex received your message.').first()).toBeVisible();
    await inBothThemes(page, 'bg-7-bot-after');
    for (const [name, nav] of [
      ['pull-requests', 'Pull requests'],
      ['automations', 'Automations'],
      ['library', 'Library'],
    ]) {
      await click('button', nav);
      await inBothThemes(page, `bg-8-${name}`);
    }
  });

  expect(errors).toEqual([]);
  await browser.close();
});
