// On a machine with no agent of its own, the welcome page's Install button puts
// Claude Code there, without npm and without signing in.
import { expect, test } from '@playwright/test';
import { openApp, settle } from './app.mjs';

test('Install in the window installs an agent', async () => {
  test.setTimeout(600_000);
  const { browser, page, click, shot } = await openApp();
  await click('button', 'Get started');
  const claude = page.locator('.ob-panel').filter({ hasText: 'Claude Code' });
  await expect(claude.getByText('Not installed')).toBeVisible({ timeout: 60_000 });
  await settle(page);
  await shot('install-agent-0-nothing-installed');
  await claude.getByRole('button', { name: 'Install', exact: true }).click();
  await settle(page);
  await shot('install-agent-1-offer');
  await click('button', 'Install Claude Code');
  await expect(claude.getByText(/Installing/)).toBeVisible();
  await shot('install-agent-2-running');
  // Installed and not signed in, which is where a person takes over.
  await expect(claude.getByText(/needs sign-in/).first()).toBeVisible({ timeout: 480_000 });
  await settle(page);
  await shot('install-agent-3-done');
  await browser.close();
});
