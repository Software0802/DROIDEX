import { expect, test, type Page } from '@playwright/test';
import type { ServerEvent } from '@droidex/protocol';
import type { PullRequestDetail } from '../../src/types/vcs';

const REPO_CWD = '/tmp/pr-annotations-repo';

function makePatch(lineCount: number, extraBetaLine = false): string {
  const alphaLines = Array.from(
    { length: lineCount },
    (_, index) => `+export const value${String(index + 1)} = ${String(index + 1)};`,
  );
  const betaLines = [
    ' export function helper() {',
    '-  return 1;',
    '+  return 2;',
    ...(extraBetaLine ? ['+  // refreshed hunk'] : []),
    ' }',
  ];
  return [
    'diff --git a/src/alpha.ts b/src/alpha.ts',
    'new file mode 100644',
    'index 0000000..1111111 100644',
    '--- /dev/null',
    '+++ b/src/alpha.ts',
    `@@ -0,0 +1,${String(lineCount)} @@`,
    ...alphaLines,
    'diff --git a/src/beta.ts b/src/beta.ts',
    'index 2222222..3333333 100644',
    '--- a/src/beta.ts',
    '+++ b/src/beta.ts',
    `@@ -1,3 +1,${String(extraBetaLine ? 4 : 3)} @@`,
    ...betaLines,
    '',
  ].join('\n');
}

function makePullRequest(lineCount: number): PullRequestDetail {
  return {
    number: 42,
    title: 'Keep inline review notes when switching lines',
    state: 'OPEN',
    url: 'https://github.com/example/droidex/pull/42',
    isDraft: false,
    headRefName: 'fix/pr-inline-notes',
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    additions: lineCount + 1,
    deletions: 1,
    changedFiles: 2,
    createdAt: '2026-12-30T10:00:00Z',
    updatedAt: '2026-12-30T12:00:00Z',
    author: 'reviewer',
    reviewRequests: [],
    reviews: [],
    checks: 'pass',
    body: 'Preserves inline notes on line switch and surfaces validation errors.',
    commits: [
      {
        oid: 'abc1234',
        headline: 'Preserve inline notes',
        committedDate: '2026-12-30T11:00:00Z',
        author: 'reviewer',
      },
    ],
  };
}

declare global {
  interface Window {
    __setPrDiff?: (diff: string) => void;
    __installPrDesktop?: () => void;
  }
}

async function openPrChanges(
  page: Page,
  options: { lineCount?: number; mode?: 'dark' | 'light' } = {},
) {
  const lineCount = options.lineCount ?? 15;
  const mode = options.mode ?? 'dark';
  const pr = makePullRequest(lineCount);
  const initialDiff = makePatch(lineCount);
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => {
    consoleErrors.push(error.message);
  });

  await page.addInitScript(
    ({ cwd, prDetail, diff, themeMode }) => {
      let currentDiff = diff;
      window.__setPrDiff = (nextDiff: string) => {
        currentDiff = nextDiff;
      };
      window.localStorage.setItem('droid-workspaces', JSON.stringify([cwd]));
      window.localStorage.setItem(
        'droid-theme',
        JSON.stringify({ mode: themeMode, presetId: 'pitch-black' }),
      );
      const calls = {
        listEditors: async () => [],
        editorIcon: async () => null,
        gitWorktrees: async () => [
          {
            path: cwd,
            head: 'abc1234',
            branch: 'fix/pr-inline-notes',
            bare: false,
            detached: false,
            locked: false,
            isMain: true,
            isCurrent: true,
          },
        ],
        repoStatus: async () => null,
        getRemoteState: () => new Promise(() => undefined),
        nativeBrowserSetShortcuts: async () => undefined,
        githubAvailable: async () => ({
          installed: true,
          authenticated: true,
          installMethod: null,
        }),
        githubListPrs: async () => ({
          ok: true,
          viewerLogin: 'reviewer',
          prs: [prDetail],
        }),
        githubViewPr: async () => ({
          ok: true,
          pr: prDetail,
        }),
        githubPrDiff: async () => ({
          ok: true,
          diff: currentDiff,
        }),
        githubPrChecks: async () => ({
          ok: true,
          checks: [],
        }),
        githubPrComments: async () => ({
          ok: true,
          comments: [],
        }),
      };
      const desktop = new Proxy(calls, {
        get: (target, name: string) =>
          name.startsWith('on') ? () => () => undefined : target[name as keyof typeof target],
      });
      window.__installPrDesktop = () => {
        Object.assign(window, { droidex: desktop });
      };
    },
    { cwd: REPO_CWD, prDetail: pr, diff: initialDiff, themeMode: mode },
  );

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let seq = 0;
      const emit = (event: ServerEvent) => {
        seq += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'pr-annotations-test',
            firstSeq: seq,
            lastSeq: seq,
            events: [{ seq, event }],
          }),
        );
      };
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command: unknown = JSON.parse(message);
        if (typeof command !== 'object' || command === null || !('type' in command)) return;
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'sessions.list') emit({ type: 'sessions.list', sessions: [] });
        if (command.type === 'catalog.models') {
          emit({ type: 'catalog.updated', catalog: 'models', items: [] });
        }
      });
    },
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const prNav = page.getByRole('button', { name: 'Pull requests' });
  await expect(prNav).toBeVisible();
  await page.evaluate(() => {
    window.__installPrDesktop?.();
  });
  await prNav.click();
  await page.getByText(pr.title).click();
  await page.getByRole('tab', { name: /Changes/ }).click();
  await expect(page.getByText('export const value1 = 1;')).toBeVisible();
  return { consoleErrors };
}

