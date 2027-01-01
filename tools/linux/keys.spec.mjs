// Saving a Factory API key in the installed app. DROIDEX_WALK_KEYS says what the
// run expects: `save` on a desktop with a keyring, `saved` after a restart, and
// `refuse` where there is no keyring. tools/linux/walk.sh checks the disk.
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { openApp } from './app.mjs';

const expected = process.env.DROIDEX_WALK_KEYS;

test(`a Factory API key: ${expected}`, async () => {
  const { browser, page, click, shot } = await openApp();
  await expect(page.getByRole('heading', { name: 'Welcome to' })).toBeVisible();
  await click('button', 'Get started');
  if (expected === 'saved') {
    await expect(page.getByText('Ready · 9.9.9 · API key')).toBeVisible();
  } else {
    await click('button', 'Sign in');
    await click('button', 'Use an API key');
    const field = page.getByLabel('Factory API key', { exact: true });
    await field.fill(process.env.DROIDEX_WALK_KEY);
    await click('button', 'Save key');
    // Droid reads as ready once the key is saved; a refusal says why instead.
    if (expected === 'save') await expect(page.getByText('Ready · 9.9.9 · API key')).toBeVisible();
    else await expect(page.getByText(/GNOME Keyring or KWallet/)).toBeVisible();
  }
  await shot(`keys-${expected}`);
  await browser.close();
});
