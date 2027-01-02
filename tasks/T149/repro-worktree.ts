import { chromium, expect } from '@playwright/test';
import { automationBridge, session } from '../../tests/fixtures/automationFixtures';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(`localStorage.setItem('droid-theme', JSON.stringify({ mode: '${process.env.T149_THEME ?? 'dark'}', presetId: 'pitch-black' }))`);
  await automationBridge(page, [], [{ ...session, cwd: '/test-repo', workspaceKind: 'local' }]);
  await page.addInitScript(() => localStorage.setItem('droid-workspaces', JSON.stringify(['/test-repo'])));
  await page.goto('http://127.0.0.1:4170/');
  await page.waitForTimeout(1500);
  await page.evaluate(`(() => {
    const base = {head: 'abc', branch: null, bare: false, detached: true, locked: false, isCurrent: false};
    const api = {gitWorktrees: async () => [{...base, path: '/test-repo', branch: 'main', isMain: true}, {...base, path: '/test-repo-task', isMain: false}], gitBranches: async () => ({current:'main', detached:false, local:[], remote:[]}), gitDiffStat: async () => ({files:0, insertions:0, deletions:0}), gitWorktreeRemovalLosses: async () => (${process.env.T149_FAIL ? 'null' : "{commits:['abc123 detached work'], ignoredFiles:['.env']}"})};
    Object.assign(window, {droidex: new Proxy(api, {get: (target, key) => key.startsWith('on') ? () => () => undefined : target[key]})});
    ${process.env.T149_FAIL === 'missing' ? 'delete api.gitWorktreeRemovalLosses;' : ''}
  })()`);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Worktrees', exact: true }).click();
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForTimeout(1000);
  if (process.env.T149_FAIL) {
    await expect(page.getByText('Could not check this worktree for work that would be lost')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete worktree', exact: true })).toHaveCount(0);
    console.log('Failed check blocks confirmation');
  } else {
  console.log('dialog:', await page.getByRole('alertdialog').innerText());
  await expect(page.getByRole('alertdialog')).toContainText('abc123 detached work');
  await expect(page.getByRole('alertdialog')).toContainText('.env');
  await page.screenshot({ path: `/private/tmp/t149-w326/evidence/worktree-${process.env.T149_THEME ?? 'dark'}.png` });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
} finally { await browser.close(); }
