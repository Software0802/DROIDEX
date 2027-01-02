import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { LEAD, openProject, PROJECT } from './fixture';

const dir = process.env.T148_DIR ?? '';
const minutes = (n: number) => Date.now() - n * 60_000;
const yesterday = () => {
  const date = new Date();
  date.setDate(date.getDate() - 1);
  date.setHours(12, 0, 0, 0);
  return date.getTime();
};

function contextData(extra = 0) {
  const context = JSON.parse(readFileSync(`${dir}/context.json`, 'utf8'));
  const times: Record<string, number> = {
    'notes/dependency.md': minutes(26),
    'notes/note-2.md': minutes(38),
    'notes/note-3.md': minutes(61),
    'notes/note-4.md': minutes(121),
    'notes/expiry.md': yesterday(),
    'notes/release.md': yesterday() - 60_000,
  };
  for (const note of context.notes) {
    note.updatedAt = times[note.path];
    if (note.path === 'notes/dependency.md') note.tokens = 205;
  }
  context.notes.sort((a: any, b: any) => b.updatedAt - a.updatedAt);
  context.notes.unshift({
    path: 'PLAN.md',
    title: 'Plan',
    updatedAt: minutes(12),
    tokens: 570,
    pinned: false,
    yours: false,
  });
  for (let i = 0; i < extra; i++)
    context.notes.push({
      path: `notes/extra-${i}.md`,
      title: `Extra note ${i}`,
      by: 'Bulk',
      updatedAt: minutes(130),
      tokens: 10,
      pinned: false,
      yours: false,
      body: 'x',
    });
  const size: Record<string, number> = { instructions: 2400, memory: 200, note: 205, index: 9400 };
  for (const item of context.every) item.tokens = size[item.kind];
  context.every[0].text ||= 'i';
  context.tokens = context.every.reduce((sum: number, item: any) => sum + item.tokens, 0);
  context.tasks = [];
  return context;
}

const said = (id: string, text: string, author?: 'user') => ({
  id,
  appSessionId: LEAD.appSessionId,
  sourceSessionId: LEAD.appSessionId,
  role: 'primary' as const,
  kind: 'text' as const,
  ...(author && { author }),
  text,
  ts: 1,
});

async function open(page: Page, phone: boolean, context: any, tasks = false) {
  await page.addInitScript(() => window.localStorage.setItem('droid-project-panel-width', '480'));
  await openProject(page, {
    phone,
    context,
    project: {
      ...PROJECT,
      name: 'Cedar Receipts',
      lead: { provider: 'droid', appSessionId: LEAD.appSessionId },
      tasks: tasks ? PROJECT.tasks : [],
    },
    lead: {
      session: LEAD,
      transcript: [
        said('q', 'What still needs checking before we share the receipt preview?', 'user'),
        said('a', 'I’ll check the export sizes, the staging fixtures, and whether shared links open for guests.'),
      ],
    },
  });
  if (phone) await page.getByRole('tab', { name: 'Tasks' }).click();
  else await page.getByRole('button', { name: 'Toggle sidebar' }).first().click();
  await page.getByRole('tab', { name: 'Context' }).click();
  await expect(page.getByTestId('project-context')).toBeVisible();
}

for (const phone of [false, true])
  for (const scheme of ['light', 'dark'] as const) {
    test.describe(`${phone ? 'phone' : 'desktop'} ${scheme}`, () => {
      test.use({
        viewport: phone ? { width: 390, height: 790 } : { width: 1064, height: 690 },
        deviceScaleFactor: 2,
        colorScheme: scheme,
        ...(phone && { isMobile: true, hasTouch: true }),
      });
      test('screens', async ({ page }) => {
        await page.addInitScript((mode) => {
          window.localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
        }, scheme);
        await open(page, phone, contextData());
        const shot = async (name: string) => {
          await page.mouse.move(0, 0);
          await page.waitForTimeout(300);
          await page.screenshot({
            path: `${dir}/${name}-${phone ? 'phone' : 'desktop'}-${scheme}.png`,
          });
        };
        await shot('overview');
        await page.getByRole('textbox', { name: 'Search notes' }).fill('访客');
        await page.getByRole('textbox', { name: 'Search notes' }).blur();
        await shot('search');
        await page.getByRole('textbox', { name: 'Search notes' }).fill('');
        await page.getByRole('button', { name: 'Open 检查依赖时漏了类型导入' }).click();
        await expect(page.getByText('About 205 tokens')).toBeVisible();
        await shot('detail');
      });
    });
  }

