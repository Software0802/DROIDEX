import { chromium, expect } from '@playwright/test';
import { automationBridge, session } from '../../tests/fixtures/automationFixtures';

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(`localStorage.setItem('droid-theme', JSON.stringify({ mode: '${process.env.T149_THEME ?? 'dark'}', presetId: 'pitch-black' }))`);
  page.on('pageerror', (error) => console.log('pageerror:', error.stack));
  page.on('console', (message) => { if (message.type() === 'error') console.log('console error:', message.text()); });
  const message = { id: 'test-message', appSessionId: session.appSessionId, sourceSessionId: session.appSessionId, role: 'primary' as const, kind: 'text' as const, text: 'Review https://github.com/example/test/pull/42', ts: 2 };
  await automationBridge(page, [], [{ ...session, cwd: '/test-repo', workspaceKind: 'local' }], { history: [message] });
  await page.addInitScript(() => localStorage.setItem('droid-workspaces', JSON.stringify(['/test-repo'])));
  await page.goto('http://127.0.0.1:4170/');
  await page.waitForTimeout(1500);
  await page.evaluate(`(() => {
    const pr = { number: 42, title: 'Test pull request', state: 'OPEN', url: 'https://github.com/example/test/pull/42', isDraft: false, headRefName: 'test', baseRefName: 'main', mergeable: null, reviewDecision: null, additions: 1, deletions: 0, changedFiles: 1, createdAt: null, updatedAt: null, author: 'test', reviewRequests: [], reviews: [], body: 'Test description', commits: [] };
    const api = { linkPreview: async () => null, nativeBrowserSetShortcuts: async () => undefined, listEditors: async () => [], editorIcon: async () => null, gitWorktrees: async () => [], repoStatus: async () => null, getRemoteState: () => new Promise(() => undefined), getProfileImportResult: async () => null, gitEnvironment: async () => ({isRepo:true, remoteUrl:'https://github.com/example/test.git'}), githubAvailable: async () => ({ installed: true, authenticated: true }), githubViewPr: async () => ({ ok: true, pr }), githubPrChecks: async () => ({ ok: true, checks: [] }), githubPrComments: async () => ({ ok: true, comments: [] }), githubPrDiff: async () => ({ok:true, diff:'diff --git a/example.txt b/example.txt\\n--- a/example.txt\\n+++ b/example.txt\\n@@ -1 +1 @@\\n-old\\n+new\\n'}) };
    Object.assign(window, { droidex: new Proxy(api, { get: (target, key) => key.startsWith('on') ? () => () => undefined : target[key] }) });
  })()`);
  await page.getByTestId('session-row').filter({ hasText: session.title }).first().click();
  await page.getByRole('link', { name: 'PR #42' }).click();
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('menuitem', { name: /Review with Droid/ }).click();
  await page.waitForTimeout(1000);
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toContainText('/review Pull request #42');
  console.log(await page.locator('body').innerText());
  await page.screenshot({ path: `/private/tmp/t149-w326/evidence/pane-${process.env.T149_THEME ?? 'dark'}.png` });
  await page.getByRole('tab', { name: /Changes/ }).click();
  const addNote = page.getByRole('button', { name: 'Add note on line 1' }).last();
  await addNote.locator('xpath=ancestor::*[contains(@class,"review-diff-row") or contains(@class,"review-split-cell")][1]').hover();
  await addNote.click();
  await page.getByPlaceholder('Add a note on line 1').fill('Check this line');
  await page.getByRole('button', { name: 'Add note', exact: true }).click();
  await page.getByRole('button', { name: 'Draft for Droid' }).click();
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toContainText('Check this line');
} finally { await browser.close(); }
