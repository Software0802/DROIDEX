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
  // Bot introduces itself over the whole window after a few idle seconds, which
  // would cover the steps below on a slow machine. It is not what they test.
  await page.evaluate(() => localStorage.setItem('droid-sidebar-card-seen:bot-welcome', '1'));
  await page.reload();
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  const shot = (name) =>
    page.screenshot({ path: path.join(process.env.EVIDENCE_DIR, `${name}.png`) });
  return { browser, page, click, shot };
}