test('list behaviour', async ({ page }) => {
  await page.setViewportSize({ width: 1064, height: 690 });
  await open(page, false, contextData(400), true);
  const list = page.getByRole('list', { name: 'Notes' });
  expect(await list.getByRole('listitem').count()).toBeLessThan(40);
  const search = page.getByRole('textbox', { name: 'Search notes' });

  // Body text is searched, and Escape clears.
  await search.fill('US Letter');
  await expect(page.getByRole('status').filter({ hasText: '1 note found' })).toBeVisible();
  await search.fill('nothing like this');
  await expect(page.getByText('No matching notes')).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('');

  // Earlier starts closed and stays as left across a note and back.
  await search.fill('');
  await page.getByRole('button', { name: /^Today/ }).click();
  await expect(page.getByRole('button', { name: 'Open Extra note 0' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Earlier/ }).click();
  const expiry = page.getByRole('button', { name: 'Open 共享链接在 24 小时后过期' });
  await expiry.click();
  await page.keyboard.press('Escape');
  await expect(expiry).toBeFocused();

  // Focus follows a pin to the group it lands in, and back again.
  await page.getByRole('button', { name: 'Give 共享链接在 24 小时后过期 to every task' }).press('Enter');
  const unpin = page.getByRole('button', { name: 'Stop giving 共享链接在 24 小时后过期 to every task' });
  await expect(unpin).toBeFocused();

  // Far down a long list, coming back lands on the same row.
  await page.getByRole('button', { name: /^Today/ }).click();
  const scroller = page.getByTestId('project-context');
  await scroller.evaluate((node) => (node.scrollTop = 9000));
  await page.waitForTimeout(500);
  const row = list.getByRole('button', { name: /^Open Extra note/ }).nth(8);
  const name = await row.getAttribute('aria-label');
  console.log('before', await scroller.evaluate((node) => node.scrollTop), name);
  await row.click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  console.log('after', await scroller.evaluate((node) => node.scrollTop), await list.getByRole('button', { name: /^Open/ }).first().getAttribute('aria-label'));
  await expect(page.getByRole('button', { name: name ?? '', exact: true })).toBeFocused();
  expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(8000);

  // The Plan opens with its words.
  await scroller.evaluate((node) => (node.scrollTop = 0));
  await page.getByRole('button', { name: 'Open Plan' }).click();
  await expect(page.getByText('Check A4 and US Letter exports')).toBeVisible();
  await page.screenshot({ path: `${dir}/plan.png` });
});

test('kept sections', async ({ page }) => {
  await page.setViewportSize({ width: 1064, height: 900 });
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-theme', JSON.stringify({ mode: 'light', presetId: 'pitch-black' }));
  });
  const context = contextData();
  context.tasks = [{ taskId: 'T2', files: [{ path: 'tasks/T2/BRIEF.md', kind: 'brief', updatedAt: minutes(5), tokens: 900 }] }];
  const mine = context.notes.find((note: any) => note.path === 'notes/release.md');
  Object.assign(mine, { yours: true, by: 'You', version: 'v1' });
  await open(page, false, context, true);
  await page.screenshot({ path: `${dir}/kept-overview.png` });
  await page.getByRole('button', { name: /^Earlier/ }).click();
  await page.getByRole('button', { name: 'Open Keep release notes to three bullets' }).click();
  await page.screenshot({ path: `${dir}/kept-edit.png` });
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Keep release notes to three bullets');
  await page.getByRole('button', { name: 'Cancel' }).click();
});
