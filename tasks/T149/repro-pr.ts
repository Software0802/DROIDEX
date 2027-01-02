import { chromium, expect } from '@playwright/test';
import { automationBridge, session } from '../../tests/fixtures/automationFixtures';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(`localStorage.setItem('droid-theme', JSON.stringify({ mode: '${process.env.T149_THEME ?? 'dark'}', presetId: 'pitch-black' }))`);
  page.on('console', (message) => console.log('console', message.type(), message.text()));
  page.on('pageerror', (error) => console.log('pageerror', error.message));
  await automationBridge(page, [], [{ ...session, cwd: '/test-repo', workspaceKind: 'local' }]);
  await page.addInitScript(() => localStorage.setItem('droid-workspaces', JSON.stringify(['/test-repo'])));
  await page.goto('http://127.0.0.1:4170/');
  await page.waitForTimeout(1500);
  await page.evaluate(`(() => {
    const pr = { number: 42, title: 'Test pull request', state: 'OPEN', url: 'https://github.com/example/test/pull/42', isDraft: false, headRefName: 'test', baseRefName: 'main', mergeable: null, reviewDecision: null, additions: 1, deletions: 0, changedFiles: 1, createdAt: null, updatedAt: null, author: 'test', reviewRequests: [], reviews: [], body: 'Test description', commits: [] };
    const api = { getProfileImportResult: async () => null, nativeBrowserSetShortcuts: async () => undefined, githubAvailable: async () => ({ installed: true, authenticated: true }), githubListPrs: async () => ({ ok: true, viewerLogin: 'test', prs: [pr] }), githubViewPr: async () => ({ ok: true, pr }), githubPrChecks: async () => ({ ok: true, checks: [] }), githubPrComments: async () => ({ ok: true, comments: [] }) };
    Object.assign(window, { droidex: new Proxy(api, { get: (target, key) => { console.log('bridge:', key); return key.startsWith('on') ? () => () => undefined : target[key]; } }) });
  })()`);
  await page.getByRole('button', { name: 'Pull requests', exact: true }).click();
  await page.waitForTimeout(5000);
  await page.getByText('Test pull request', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Leave a comment' }).fill('Draft comment');
  console.log('comment before leaving:', await page.getByRole('textbox', { name: 'Leave a comment' }).inputValue());
  await page.getByTestId('pull-requests-workspace').getByRole('button', { name: 'Pull requests', exact: true }).click();
  await page.getByText('Test pull request', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Leave a comment' }).waitFor();
  console.log('comment after return:', await page.getByRole('textbox', { name: 'Leave a comment' }).inputValue());
  await expect(page.getByRole('textbox', { name: 'Leave a comment' })).toHaveValue('Draft comment');
  await page.screenshot({ path: `/private/tmp/t149-w326/evidence/pr-comment-${process.env.T149_THEME ?? 'dark'}.png` });
} finally { await browser.close(); }