function annotateButton(page: Page, line: number, fileIndex = 0) {
  return page.locator(`[data-diff-line="new:${String(line)}"]`).nth(fileIndex);
}

async function clickAnnotate(page: Page, line: number, fileIndex = 0) {
  const button = annotateButton(page, line, fileIndex);
  await button.scrollIntoViewIfNeeded();
  await button.click({ force: true });
}

test('switching lines auto-saves non-empty notes, preserves same-line edits, and ignores empty drafts', async ({
  page,
}) => {
  const { consoleErrors } = await openPrChanges(page);

  await clickAnnotate(page, 2);
  const line2Box = page.getByRole('textbox', { name: 'Note on line 2' });
  await expect(line2Box).toBeFocused();
  await line2Box.fill('Check retry timeout');

  // Switch to line 4: line 2's non-empty note auto-saves.
  await clickAnnotate(page, 4);
  await expect(page.getByText('Check retry timeout', { exact: true })).toBeVisible();
  await expect(page.getByText('1 note', { exact: true })).toBeVisible();
  const line4Box = page.getByRole('textbox', { name: 'Note on line 4' });
  await expect(line4Box).toBeFocused();
  await line4Box.fill('Verify backoff cap');

  // Clicking the same line's annotate button keeps the text intact.
  await clickAnnotate(page, 4);
  await expect(line4Box).toHaveValue('Verify backoff cap');
  await expect(line4Box).toBeFocused();

  // Clicking Edit on line 2 auto-saves line 4 and opens line 2 for editing.
  await page.getByRole('button', { name: 'Edit note on line 2' }).click({ force: true });
  await expect(page.getByText('Verify backoff cap', { exact: true })).toBeVisible();
  await expect(page.getByText('2 notes', { exact: true })).toBeVisible();
  await expect(line2Box).toHaveValue('Check retry timeout');
  await line2Box.fill('Check retry timeout and jitter');

  // Switching away saves the edited existing note too.
  await clickAnnotate(page, 6);
  await expect(page.getByText('Check retry timeout and jitter', { exact: true })).toBeVisible();
  await expect(page.getByText('2 notes', { exact: true })).toBeVisible();

  // Whitespace-only draft closes without creating a blank note.
  const line6Box = page.getByRole('textbox', { name: 'Note on line 6' });
  await line6Box.fill('   \n  ');
  await clickAnnotate(page, 7);
  await expect(page.getByText('2 notes', { exact: true })).toBeVisible();

  // Rapid switches across lines and across files never drop text.
  const line7Box = page.getByRole('textbox', { name: 'Note on line 7' });
  await line7Box.fill('Rapid note one');
  await clickAnnotate(page, 8);
  const line8Box = page.getByRole('textbox', { name: 'Note on line 8' });
  await line8Box.fill('Rapid note two');
  await clickAnnotate(page, 2, 1);
  const betaLine2Box = page.getByRole('textbox', { name: 'Note on line 2' });
  await expect(betaLine2Box).toBeFocused();
  await expect(page.getByText('Rapid note one', { exact: true })).toBeVisible();
  await expect(page.getByText('Rapid note two', { exact: true })).toBeVisible();
  await expect(page.getByText('4 notes', { exact: true })).toBeVisible();

  expect(consoleErrors).toEqual([]);
});

