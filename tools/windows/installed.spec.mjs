import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { expectSettingsGone, openApp, passWelcome, settle } from '../linux/app.mjs';

const percent = Number(process.env.DROIDEX_WALK_PERCENT);

test(`the installed Windows app at ${percent}% scale`, async () => {
  const { browser, page, click, shot } = await openApp();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const save = (label) => shot(`${percent}-${label}`);

  try {
    await test.step('first run and a Chinese chat', async () => {
      await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(percent / 100);
      await expect(page.getByRole('heading', { name: 'Welcome to' })).toBeVisible();
      await save('welcome');
      await passWelcome(page);
      await page.evaluate((folder) => {
        localStorage.setItem('droid-workspaces', JSON.stringify([folder]));
      }, process.env.DROIDEX_WALK_WORKSPACE);
      await page.reload();
      await click('button', 'New chat in Workspace');
      const prompt = page.getByRole('textbox', { name: 'Prompt' });
      await prompt.click();
      const text = '你好，Windows！这是一条中文消息。';
      await page.keyboard.insertText(text);
      await expect(prompt).toContainText(text);
      await page.keyboard.press('Enter');
      await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
      await expect(page.getByText('Fake Codex received your message.')).toBeVisible();
    });

    for (const theme of ['Light', 'Dark']) {
      await test.step(`${theme} settings and chat stay usable`, async () => {
        const scheme = theme.toLowerCase();
        await page.keyboard.press('Control+,');
        const nav = page.locator('nav').filter({ hasText: 'Archived chats' });
        await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
        await click('button', theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
        await expect(page.locator('html')).toHaveAttribute('data-translucent', 'false');
        for (const label of ['Translucent sidebar', 'App icon', 'Computer use', 'DroidProxy'])
          await expect(page.getByText(label, { exact: true })).toHaveCount(0);
        await settle(page);
        await save(`appearance-${scheme}`);

        await nav.getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click();
        await expect(page.getByText('Ctrl+,', { exact: true }).first()).toBeVisible();
        await nav.getByRole('button', { name: 'Passwords & keys', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Passwords & keys' })).toBeVisible();
        await expect(
          page.getByText(
            'Saved service and browser secrets are unavailable in Windows development.',
            {
              exact: true,
            },
          ),
        ).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add key', exact: true })).toHaveCount(0);
        await expect(page.getByText(/Import sign-ins/)).toHaveCount(0);
        await nav.getByRole('button', { name: 'General', exact: true }).click();
        await expect(page.getByText('Voice input', { exact: true })).toHaveCount(0);
        await nav.getByRole('button', { name: 'Setup & updates', exact: true }).click();
        await expect(page.getByText(/run the newer installer/)).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Check for updates', exact: true }),
        ).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expectSettingsGone(page);
        await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          await page.evaluate(() => innerWidth),
        );
        await settle(page);
        await save(`chat-${scheme}`);
      });
    }

    await test.step('open the terminal and exchange clipboard text', async () => {
      await page.keyboard.press('Control+j');
      await expect(page.getByRole('menuitem', { name: 'Simulator', exact: true })).toHaveCount(0);
      await click('menuitem', 'Terminal');
      const screen = page.locator('.xterm-rows');
      const input = page.locator('.xterm-helper-textarea');
      await expect(screen).toHaveText(/\S/);
      await input.pressSequentially('echo conptyworks\n');
      const row = screen.locator('> div').filter({ hasText: /^conptyworks\s*$/ });
      await expect(row).toBeVisible();
      const box = await row.boundingBox();
      await page.mouse.dblclick(box.x + 20, box.y + box.height / 2);
      await page.keyboard.press('Control+Shift+c');
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe('conptyworks');
      await input.pressSequentially('echo pasted-');
      await page.keyboard.press('Control+Shift+v');
      await expect(screen).toContainText('echo pasted-conptyworks');
      await input.press('Enter');
      await expect(
        screen.locator('> div').filter({ hasText: /^pasted-conptyworks\s*$/ }),
      ).toBeVisible();
      await save('terminal');
    });

    await test.step('paste a synthetic image', async () => {
      const prompt = page.getByRole('textbox', { name: 'Prompt' });
      await prompt.click();
      await page.evaluate(async () => {
        const picture = document.createElement('canvas');
        picture.width = 40;
        picture.height = 30;
        const context = picture.getContext('2d');
        context.fillStyle = 'tomato';
        context.fillRect(0, 0, 40, 30);
        const png = await new Promise((resolve) => picture.toBlob(resolve));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      });
      await page.keyboard.press('Control+v');
      const remove = page.getByRole('button', { name: 'Remove image' });
      await expect(remove).toBeVisible();
      await save('image-paste');
      await remove.click();
    });

    await test.step('build a Canvas frame in the installed app', async () => {
      await page.keyboard.press('Control+Alt+t');
      const prompt = page.getByRole('textbox', { name: 'Prompt' });
      await prompt.fill('Windows Canvas compile check');
      await page.keyboard.press('Enter');
      await expect
        .poll(async () => {
          const log = await readFile(
            path.join(process.env.DROIDEX_WINDOWS_CODEX_HOME, 'walk-codex.jsonl'),
            'utf8',
          );
          const calls = log
            .trimEnd()
            .split('\n')
            .map((line) => JSON.parse(line))
            .filter(({ tool }) => tool?.startsWith('canvas_'));
          const failed = calls.find(({ result }) => !result.success);
          if (failed) return `${failed.tool}: ${failed.result.contentItems[0].text}`;
          const write = calls.find(({ tool }) => tool === 'canvas_write');
          if (!write) return null;
          const answer = JSON.parse(write.result.contentItems[0].text);
          return answer.build?.status ?? answer;
        })
        .toBe('ready');
      const frame = page.locator('.canvas-frame-name').filter({ hasText: 'Windows Canvas check' });
      await expect(frame.first()).toBeVisible();
      await save('canvas');
    });

    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
