// The shortest walkthrough of an installed app: open it, send a message, use the
// terminal. tools/linux/walk.sh starts the app with the fake Codex and quits it.
import path from 'node:path';
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { openApp } from './app.mjs';

const repository = process.env.DROIDEX_WALK_REPOSITORY;

test('the installed app opens, answers a message and runs a terminal', async () => {
  const { browser, page, click, shot } = await openApp();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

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

  await test.step('a chat in a new worktree opens and gets a reply', async () => {
    await page.evaluate((folder) => {
      localStorage.setItem('droid-workspaces', JSON.stringify([folder]));
    }, repository);
    await page.reload();
    await click('button', `New chat in ${path.basename(repository)}`);
    await expect(page.getByText('Temporary worktree')).toBeVisible();
    await page.getByRole('textbox', { name: 'Prompt' }).click();
    await page.keyboard.type('在新的 worktree 里');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Fake Codex received your message.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start voice mode' })).toBeVisible();
    await shot('walk-5-worktree-chat');
  });

  expect(errors).toEqual([]);
  await browser.close();
});
