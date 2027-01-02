// Reproduces the grey row that stays on a chat after a Project is opened.
// Runs against the built interface of a commit, over the repository's fake
// bridge (tests/integration/projectsFixture.ts). All data is synthetic.
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { SessionSummary } from '@droidex/protocol';
import { session } from '../fixtures/automationFixtures';
import { LEAD, openProject, PROJECT } from './projectsFixture';

const OUT = process.env.T83_OUT ?? 'test-results/t83';
const START = Date.now() - 3_600_000;

function chat(appSessionId: string, title: string, cwd = '/repo'): SessionSummary {
  return {
    ...session,
    appSessionId,
    providerSessionId: `${appSessionId}-provider`,
    title,
    goal: title,
    cwd,
    workspaceKind: cwd ? 'local' : 'none',
    createdAt: START,
    updatedAt: START,
  } as SessionSummary;
}
const CHAT = chat('chat-a', 'Fix the import dialog');
const DESIGN = chat('chat-design', 'Design the landing page');
const LOOSE = chat('chat-loose', 'Ask about a spare PC', '');
const SECOND = { ...PROJECT, id: 'video', name: 'Video platform', tasks: [] };
const NAMES = [CHAT, DESIGN, LOOSE].map(({ title }) => title);

async function open(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
    localStorage.setItem(
      'droid-chat-metadata',
      JSON.stringify({ 'chat-design': { design: true } }),
    );
  });
  const bridge = await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', appSessionId: LEAD.appSessionId } },
    lead: { session: LEAD, transcript: [] },
    sessions: [CHAT, DESIGN, LOOSE],
  });
  bridge.emit({
    type: 'projects.snapshot',
    projects: [{ ...PROJECT, lead: { provider: 'droid', appSessionId: LEAD.appSessionId } }, SECOND],
  });
  await expect(projectRow(page, 'video')).toBeVisible();
  return bridge;
}
const chatRow = (page: Page, { appSessionId }: SessionSummary) =>
  page.locator(`[data-testid="session-row"][data-app-session-id="${appSessionId}"]`);
const projectRow = (page: Page, id: string) =>
  page.locator(`[data-testid="sidebar-project"][data-project-id="${id}"]`);
const nav = (page: Page) => page.getByTestId('left-navigation');

/** Every sidebar row with a fill, which fill it is, and what else could explain it. */
async function fills(page: Page) {
  return await nav(page).evaluate((root) => {
    const token = (name: string) => {
      const probe = document.createElement('i');
      probe.style.backgroundColor = `var(${name})`;
      root.append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    };
    const active = token('--active');
    const hover = token('--raised-hover');
    return [...root.querySelectorAll('button')].flatMap((row) => {
      const color = getComputedStyle(row, '::before').backgroundColor;
      const current = row.getAttribute('aria-current');
      if (color === 'rgba(0, 0, 0, 0)' && !current) return [];
      const fill = color === active ? 'selected' : color === hover ? 'hover' : color;
      return [
        {
          row: row.querySelector('[class*="text-body"]')?.textContent?.trim() || row.innerText,
          fill,
          ariaCurrent: current,
          hovered: row.matches(':hover'),
          focused: document.activeElement === row,
        },
      ];
    });
  });
}

/** Moves the pointer and focus off the sidebar, so only a real selection stays grey. */
async function settle(page: Page, blur = true) {
  await page.mouse.move(700, 14);
  if (blur) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.waitForTimeout(350);
}

async function record(page: Page, name: string, blur = true) {
  await settle(page, blur);
  const rows = await fills(page);
  const dir = `${OUT}/${test.info().project.name}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${name}.json`, `${JSON.stringify(rows, null, 2)}\n`);
  await page.screenshot({ path: `${dir}/${name}.png` });
  return rows;
}
const selected = (rows: Awaited<ReturnType<typeof fills>>) =>
  rows.filter(({ fill }) => fill === 'selected').map(({ row }) => row);
const chatsSelected = (rows: Awaited<ReturnType<typeof fills>>) =>
  selected(rows).filter((row) => NAMES.some((name) => row.includes(name)));

test('as reported: a chat, then a Project', async ({ page }) => {
  await open(page);
  const fresh = await record(page, '0-project-only');
  expect(selected(fresh)).toEqual([PROJECT.name]);
  await chatRow(page, CHAT).click();
  const before = await record(page, '1-chat-open');
  expect(selected(before)).toEqual([CHAT.title]);
  await projectRow(page, 'parser').click();
  await expect(page.getByTestId('project-view')).toBeVisible();
  const after = await record(page, '2-then-project');
  expect.soft(selected(after)).toEqual([PROJECT.name]);
  await page.reload();
  await expect(page.getByTestId('project-view')).toBeVisible();
  await expect(chatRow(page, CHAT)).toBeVisible();
  const reloaded = await record(page, '3-after-reload');
  expect.soft(selected(reloaded)).toEqual([PROJECT.name]);
});

