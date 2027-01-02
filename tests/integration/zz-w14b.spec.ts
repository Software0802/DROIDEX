import { devices, expect, test, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import type { ArtifactRecord, ClientCommand, ServerEvent } from '@droidex/protocol';
import { automationBridge, scheduledPrompt, session } from '../fixtures/automationFixtures';
import { openProject, PROJECT } from './projectsFixture';

const shot = (page: Page, name: string) => page.screenshot({ path: `/tmp/w14shots/${name}.png` });
const themed = async (page: Page, theme: string) => {
  await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
  await page.addInitScript((mode) => {
    localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
    localStorage.setItem('droid-theme', JSON.stringify({ mode }));
  }, theme);
};
const SHEET: ArtifactRecord = { id: 'sheet', kind: 'table', title: 'Costs.csv', mimeType: 'text/csv', ext: '.csv', sizeBytes: 9, authorKind: 'user', tags: [], previewText: 'a,b', versionCount: 1, currentVersion: 1, pinned: false, archived: false, createdAt: 1, updatedAt: 1 };
const memory = (id: string, text: string) => ({ id, scope: 'user', kind: 'fact', text, topics: ['testing'], personal: false, status: 'active', sourceKind: 'user', readCount: 0, createdAt: 1, updatedAt: 1 });
const PR = { number: 7, title: 'Parse nested blocks', state: 'OPEN', url: 'https://github.com/o/r/pull/7', isDraft: false, headRefName: 'x', baseRefName: 'main', mergeable: 'MERGEABLE', reviewDecision: null, additions: 1, deletions: 1, changedFiles: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', author: 'me', reviewRequests: [], reviews: [], checks: 'pass' };

async function open(page: Page, theme: string) {
  const commands: ClientCommand[] = [];
  await themed(page, theme);
  await page.addInitScript((pr) => {
    const other = { ...pr, number: 8, title: 'Another change', url: 'https://github.com/o/r/pull/8' };
    const w = (path: string, o: object) => ({ path, head: 'abc1234', branch: null, bare: false, detached: true, locked: false, isMain: false, isCurrent: false, ...o });
    const calls: Record<string, unknown> = {
      gitEnvironment: async () => ({ isRepo: true, repoRoot: '/repo', branch: 'main', remoteUrl: 'https://github.com/o/r.git', isGitHub: true }),
      listEditors: async () => [],
      githubAvailable: async () => ({ installed: true, authenticated: true, installMethod: null }),
      githubListPrs: async () => ({ ok: true, viewerLogin: 'me', prs: [pr, other] }),
      githubViewPr: async (_d: string, o: { prNumber: number }) => ({ ok: true, pr: { ...(o.prNumber === 7 ? pr : other), body: 'Body', commits: [] } }),
      githubPrDiff: async () => ({ ok: true, diff: '' }),
      githubPrChecks: async () => ({ ok: true, checks: [] }),
      githubPrComments: async () => ({ ok: true, comments: [] }),
      githubDetectPr: async () => ({ ok: true, pr: null }),
      gitWorktrees: async () => [w('/repo', { isMain: true, isCurrent: true, branch: 'main', detached: false }), w('/repo-wt/loose', {}), w('/repo-wt/named', { branch: 'feature', detached: false })],
      gitBranches: async () => ({ current: 'main', detached: false, local: [], remote: [] }),
      gitDiffStat: async (_d: string, o: { mode: string }) => ({ mode: o.mode, base: null, additions: 0, deletions: 0, files: 0 }),
      gitWorktreeCleanupSafety: async (dir: string) => ({ clean: true, integrated: false, ignoredFiles: 'unsafe' }),
      gitRemoveWorktree: async (_d: string, o: object) => { ((window as any).removed ??= []).push(o); return { ok: true }; },
      getRemoteState: () => new Promise(() => undefined),
      remoteBrowser: undefined, platform: 'darwin',
    };
    const desktop = new Proxy(calls, {
      get: (t, name: string) => name in t ? t[name] : name.startsWith('on') ? () => () => undefined : async () => null,
      has: (t, name) => name in t,
    });
    (window as any).installDesktop = () => Object.assign(window, { droidex: desktop });
  }, PR);
  let seq = 0;
  await page.routeWebSocket((url) => url.searchParams.has('bridgeProtocol'), (socket) => {
    const emit = (event: unknown) => {
      seq += 1;
      socket.send(JSON.stringify({ type: 'events.batch', generation: 'w14b', firstSeq: seq, lastSeq: seq, events: [{ seq, event: event as ServerEvent }] }));
    };
    socket.onMessage((raw) => {
      if (typeof raw !== 'string') return;
      const command = JSON.parse(raw) as ClientCommand & { requestId?: string; appSessionId?: string };
      commands.push(command);
      const { requestId } = command;
      if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
      if (command.type === 'sessions.list') emit({ type: 'sessions.list', catalogComplete: true, sessions: [sessionSummary('a', { title: 'Alpha', cwd: '/repo' })] });
      if (command.type === 'session.loadHistory') emit({ type: 'session.history', appSessionId: 'a', transcripts: [{ id: 'h', appSessionId: 'a', sourceSessionId: 'a', role: 'primary', ts: 1, kind: 'text', text: 'Opened https://github.com/o/r/pull/7' }] });
      if (command.type === 'library.artifact.read') emit({ type: 'library.artifact.content', requestId, content: { artifact: SHEET, version: 1, versions: [], content: 'item,cost\nrent,10' } });
      if (command.type === 'library.snapshot')
        emit({ type: 'library.snapshot', requestId, snapshot: {
          artifacts: [SHEET], artifactTags: [], artifactProjects: [], memories: [memory('m1', 'Run tests with node 22'), memory('m2', 'Use the scratch folder')], personalReads: [],
          profile: { preferredName: '', howToAddress: '', timezone: '', roleTitle: '', workingStyle: '', libraryOnlyHarnesses: {}, updatedAt: 0 },
          headerPreview: { text: '', charCount: 0, charLimit: 2000, approxTokens: 0, includedRuleCount: 0, truncatedRuleCount: 0, topicCounts: [] },
          memoryTidy: { enabled: false, pendingCount: 0, threshold: 20 },
          counts: { activeFiles: 1, archivedFiles: 0, activeChanges: 0, archivedChanges: 0, activeMemories: 2, retiredMemories: 0 } } });
    });
  });
  await page.goto('/');
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
  return { commands };
}

for (const theme of ['light', 'dark']) {
  test(`S3 sheet ${theme}`, async ({ page }) => {
    await open(page, theme);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByText('Costs.csv').first().click();
    let choosers = 0;
    page.on('filechooser', () => { choosers += 1; });
    await page.getByRole('button', { name: /Replace with CSV/ }).first().focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Replace this sheet?');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await shot(page, `s3-${theme}`);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(choosers).toBe(0);
    await page.getByRole('button', { name: /Replace with CSV/ }).first().click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect.poll(() => choosers).toBe(1);
  });

  test(`S1 topic ${theme}`, async ({ page }) => {
    const b = await open(page, theme);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('radio', { name: /Memory/ }).or(page.getByRole('tab', { name: /Memory/ })).first().click();
    const del = page.getByRole('button', { name: /^Delete / }).first();
    await del.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Delete all memories in');
    await shot(page, `s1-${theme}`);
    await page.keyboard.press('Enter'); // Cancel has focus
    await expect(dialog).toHaveCount(0);
    expect(b.commands.some((c) => c.type === 'library.memory.deleteGroup')).toBe(false);
    await del.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect.poll(() => b.commands.some((c) => c.type === 'library.memory.deleteGroup')).toBe(true);
  });

  test(`S2 automation ${theme}`, async ({ page }) => {
    await themed(page, theme);
    await automationBridge(page, [scheduledPrompt(0), scheduledPrompt(1)]);
    await page.goto('/');
    await page.getByTestId('automations-nav').click();
    await page.getByRole('button', { name: /Create automation|New automation/ }).first().click();
    const title = page.getByRole('textbox', { name: 'Automation title' });
    await title.fill('Weekly report');
    await page.getByRole('button', { name: 'Library', exact: true }).first().click();
    await expect(title).toHaveCount(0);
    await page.getByTestId('automations-nav').click();
    await expect(title).toHaveValue('Weekly report');
    await page.getByRole('button', { name: 'Close automation editor' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Discard this new automation?');
    await shot(page, `s2-${theme}`);
    await page.keyboard.press('Escape');
    await expect(title).toHaveValue('Weekly report');
    await expect(dialog).toHaveCount(0);
    await page.getByText('Continue review 0', { exact: true }).click();
    await dialog.getByRole('button', { name: 'Discard' }).click();
    await expect(title).toHaveValue('Continue review 0');
    await page.getByRole('button', { name: 'Close automation editor' }).click();
    await expect(title).toHaveCount(0);
  });

  test(`R2 worktrees ${theme}`, async ({ page }) => {
    await open(page, theme);
    await page.evaluate(() => (window as any).installDesktop());
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByRole('button', { name: 'Worktrees', exact: true }).first().click();
    const del = page.getByRole('button', { name: /(Delete|Remove).*/ });
    await expect(del.first()).toBeVisible();
    await del.first().click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('no branch to keep them');
    await expect(dialog).toContainText('.env');
    await shot(page, `r2-${theme}`);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).removed)).toBeUndefined();
  });
}

test('R3 R1 pull request page', async ({ page }) => {
  await open(page, 'light');
  await page.evaluate(() => (window as any).installDesktop());
  await page.getByRole('button', { name: 'Pull requests', exact: true }).click();
  await page.getByText('Parse nested blocks').first().click();
  const comment = page.getByRole('textbox', { name: /comment/i }).or(page.getByPlaceholder(/comment/i)).first();
  await comment.fill('Needs a test');
  await shot(page, 'r3');
  await page.getByTestId('session-row').first().click();
  await expect(comment).toHaveCount(0);
  await page.getByRole('button', { name: 'Pull requests', exact: true }).click();
  if ((await comment.count()) === 0) await page.getByText('Parse nested blocks').first().click();
  await expect(comment).toHaveValue('Needs a test');
});

test('R1 beside a chat', async ({ page }) => {
  const b = await open(page, 'light');
  await page.evaluate(() => (window as any).installDesktop());
  await page.getByTestId('session-row').filter({ hasText: 'Alpha' }).click();
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await prompt.fill('half-written');
  await page.getByRole('link', { name: /pull\/7|#7/ }).or(page.getByRole('button', { name: /pull\/7|#7/ })).first().click();
  await page.getByRole('button', { name: 'Review', exact: true }).first().focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: /Droid/ }).click();
  await page.waitForTimeout(500);
  await shot(page, 'r1');
  await expect(prompt).toContainText('half-written');
  await expect(prompt).toContainText('pull/7');
  expect(b.commands.filter((c) => c.type === 'session.send' || c.type === 'session.create')).toEqual([]);
});

const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
test.describe('phone', () => {
  test.use({ userAgent, deviceScaleFactor, isMobile, hasTouch, viewport: { width: 390, height: 844 } });
  test('P2 answer', async ({ page }) => {
    // openProject clicks the sidebar row, which a phone keeps in its drawer.
    await page.addInitScript(() => {
      addEventListener('load', () => {
        const timer = setInterval(() => {
          const nav = document.querySelector<HTMLElement>('[aria-label="Open navigation"]');
          if (nav) { nav.click(); clearInterval(timer); }
        }, 100);
      });
    });
    const waiting = [{ id: 'q-1', kind: 'question' as const, createdAt: 2, text: 'Which tokenizer?', options: ['Old', 'New'], taskId: 'T2', workerId: 'W2' }];
    const bridge = await openProject(page, { project: { ...PROJECT, waiting } });
    await page.getByRole('tab', { name: /Tasks|Project|Plan/ }).last().click();
    await shot(page, 'p2-before');
    await page.getByRole('button', { name: /^Answer/ }).first().click();
    const card = page.getByTestId('project-prompt').filter({ hasText: 'Which tokenizer?' });
    await expect(card).toBeInViewport();
    await shot(page, 'p2-after');
    expect(bridge.answers).toEqual([]);
  });
});
void session;
