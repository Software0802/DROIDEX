import { expect, test, type Page } from '@playwright/test';
import { openFiles } from './filesFixture';

test.beforeEach(async ({ page }) => {
  const mode = process.env.DROIDEX_PR_REVIEW_THEME === 'light' ? 'light' : 'dark';
  await page.addInitScript((mode) => {
    localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
  }, mode);
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text());
  });
  page.on('pageerror', (error) => console.error(error));
});

async function openInbox(page: Page, count = 2) {
  await openFiles(page, { '/review-repo': {} });
  await page.evaluate((count) => {
    const pullRequests = Array.from({ length: count }, (_, index) => ({
      number: index + 1,
      title: `Review sample ${String(index + 1)}`,
      url: `https://github.com/example/review/pull/${String(index + 1)}`,
      state: 'OPEN',
      isDraft: false,
      headRefName: 'sample',
      baseRefName: 'main',
      headRefOid: 'head',
      additions: 102,
      deletions: 0,
      changedFiles: 1,
      author: 'reviewer',
      reviewRequests: [],
      reviews: [],
    }));
    let posts = 0;
    let finish: (() => void) | undefined;
    const desktop = {
      onGithubAuthCode: () => () => undefined,
      githubAvailable: async () => ({ installed: true, authenticated: true }),
      githubListPrs: async (_dir: string, { limit = 50 }: { limit?: number }) => ({
        ok: true,
        prs: pullRequests.slice(0, limit),
        viewerLogin: 'someone',
      }),
      githubViewPr: async (_dir: string, { prNumber }: { prNumber: number }) => ({
        ok: true,
        pr: { ...pullRequests[prNumber - 1], body: 'Example changes', commits: [] },
      }),
      githubPrChecks: async () => ({ ok: true, checks: [] }),
      githubPrComments: async () => ({ ok: true, comments: [] }),
      githubPrDiff: async () => ({
        ok: true,
        diff: [
          'diff --git a/sample.txt b/sample.txt',
          'new file mode 100644',
          '--- /dev/null',
          '+++ b/sample.txt',
          '@@ -0,0 +1,102 @@',
          ...Array.from({ length: 102 }, (_, index) => `+Sample line ${String(index + 1)}`),
        ].join('\n'),
      }),
      githubPostComment: async () => {
        posts++;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { ok: true };
      },
      testCommentPosts: () => posts,
      testFinishComment: () => finish?.(),
    };
    const existing = window.droidex;
    Reflect.set(
      window,
      'droidex',
      new Proxy(desktop, {
        get: (target, key) => Reflect.get(target, key) ?? (existing && Reflect.get(existing, key)),
      }),
    );
    Reflect.set(window, 'prTest', {
      posts: desktop.testCommentPosts,
      finish: desktop.testFinishComment,
    });
  }, count);
  await page.getByRole('button', { name: 'Pull requests', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-theme',
    process.env.DROIDEX_PR_REVIEW_THEME === 'light' ? 'light' : 'dark',
  );
  await expect(page.getByRole('textbox', { name: 'Search pull requests' })).toBeVisible();
}

test('a comment stays in flight when the reader visits another pull request', async ({
  page,
}, testInfo) => {
  await openInbox(page);
  await page.getByRole('button', { name: /Review sample 1\b/ }).click();
  const comment = page.getByRole('textbox', { name: 'Leave a comment' });
  await comment.fill('Only post this once');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByRole('button', { name: 'Next pull request' }).click();
  await expect(comment).toHaveValue('');
  await page.getByRole('button', { name: 'Previous pull request' }).click();
  await expect(comment).toHaveValue('Only post this once');
  await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeDisabled();
  await page
    .getByTestId('pull-requests-workspace')
    .screenshot({ path: testInfo.outputPath('posting.png') });
  await comment.press('Enter');
  await page.evaluate(() => Reflect.get(window, 'prTest').finish());
  await expect(comment).toHaveValue('');
  expect(await page.evaluate(() => Reflect.get(window, 'prTest').posts())).toBe(1);
});

test('search explains the list limit even when there are no matches', async ({
  page,
}, testInfo) => {
  await openInbox(page, 51);
  const search = page.getByRole('textbox', { name: 'Search pull requests' });
  await expect(page.getByText('Review sample 50', { exact: true })).toBeAttached();
  await search.fill('Review sample 51');
  await expect(page.getByText(/showing up to 50 open pull requests per repository/i)).toBeVisible();
  await page
    .getByTestId('pull-requests-workspace')
    .screenshot({ path: testInfo.outputPath('list-limit.png') });
});

test('line switches save valid notes and keep refused text in the editor', async ({
  page,
}, testInfo) => {
  await openInbox(page);
  await page.getByRole('button', { name: /Review sample 1\b/ }).click();
  await page.getByRole('tab', { name: 'Changes' }).click();
  const line = (number: number) =>
    page.getByRole('button', { name: `Add note on line ${number}`, exact: true });
  const note = (number: number) =>
    page.getByRole('textbox', { name: `Note on line ${number}`, exact: true });
  await line(1).press('Enter');
  await note(1).fill('Half-written thought');
  await page.getByText('Sample line 2', { exact: true }).hover();
  await line(2).click();
  await expect(page.getByText('Half-written thought', { exact: true })).toBeVisible();
  const tooLong = 'x'.repeat(4001);
  await note(2).fill(tooLong);
  await note(2).press('Enter');
  await expect(note(2)).toHaveValue(tooLong);
  await expect(page.getByRole('alert')).toContainText(/4,000|4000/);
  await page
    .getByTestId('pull-requests-workspace')
    .screenshot({ path: testInfo.outputPath('annotation-limit.png') });
});

test('an inline note at the 100-note limit stays open and explains how to save', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openInbox(page);
  await page.getByRole('button', { name: /Review sample 1\b/ }).click();
  await page.getByRole('tab', { name: 'Changes' }).click();
  const line = (number: number) =>
    page.getByRole('button', { name: `Add note on line ${number}`, exact: true });
  const note = (number: number) =>
    page.getByRole('textbox', { name: `Note on line ${number}`, exact: true });
  for (let number = 1; number <= 100; number++) {
    await line(number).press('Enter');
    await note(number).fill(`Note ${number}`);
    await note(number).press('Enter');
    await expect(line(number)).toBeFocused();
  }
  await line(101).press('Enter');
  await note(101).fill('Keep this draft');
  await note(101).press('Enter');
  await expect(note(101)).toHaveValue('Keep this draft');
  await expect(page.getByRole('alert')).toContainText(/100/);
});
