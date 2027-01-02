import process from 'node:process';
import { expect, test } from '@playwright/test';
import { openApp, passWelcome, setTheme, settle } from '../linux/app.mjs';
import { powershell } from './nativeWindowsEvents.cjs';

// What Windows runs for DROIDEX when this user signs in.
const startCommand = () =>
  powershell(`
$run = Get-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
$run.GetValueNames() | ForEach-Object { $run.GetValue($_) } | Where-Object { $_ -match 'DROIDEX' }`);

// Waits until it is gone: one still closing would turn the next start away.
const closeApp = () =>
  powershell(`
$app = Get-Process 'DROIDEX Dev'
$app | Where-Object MainWindowHandle -ne 0 | ForEach-Object { [void]$_.CloseMainWindow() }
$app | Wait-Process -Timeout 25`);

async function openStartAtLogin({ page, click }) {
  await click('button', 'Settings');
  await click('button', 'Remote');
  return page.getByRole('switch', { name: 'Start DROIDEX at login' });
}

test('the installed Windows app starts with the command Windows keeps for sign-in', async () => {
  const first = await openApp();
  await passWelcome(first.page);
  await setTheme(first.page, 'Light');
  let atLogin = await openStartAtLogin(first);
  await expect(atLogin).toHaveAttribute('aria-checked', 'false');
  await atLogin.click();
  await expect(atLogin).toHaveAttribute('aria-checked', 'true');
  await expect(first.page.getByRole('alert')).toHaveCount(0);
  await atLogin.scrollIntoViewIfNeeded();
  await settle(first.page);
  await first.shot('start-at-login');
  const command = await startCommand();
  expect(command.toLowerCase()).toContain(process.env.DROIDEX_WALK_EXE.toLowerCase());
  await closeApp();

  await powershell(`[void](New-Object -ComObject WScript.Shell).Run('${command}')`);
  const second = await openApp();
  atLogin = await openStartAtLogin(second);
  await expect(atLogin).toHaveAttribute('aria-checked', 'true');
  await atLogin.click();
  await expect(atLogin).toHaveAttribute('aria-checked', 'false');
  expect(await startCommand()).toBe('');
  await closeApp();
  console.log(`Start at login: Windows kept ${command}, it opened the app, and turning it off removed it.`);
});