test('explicit discard via Escape or Cancel restores focus and respects IME composition', async ({
  page,
}) => {
  const { consoleErrors } = await openPrChanges(page);

  await clickAnnotate(page, 3);
  const line3Box = page.getByRole('textbox', { name: 'Note on line 3' });
  await line3Box.fill('你好');

  // Enter and Escape during IME composition must neither submit nor discard.
  await line3Box.evaluate((node) => {
    node.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    );
    node.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    );
  });
  await expect(line3Box).toBeVisible();
  await expect(line3Box).toHaveValue('你好');

  // Real Escape discards without saving and returns focus to line 3's annotate button.
  await line3Box.press('Escape');
  await expect(line3Box).toHaveCount(0);
  await expect(page.getByText('你好', { exact: true })).toHaveCount(0);
  await expect(annotateButton(page, 3)).toBeFocused();

  // Cancel button also discards without saving and restores focus.
  await clickAnnotate(page, 5);
  const line5Box = page.getByRole('textbox', { name: 'Note on line 5' });
  await line5Box.fill('Discard via button');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(line5Box).toHaveCount(0);
  await expect(page.getByText('Discard via button', { exact: true })).toHaveCount(0);
  await expect(annotateButton(page, 5)).toBeFocused();

  // Escape from the Cancel button closes only the editor, not the PR detail view.
  await clickAnnotate(page, 5);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(line5Box).toHaveCount(0);
  await expect(annotateButton(page, 5)).toBeFocused();
  await expect(page.getByText('export const value1 = 1;')).toBeVisible();

  expect(consoleErrors).toEqual([]);
});

