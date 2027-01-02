import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { openApp, passWelcome } from './app.mjs';

function recorded(file) {
  const path = join(homedir(), file);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line));
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

test('the installed Project replaces a spent worker once and keeps its draft', async () => {
  const scenario = JSON.parse(readFileSync(join(homedir(), 'walk-allowance.json'), 'utf8'));
  const codex = () => recorded('walk-codex.jsonl');
  const grok = () => recorded('walk-grok.jsonl');
  const { page, click, shot } = await openApp();
  const openSettings = async () => {
    await click('button', 'Project options');
    await click('menuitem', 'Settings…');
  };
  try {
    await passWelcome(page);
    await page.getByRole('button', { name: 'New project', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New project', exact: true });
    await dialog.getByRole('textbox').first().fill('Project allowance takeover');
    await dialog.getByPlaceholder('/path/to/repository').fill(process.env.DROIDEX_WALK_REPOSITORY);
    await dialog.getByLabel('Goal').fill('Keep the draft if a worker runs out of allowance.');
    await dialog.getByText('Lead', { exact: true }).locator('..').getByRole('button').click();
    const picker = page.getByRole('dialog', { name: 'Lead model' });
    await expect(picker.getByRole('radio', { name: /^Grok\b/ })).toBeEnabled();
    await picker.getByRole('radio', { name: /^Codex\b/ }).click();
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Create project', exact: true }).click();

    const drafting = () => codex().find(({ takeoverWorktree }) => takeoverWorktree);
    await expect.poll(drafting, { timeout: 60_000 }).toBeTruthy();
    const { takeoverWorktree: checkout, takeoverThread } = drafting();
    const branch = git(checkout, 'branch', '--show-current');
    expect(branch).toBeTruthy();
    expect(git(checkout, 'status', '--porcelain')).toBe(`?? ${scenario.file}`);
    expect(codex().some(({ allowance }) => allowance === 1)).toBe(true);
    await expect.poll(() => grok().some(({ allowance }) => allowance === 70)).toBe(true);
    expect(grok().filter(({ opened }) => opened)).toHaveLength(0);

    await openSettings();
    const bypass = page.getByRole('switch', { name: 'Bypass permissions' });
    if (await bypass.isChecked()) await bypass.click();
    await expect(bypass).not.toBeChecked();
    await page.keyboard.press('Escape');
    writeFileSync(join(homedir(), 'walk-allowance-spent'), '');
    await expect.poll(() => grok().filter(({ reported }) => reported), { timeout: 60_000 })
      .toEqual([expect.objectContaining({ success: true })]);

    const openTask = new RegExp(`^Open ${scenario.task},`, 'i');
    await page.getByRole('button', { name: openTask }).click();
    const task = page.getByTestId('project-task-view');
    await expect(task.getByText('T1 blocked', { exact: true })).toBeVisible();
    await expect(task.getByRole('button', { name: openTask })).toHaveCount(1);

    await openSettings();
    const routes = page.getByTestId('project-routing-rationale');
    const reason = routes.getByText(/Codex ran out of allowance, so DROIDEX continued here\./);
    await reason.scrollIntoViewIfNeeded();
    await expect(reason).toBeInViewport();
    await shot('allowance-routing');
    await page.keyboard.press('Escape');

    expect(codex().filter(({ allowanceExhausted }) => allowanceExhausted))
      .toEqual([expect.objectContaining({ allowanceExhausted: takeoverThread })]);
    expect(grok().filter(({ opened }) => opened)).toEqual([expect.objectContaining({ checkout })]);
    expect(grok().filter(({ prompted }) => prompted)).toEqual([expect.objectContaining({ checkout })]);
    expect(git(checkout, 'branch', '--show-current')).toBe(branch);
    expect(git(checkout, 'status', '--porcelain')).toBe(`?? ${scenario.file}`);
    expect(readFileSync(join(checkout, scenario.file), 'utf8')).toBe(scenario.draft);
  } finally {
    writeFileSync(test.info().outputPath('allowance-takeover-activity.json'), JSON.stringify({
      codex: codex().filter(({ allowance, takeoverWorktree, allowanceExhausted }) =>
        allowance !== undefined || takeoverWorktree || allowanceExhausted),
      grok: grok(),
    }, null, 2));
  }
});
