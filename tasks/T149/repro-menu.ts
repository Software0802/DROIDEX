import { chromium, expect } from '@playwright/test';
import { automationBridge, session } from '../../tests/fixtures/automationFixtures';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (error) => console.log('pageerror:', error.message));
  await page.addInitScript(`localStorage.setItem('droid-theme', JSON.stringify({ mode: '${process.env.T149_THEME ?? 'dark'}', presetId: 'pitch-black' }))`);
  await automationBridge(page, [], [{ ...session, cwd: '/test-repo', workspaceKind: 'local' }], { history: [{ id:'test-message', appSessionId:session.appSessionId, sourceSessionId:session.appSessionId, role:'primary', kind:'text', text:'Test conversation', ts:2 }] });
  await page.addInitScript(() => localStorage.setItem('droid-workspaces', JSON.stringify(['/test-repo'])));
  await page.goto('http://127.0.0.1:4170/');
  await page.waitForTimeout(1500);
  await page.evaluate(`(() => {
    const base = {head:'abc', branch:null, bare:false, detached:true, locked:false};
    const api = { nativeBrowserSetShortcuts: async () => undefined, listEditors: async () => [], editorIcon: async () => null, repoStatus: async () => null, getRemoteState: () => new Promise(() => undefined), getProfileImportResult: async () => null, githubAvailable: async () => ({installed:false, authenticated:false}), gitEnvironment: async () => ({isRepo:true, root:'/test-repo'}), gitWorktrees: async () => [{...base, path:'/test-repo', branch:'main', isMain:true, isCurrent:true}, {...base, path:'/test-repo-task', isMain:false, isCurrent:false}], gitBranches: async () => ({current:'main', detached:false, local:[], remote:[]}), gitWorktreeRemovalLosses: async () => ({commits:['abc123 detached work'], ignoredFiles:['.env']}) };
    Object.assign(window, {droidex:new Proxy(api, {get:(target,key) => key.startsWith('on') ? () => () => undefined : target[key]})});
  })()`);
  await page.getByTestId('session-row').filter({ hasText: session.title }).first().click();
  await page.waitForTimeout(1500);
  console.log('body:', await page.locator('body').innerText());
  if (!(await page.getByRole('button', { name: /Worktree/ }).count()))
    await page.getByRole('button', { name: 'Toggle context panel', exact: true }).click();
  await page.waitForTimeout(1500);
  console.log('after toggle:', await page.locator('body').innerText());
  await page.getByRole('button', { name: /Worktree/ }).click();
  const menu = page.getByRole('dialog', { name: 'Worktrees' });
  await menu.getByText('test-repo-task').hover();
  await menu.getByTitle('Remove worktree').click();
  await expect(menu).toContainText('abc123 detached work');
  await expect(menu).toContainText('.env');
  await page.screenshot({ path: `/private/tmp/t149-w326/evidence/menu-${process.env.T149_THEME ?? 'dark'}.png` });
  await page.keyboard.press('Escape');
} finally { await browser.close(); }
