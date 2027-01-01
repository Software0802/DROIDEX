// The walkthrough of an installed app: open it, send a message, use the
// terminal, check that it speaks of Ubuntu, and reach it from a phone, also once
// its window is closed to the top bar.
// tools/linux/walk.sh starts the app with the fake Codex, beside a local relay
// and web client, and quits it.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { chromium, expect, test } from '@playwright/test';
import { expectSettingsGone, inBothThemes, openApp, settle } from './app.mjs';

const repository = process.env.DROIDEX_WALK_REPOSITORY;
const evidence = process.env.EVIDENCE_DIR;
const relayUrl = process.env.DROIDEX_WALK_RELAY_URL;
const clientUrl = process.env.DROIDEX_WALK_CLIENT_URL;
const trayItem = process.env.DROIDEX_WALK_TRAY_ITEM;

// What only a Mac calls things. None of it may show on Ubuntu.
const MAC_ONLY = /⌘|⌥|⌃|⇧|\bMacs?\b|\bmacOS\b|Keychain|\bFinder\b/;

// The 6-digit code an authenticator app shows for a setup key, at a 30s step.
function authenticatorCode(secret, step) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', key).update(counter).digest();
  const number = hash.readUInt32BE(hash[hash.length - 1] & 15) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

test('the installed app works and speaks like an Ubuntu app', async () => {
  const app = await openApp();
  const { browser } = app;
  // The window is closed and reopened below, which makes a new page.
  let { page } = app;
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  const shot = (name) => page.screenshot({ path: path.join(evidence, `${name}.png`) });
  // A stuck action fails with its reason rather than running out the whole test.
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await test.step('first run shows the welcome page and the signed-in Codex', async () => {
    // A new profile is dark whatever the desktop says; follow it instead, to
    // see the first pages in both looks. Dark stays on for what comes after.
    await page.evaluate(() => localStorage.setItem('droid-theme', '{"mode":"system"}'));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Welcome to' })).toBeVisible();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await settle(page);
      await shot(`walk-1-welcome-${colorScheme}`);
    }
    await click('button', 'Get started');
    await expect(page.getByText('Ready · 9.9.9')).toBeVisible();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await settle(page);
      await shot(`walk-2-agents-${colorScheme}`);
    }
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
    await inBothThemes(page, 'walk-3-reply');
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
  });

  await test.step('the terminal copies, pastes and interrupts', async () => {
    const screen = page.locator('.xterm-rows');
    const input = page.locator('.xterm-helper-textarea');
    await input.pressSequentially('clear; echo copy-me-77\n');
    const row = screen.locator('> div').filter({ hasText: /^copy-me-77\s*$/ });
    await expect(row).toHaveCount(1);
    // xterm takes the pointer on the layer over its rows, so this clicks at the
    // word's place rather than on the row's element.
    const box = await row.boundingBox();
    await page.mouse.dblclick(box.x + 20, box.y + box.height / 2);
    await shot('walk-5-terminal-selected');
    await page.keyboard.press('Control+Shift+C');
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('copy-me-77');
    await input.pressSequentially("printf 'pasted=%s\\n' ");
    await page.keyboard.press('Control+Shift+V');
    // The clipboard is read asynchronously: Enter waits to see what was pasted.
    await expect(screen).toContainText("' copy-me-77");
    await input.press('Enter');
    await expect(screen).toContainText('pasted=copy-me-77');
    // Once, not again from a second paste behind it.
    await expect(screen).not.toContainText('copy-me-77copy-me-77');
    await input.pressSequentially('echo asleep-$((1+0)); sleep 100\n');
    await expect(screen).toContainText('asleep-1');
    await page.keyboard.press('Control+C');
    await input.pressSequentially('echo after-$((1+1))\n');
    await expect(screen).toContainText('after-2');
    await shot('walk-5-terminal-pasted');
    // A focused terminal keeps its keys, so Settings opens from the composer,
    // where walk.sh's Ctrl+Q also has to start.
    await page.getByRole('textbox', { name: 'Prompt' }).click();
    await inBothThemes(page, 'walk-5-terminal');
  });

  await test.step('the menu bar stays out of the way until Alt', async () => {
    const menuHeight = () => page.evaluate(() => window.outerHeight - window.innerHeight);
    await expect.poll(menuHeight).toBe(0);
    const tapAlt = () => execFileSync('xdotool', ['key', 'Alt_L']);
    tapAlt();
    await expect.poll(menuHeight).toBeGreaterThan(0);
    execFileSync('import', ['-window', 'root', path.join(evidence, 'walk-6-menu-on-alt.png')]);
    tapAlt();
    await expect.poll(menuHeight).toBe(0);
  });

  const speaksUbuntu = async (where) => {
    const words = await page.evaluate(() => {
      const named = [...document.querySelectorAll('[aria-label], [title], [placeholder]')];
      const hidden = named.flatMap((node) =>
        ['aria-label', 'title', 'placeholder'].map((name) => node.getAttribute(name) ?? ''),
      );
      return [document.body.innerText, ...hidden].join('\n');
    });
    const macLines = words.split('\n').filter((line) => MAC_ONLY.test(line));
    expect(macLines, where).toEqual([]);
  };

  for (const scheme of ['Light', 'Dark']) {
    await test.step(`settings offer only what Ubuntu has, in ${scheme}`, async () => {
      const name = scheme.toLowerCase();
      await speaksUbuntu('the chat');
      await page.keyboard.press('Control+,');
      await click('button', 'Appearance');
      await click('button', scheme);
      // The list of pages, whose names other buttons in the window also carry.
      const pages = page.locator('nav').filter({ hasText: 'Archived chats' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', name);
      await expect(page.getByText('Translucent sidebar')).toHaveCount(0);
      await expect(page.getByText('App icon')).toHaveCount(0);
      for (const gone of ['Computer use', 'DroidProxy'])
        await expect(pages.getByRole('button', { name: gone, exact: true })).toHaveCount(0);
      await speaksUbuntu('Appearance');
      await shot(`walk-7-appearance-${name}`);
      for (const [tab, proof] of [
        ['Keyboard shortcuts', 'Ctrl+Alt+N'],
        ['Passwords & keys', 'system keyring'],
        ['Notifications', 'Notifications'],
        ['MCP servers', 'MCP servers'],
        ['General', 'Ctrl+Enter'],
      ]) {
        await pages.getByRole('button', { name: tab, exact: true }).click();
        await expect(page.getByText(proof).first()).toBeVisible();
        await speaksUbuntu(tab);
        await shot(`walk-8-${tab.split(' ')[0].toLowerCase()}-${name}`);
      }
      await page.keyboard.press('Escape');
      await expectSettingsGone(page);
      await settle(page);
      await shot(`walk-9-chat-${name}`);
    });
  }

  await test.step('a paired phone names this computer, not a Mac', async () => {
    const setup = await page.evaluate(
      async ({ relayUrl, clientUrl }) => {
        const profile = { displayName: 'Walk', username: 'walk' };
        await window.droidex.configureRemote({ relayUrl, clientUrl, profile });
        return window.droidex.setupRemoteAuthenticator();
      },
      { relayUrl, clientUrl },
    );
    const now = Math.floor(Date.now() / 30_000);
    const { pairingUrl } = await page.evaluate(async (code) => {
      await window.droidex.confirmRemoteAuthenticator(code);
      return window.droidex.configureRemote({ enabled: true });
    }, authenticatorCode(setup.secret, now));

    // The machine's own Chrome, sized and touched like a phone.
    const chrome = await chromium.launch({ channel: 'chrome' });
    const device = await chrome.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const phone = await device.newPage();
    phone.on('pageerror', (error) => errors.push(`phone: ${error.message}`));
    phone.setDefaultTimeout(30_000);
    const phoneShot = (name) => phone.screenshot({ path: path.join(evidence, `${name}.png`) });
    try {
    await phone.goto(pairingUrl);
    await expect(phone.getByText('Enter your code')).toBeVisible();
    // A code cannot be used twice, so the phone takes the next one.
    await phone.locator('input').first().focus();
    await phone.keyboard.type(authenticatorCode(setup.secret, now + 1));
    await click('button', 'Allow');
    await expect(phone.getByRole('textbox', { name: 'Prompt' })).toBeVisible({ timeout: 60_000 });
    // What the phone draws as it opens, and once everything has settled: a
    // picture taken the moment the field exists can still be the loading page.
    await phoneShot('walk-10-phone-opening');
    await settle(phone);
    await phoneShot('walk-10-phone-settled');
    const openSettings = async (pageName) => {
      await phone.keyboard.press('Control+,');
      await phone.getByRole('button', { name: pageName }).click();
    };
    const leaveSettings = async () => {
      await phone.getByRole('button', { name: 'Back to settings' }).click();
      await phone.getByRole('button', { name: 'Back to app' }).click();
      await expectSettingsGone(phone);
    };
    const openChat = async () => {
      await phone.getByRole('button', { name: 'Open navigation' }).click();
      await settle(phone);
      await phoneShot('walk-10-phone-navigation');
      await phone.getByText('你好，Ubuntu').first().click();
    };
    const replies = phone.getByText('Fake Codex received your message.');
    await openChat();
    await expect(replies).toHaveCount(1);
    for (const theme of ['Light', 'Dark']) {
      await openSettings('Appearance');
      await phone.getByRole('button', { name: theme, exact: true }).click();
      await expect(phone.locator('html')).toHaveAttribute('data-theme', theme.toLowerCase());
      await settle(phone);
      await phoneShot(`walk-11-phone-appearance-${theme.toLowerCase()}`);
      await leaveSettings();
      await expect(replies).toHaveCount(1);
      await settle(phone);
      await phoneShot(`walk-11-phone-chat-${theme.toLowerCase()}`);
    }
    await openSettings('Suggestions');
    await expect(phone.getByText('stay on this computer')).toBeVisible();
    await expect(phone.getByText('this Mac')).toHaveCount(0);
    await settle(phone);
    await phoneShot('walk-11-phone-this-computer');
    await leaveSettings();

    // The computer's window goes, as a person closes it, and the phone carries
    // on. A new chat on this phone would start with Droid, which is not set up.
    const closed = page.waitForEvent('close');
    execFileSync('bash', [
      '-c',
      'xdotool windowfocus --sync "$(xdotool search --onlyvisible --name DROIDEX | head -1)" && xdotool key --clearmodifiers ctrl+shift+w',
    ]);
    await closed;
    await phone.getByRole('textbox', { name: 'Prompt' }).fill('Still there?');
    await phone.getByRole('button', { name: 'Send prompt' }).click();
    await expect(replies).toHaveCount(2);
    await phoneShot('walk-12-phone-window-closed');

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
    page.on('pageerror', (error) => errors.push(error.message));
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeVisible();
    await shot('walk-13-reopened');
    } finally {
      // Also what the phone showed when a step above failed.
      await phoneShot('walk-14-phone-last');
    }
    await chrome.close();
    await page.evaluate(() => window.droidex.configureRemote({ enabled: false }));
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
    await inBothThemes(page, 'walk-13-worktree-chat');
  });

  expect(errors).toEqual([]);
  await browser.close();
});
