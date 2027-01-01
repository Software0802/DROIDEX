// Connects Playwright to the installed app that walk.sh started.
import path from 'node:path';
import process from 'node:process';
import { chromium, expect } from '@playwright/test';

export async function openApp() {
  let browser;
  await expect(async () => {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${process.env.DROIDEX_WALK_PORT}`);
  }).toPass({ timeout: 60_000 });
  const context = browser.contexts()[0];
  const appPage = () => context.pages().find((page) => page.url().includes('index.html'));
  await expect.poll(appPage, { timeout: 30_000 }).toBeTruthy();
  const page = appPage();
  // Introductions open over the whole window after a few idle seconds, which
  // would cover the steps below on a slow machine. They are not what they test.
  await page.evaluate(() => {
    for (const id of ['bot-welcome', 'bot', 'sign-ins', 'suggestions', 'remote-launch'])
      localStorage.setItem(`droid-sidebar-card-seen:${id}`, '1');
  });
  await page.reload();
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  const shot = (name) =>
    page.screenshot({ path: path.join(process.env.EVIDENCE_DIR, `${name}.png`) });
  return { browser, page, click, shot };
}

// Picks a look in Settings, by keyboard and buttons as a person does, and comes
// back to the page that was open.
export async function setTheme(page, theme) {
  await page.keyboard.press('Control+,');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('button', { name: theme, exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme.toLowerCase());
  await page.keyboard.press('Escape');
  await expectSettingsGone(page);
}

// Settings fades out over the page; a picture taken before it has left shows both.
export async function expectSettingsGone(page) {
  await expect(page.getByRole('textbox', { name: 'Search settings' })).toHaveCount(0);
}

// Waits out entrances and other short animations, so a picture shows the page as
// a person sees it a moment later. Loops and long ambient ones are left running.
export async function settle(page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.playState !== 'running' || !(a.effect.getComputedTiming().endTime < 5000)),
  );
}

// The page in both looks. Dark is left on.
export async function inBothThemes(page, name) {
  for (const theme of ['Light', 'Dark']) {
    await setTheme(page, theme);
    await settle(page);
    await page.screenshot({
      path: path.join(process.env.EVIDENCE_DIR, `${name}-${theme.toLowerCase()}.png`),
    });
  }
}

// From the welcome page to a new chat, taking what is offered.
export async function passWelcome(page) {
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  await click('Get started');
  await expect(page.getByText('Ready · 9.9.9')).toBeVisible();
  await click('Continue');
  await click('Continue');
  await click('Not now');
}

// A dialog in both looks: Settings closes it, so it is opened once for each.
// Dark is left on and the dialog closed.
export async function dialogInBothThemes(page, name, open) {
  for (const theme of ['Light', 'Dark']) {
    await setTheme(page, theme);
    await open();
    await settle(page);
    await page.screenshot({
      path: path.join(process.env.EVIDENCE_DIR, `${name}-${theme.toLowerCase()}.png`),
    });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
}
