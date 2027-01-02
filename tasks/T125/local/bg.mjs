// The closed-window Project run from background.spec.mjs, without xdotool.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
export default async ({ page, click, root, browser }) => {
  const log = path.join(root, 'home/walk-codex.jsonl');
  const entries = () =>
    existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
  const repo = path.join(root, 'repo');
  await page.getByRole('button', { name: 'Get started', exact: true }).click();
  await page.getByText('Ready · 9.9.9').waitFor();
  await click('button', 'Continue');
  await click('button', 'Continue');
  await click('button', 'Not now');
  await page.evaluate((f) => localStorage.setItem('droid-workspaces', JSON.stringify([f])), repo);
  await page.reload();
  const hold = path.join(root, 'home/walk-hold');
  writeFileSync(hold, '');
  await page.getByRole('button', { name: 'New project', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').first().fill('Walk project');
  await dialog.getByPlaceholder('/path/to/repository').fill(repo);
  await dialog.getByLabel('Goal').fill('Write the walkthrough note.');
  await click('button', 'Create project');
  await click('button', 'Project options');
  await click('menuitem', 'Settings…');
  await page.getByRole('switch', { name: 'Unattended mode' }).click();
  await page.keyboard.press('Escape');
  for (let i = 0; i < 60 && !entries().some((e) => e.turn && e.text.startsWith('# T1:')); i++)
    await page.waitForTimeout(1000);
  console.log('worker started');
  await page.evaluate(() => window.close()).catch(() => {});
  await new Promise((r) => setTimeout(r, 3000));
  console.log('pages', browser.contexts()[0].pages().map((p) => p.url().slice(-20)));
  rmSync(hold);
  await new Promise((r) => setTimeout(r, 60000));
  for (const e of entries().slice(-14)) console.log(JSON.stringify(e).slice(0, 400));
};