for (const [name, from] of [
  ['design chat', DESIGN],
  ['chat without a folder', LOOSE],
] as const) {
  test(`${name}, then a Project`, async ({ page }) => {
    await open(page);
    await chatRow(page, from).click();
    expect(selected(await record(page, `4-${from.appSessionId}-open`))).toEqual([from.title]);
    await projectRow(page, 'parser').click();
    const after = await record(page, `5-${from.appSessionId}-then-project`);
    expect.soft(selected(after)).toEqual([PROJECT.name]);
  });
}

test('reverse, between Projects, and tasks inside one', async ({ page }) => {
  await open(page);
  await projectRow(page, 'parser').click();
  await chatRow(page, CHAT).click();
  expect.soft(selected(await record(page, '6-project-then-chat'))).toEqual([CHAT.title]);
  await projectRow(page, 'video').click();
  await projectRow(page, 'parser').click();
  const between = selected(await record(page, '7-between-projects'));
  expect.soft(between.filter((row) => row === SECOND.name)).toEqual([]);
  await page.getByTestId('project-view').getByText('Parser step 2').first().click();
  expect.soft(selected(await record(page, '8-task-open'))).toEqual([PROJECT.name]);
});

test('keyboard only', async ({ page }) => {
  await open(page);
  await chatRow(page, CHAT).focus();
  await page.keyboard.press('Enter');
  expect(selected(await record(page, '9-keys-chat', false))).toEqual([CHAT.title]);
  await chatRow(page, CHAT).focus();
  const project = projectRow(page, 'parser');
  for (let i = 0; i < 30; i++) {
    if (await project.evaluate((row) => row === document.activeElement)) break;
    await page.keyboard.press('Shift+Tab');
  }
  await expect(project).toBeFocused();
  await page.keyboard.press('Enter');
  const after = await record(page, '10-keys-project', false);
  expect.soft(selected(after)).toEqual([PROJECT.name]);
});

test('tab shortcuts between a chat tab and a Project tab', async ({ page }) => {
  await open(page);
  await chatRow(page, CHAT).click();
  await projectRow(page, 'parser').click({ modifiers: ['Meta'] });
  await expect(page.getByTestId('project-view')).toBeVisible();
  await page.keyboard.press('Meta+Shift+BracketLeft');
  await expect(page.getByTestId('project-view')).toHaveCount(0);
  expect.soft(selected(await record(page, '11-tab-chat'))).toEqual([CHAT.title]);
  await page.keyboard.press('Meta+Shift+BracketRight');
  await expect(page.getByTestId('project-view')).toBeVisible();
  expect.soft(selected(await record(page, '12-tab-project'))).toEqual([PROJECT.name]);
});

for (const place of ['Bot', 'Library', 'Automations', 'Pull requests', 'Profile', 'Settings']) {
  test(`a chat, then ${place}`, async ({ page }) => {
    await open(page);
    await chatRow(page, CHAT).click();
    await settle(page);
    const row =
      place === 'Bot'
        ? page.locator('[data-bot-row]')
        : nav(page).getByRole('button', { name: new RegExp(`^${place}`) });
    await row.click();
    await page.waitForTimeout(400);
    if (place === 'Settings') {
      const covered = !(await chatRow(page, CHAT).isVisible());
      await page.screenshot({ path: `${OUT}/${test.info().project.name}/13-Settings.png` });
      test.info().annotations.push({ type: 'sidebar covered', description: String(covered) });
      console.log(`${test.info().project.name} Settings: chat row hidden = ${String(covered)}`);
      return;
    }
    const after = await record(page, `13-${place.replace(' ', '-')}`);
    expect.soft(chatsSelected(after)).toEqual([]);
    expect.soft(selected(after)).toHaveLength(1);
  });
}

test('a reply read in the chat stays read once a Project opens', async ({ page }) => {
  const bridge = await open(page);
  await chatRow(page, CHAT).click();
  await settle(page);
  // The reply lands while the user is looking at the chat.
  bridge.emit({ type: 'session.updated', session: { ...CHAT, updatedAt: Date.now() + 50 } });
  await page.waitForTimeout(300);
  await projectRow(page, 'parser').click();
  await record(page, '14-read-reply-then-project');
  await expect(chatRow(page, CHAT).getByText('Unread:')).toHaveCount(0);
});