test('character and note limits block saving, keep editor text intact, and allow editing existing notes at cap', async ({
  page,
}) => {
  const { consoleErrors } = await openPrChanges(page, { lineCount: 105 });

  // 4,001 trimmed characters refuses Enter and line-switch without dropping text.
  await clickAnnotate(page, 1);
  const line1Box = page.getByRole('textbox', { name: 'Note on line 1' });
  const overLimit = 'a'.repeat(4001);
  await line1Box.fill(overLimit);
  await clickAnnotate(page, 2);

  await expect(line1Box).toBeVisible();
  await expect(line1Box).toHaveValue(overLimit);
  await expect(line1Box).toHaveAttribute('aria-invalid', 'true');
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('4,000');
  await expect(alert).toContainText('4,001');
  await expect(page.getByRole('textbox', { name: 'Note on line 2' })).toHaveCount(0);

  // Shortening to 4,000 trimmed chars clears the alert and saves on switch.
  const exactMax = `  ${'a'.repeat(4000)}  `;
  await line1Box.fill(exactMax);
  await expect(alert).toHaveCount(0);
  await line1Box.press('Enter');
  await expect(page.getByText('1 note', { exact: true })).toBeVisible();

  // Fill remaining 99 notes to reach the 100-note limit.
  for (let line = 2; line <= 100; line += 1) {
    await clickAnnotate(page, line);
    await page
      .getByRole('textbox', { name: `Note on line ${String(line)}` })
      .fill(`Note ${String(line)}`);
  }
  await page.getByRole('textbox', { name: 'Note on line 100' }).press('Enter');
  await expect(page.getByText('100 notes', { exact: true })).toBeVisible();

  // Adding a 101st note is blocked on Enter and line switch, keeping the editor open.
  await clickAnnotate(page, 101);
  const line101Box = page.getByRole('textbox', { name: 'Note on line 101' });
  await line101Box.fill('Note 101 blocked');
  await clickAnnotate(page, 102);
  await expect(line101Box).toBeVisible();
  await expect(line101Box).toHaveValue('Note 101 blocked');
  await expect(line101Box).toHaveAttribute('aria-invalid', 'true');
  await expect(alert).toContainText('100 notes');
  await expect(page.getByRole('textbox', { name: 'Note on line 102' })).toHaveCount(0);

  // Deleting an existing note clears the limit error and lets note 101 save.
  await page
    .getByRole('button', { name: 'Delete note on line 100', exact: true })
    .click({ force: true });
  await expect(page.getByText('99 notes', { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
  await line101Box.press('Enter');
  await expect(page.getByText('Note 101 blocked', { exact: true })).toBeVisible();
  await expect(page.getByText('100 notes', { exact: true })).toBeVisible();

  // Editing an existing note at 100 notes is NOT blocked.
  await page
    .getByRole('button', { name: 'Edit note on line 2', exact: true })
    .click({ force: true });
  const line2EditBox = page.getByRole('textbox', { name: 'Note on line 2', exact: true });
  await line2EditBox.fill('Updated note 2 at cap');
  await line2EditBox.press('Enter');
  await expect(page.getByText('Updated note 2 at cap', { exact: true })).toBeVisible();
  await expect(page.getByText('100 notes', { exact: true })).toBeVisible();

  // Re-annotating a line that already has a note is NOT blocked at 100 notes.
  await clickAnnotate(page, 3);
  const line3EditBox = page.getByRole('textbox', { name: 'Note on line 3', exact: true });
  await expect(line3EditBox).toHaveValue('Note 3');
  await line3EditBox.fill('Updated note 3 via gutter');
  await clickAnnotate(page, 4);
  await expect(page.getByText('Updated note 3 via gutter', { exact: true })).toBeVisible();
  await expect(page.getByText('100 notes', { exact: true })).toBeVisible();

  expect(consoleErrors).toEqual([]);
});

test('file collapse saves valid drafts, blocks on invalid drafts, and diff refresh preserves active editor', async ({
  page,
}) => {
  const { consoleErrors } = await openPrChanges(page);

  // Collapsing the file auto-saves a valid draft.
  await clickAnnotate(page, 2);
  const line2Box = page.getByRole('textbox', { name: 'Note on line 2' });
  await line2Box.fill('Saved before collapse');
  const alphaHeader = page.getByRole('button', { name: /src\/alpha\.ts/ });
  await alphaHeader.click();
  await expect(page.getByText('1 note', { exact: true })).toBeVisible();
  await alphaHeader.click();
  await expect(page.getByText('Saved before collapse', { exact: true })).toBeVisible();

  // Collapsing is refused when the open editor fails validation.
  await clickAnnotate(page, 4);
  const line4Box = page.getByRole('textbox', { name: 'Note on line 4' });
  await line4Box.fill('b'.repeat(4005));
  await alphaHeader.click();
  await expect(line4Box).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('4,005');
  await line4Box.press('Escape');

  // Diff refresh keeps an active in-progress note intact instead of dropping it.
  await clickAnnotate(page, 5);
  const line5Box = page.getByRole('textbox', { name: 'Note on line 5' });
  await line5Box.fill('Survives diff refresh');
  await page.evaluate(
    (nextDiff) => {
      window.__setPrDiff?.(nextDiff);
    },
    makePatch(15, true),
  );
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('// refreshed hunk')).toBeVisible();
  await expect(line5Box).toBeVisible();
  await expect(line5Box).toHaveValue('Survives diff refresh');

  expect(consoleErrors).toEqual([]);
});
