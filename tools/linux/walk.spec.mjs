// The shortest walkthrough of an installed app: open it, send a message, use the
// terminal. tools/linux/walk.sh starts the app with the fake Codex and quits it.
import path from 'node:path';
import process from 'node:process';
import { chromium, expect, test } from '@playwright/test';

const port = process.env.DROIDEX_WALK_PORT;
const evidence = process.env.EVIDENCE_DIR;

test('the installed app opens, answers a message and runs a terminal', async () => {
  let browser;
  await expect(async () => {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  }).toPass({ timeout: 60_000 });
  const context = browser.contexts()[0];
  const appPage = () => context.pages().find((page) => page.url().includes('index.html'));
  await expect.poll(appPage, { timeout: 30_000 }).toBeTruthy();
  const page = appPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  const shot = (name) => page.screenshot({ path: path.join(evidence, `${name}.png`) });

  // Bot introduces itself over the whole window after a few idle seconds, which
  // would cover the steps below on a slow machine. It is not what they test.
  await page.evaluate(() => localStorage.setItem('droid-sidebar-card-seen:bot-welcome', '1'));
  await page.reload();

  await test.step('first run shows the welcome page and the signed-in Codex', async () => {
    await expect(page.getByRole('heading', { name: 'Welcome to' })).toBeVisible();
    await shot('walk-1-welcome');
    await click('button', 'Get started');
    await expect(page.getByText('Ready · 9.9.9')).toBeVisible();
    await shot('walk-2-agents');
    await click('button', 'Continue');
    await click('button', 'Continue');
    await click('button', 'Not now');
  });

  await test.step('a message in Chinese gets a reply', async () => {
    await page.getByRole('textbox', { name: 'Prompt' }).click();
    await page.keyboard.type('你好，Ubuntu');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Fake Codex received your message.')).toBeVisible();
    // The turn is over once the composer offers voice in place of stopping it.
    await expect(page.getByRole('button', { name: 'Start voice mode' })).toBeVisible();
    await shot('walk-3-reply');
  });

  await test.step('the terminal runs a command', async () => {
    await click('button', 'Toggle utility pane');
    await click('menuitem', 'Terminal');
    const screen = page.locator('.xterm-rows');
    // The shell has printed its prompt once the screen holds any text.
    await expect(screen).toHaveText(/\S/);
    await page.locator('.xterm-helper-textarea').pressSequentially('echo walk-$((40+2))\n');
    await expect(screen).toContainText('walk-42');
    await shot('walk-4-terminal');
    // A focused terminal keeps Ctrl+Q for the shell; walk.sh quits with it.
    await page.getByRole('textbox', { name: 'Prompt' }).click();
  });

  expect(errors).toEqual([]);
  await browser.close();
});
