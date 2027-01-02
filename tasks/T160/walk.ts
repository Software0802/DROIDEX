// Walks the Tasks panel in headless Chromium with made-up data. Not committed.
//   npx tsx tasks/T160/walk.ts <url> <out folder> <before|after>
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';

const [url = 'http://127.0.0.1:4150/', out = '/private/tmp/t160-shots', stage = 'after'] =
  process.argv.slice(2);
mkdirSync(out, { recursive: true });
const NOW = Date.now();
const COMMAND =
  '/bin/zsh -lc "cd /repo && node tools/run-tests.mjs src/features/projects/TasksHome.test.ts && git status --short && sed -n 1,200p src/features/projects/TasksHome.tsx | head -80"';

const session = (id: string, patch: Record<string, unknown>) => ({
  appSessionId: id,
  provider: 'claude',
  providerSessionId: id,
  sessionPurpose: 'chat',
  interactionMode: 'auto',
  role: 'primary',
  title: id,
  goal: '',
  cwd: '/repo',
  workspaceKind: 'none',
  autonomy: 'medium',
  phase: 'completed',
  features: [],
  tokensIn: 0,
  tokensOut: 0,
  contextTokens: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...patch,
});

const list = (...steps: [string, string][]) =>
  steps.map(([status, text], i) => `${String(i + 1)}. [${status}] ${text}`).join('\n');
const LIVE = list(
  ['completed', '对齐最新基线，克隆依赖'],
  ['completed', '看懂任务行和悬停提示的现有代码'],
  ['in_progress', '实现悬停清单和任务行文字'],
  ['pending', '隐藏实例走查：鼠标、键盘、长清单、深浅色，并核对清单与成员页一致'],
  ['pending', '开 PR，检查全过后合入'],
);
const LIVE_NEXT = LIVE.replace('[in_progress]', '[completed]').replace('[pending]', '[in_progress]');
const LONG = list(
  ...Array.from({ length: 30 }, (_, i): [string, string] => [
    i < 24 ? 'completed' : i === 24 ? 'in_progress' : 'pending',
    `Migration step ${String(i + 1)} of 30`,
  ]),
);
const DONE = list(['completed', 'Read the brief'], ['completed', 'Merge the change']);
const HELD = list(['completed', 'Draft the release notes'], ['pending', 'Publish the package']);

const worker = (id: string, state: string, patch: Record<string, unknown> = {}) => ({
  id,
  title: `Worker ${id}`,
  label: 'builder',
  harness: 'claude',
  appSessionId: `chat-${id}`,
  state,
  ...patch,
});
const TASKS = [
  { id: 'T1', title: '悬停任务显示 Todo list', state: 'working', workers: [worker('W1', 'working')] },
  // Its list was written long ago: only the sidecar still has it.
  { id: 'T2', title: 'Migrate thirty tables', state: 'working', workers: [worker('W2', 'working', { harness: 'codex' })] },
  { id: 'T3', title: 'Answer a quick question', state: 'working', workers: [worker('W3', 'working')] },
  {
    id: 'T4',
    title: 'Publish the package',
    state: 'paused',
    workers: [
      worker('W4', 'paused', {
        lastReport: 'Blocked: the registry needs a token that only the user can create, so publishing waits for it.',
        reportedAt: NOW - 60_000,
      }),
    ],
  },
  { id: 'T5', title: 'Check the usage limit', state: 'paused', workers: [worker('W5', 'paused')] },
  { id: 'T6', title: 'Write the changelog', state: 'planned', workers: [] },
  { id: 'T7', title: 'Read fails for this one', state: 'working', workers: [worker('W7', 'working')] },
  {
    id: 'T8',
    title: 'Tidy the sidebar',
    state: 'done',
    resolvedSummary: 'Merged and read back',
    resolvedAt: NOW - 3_600_000,
    workers: [worker('W8', 'done')],
  },
];
const PROJECT = {
  id: 'demo',
  name: 'Demo project',
  goal: 'Show the to-do list',
  cwd: '/repo',
  folder: '/projects/demo',
  lead: { provider: 'claude', appSessionId: 'lead-1' },
  tasks: TASKS,
  waiting: [
    {
      id: 'f1',
      kind: 'failure',
      taskId: 'T5',
      workerId: 'W5',
      text: 'Check the usage limit (T5) stopped on Claude Code: Claude Code hit its usage limit. HANDOFF.md is current.',
      options: ['Wait', 'Keep paused'],
      createdAt: NOW,
    },
  ],
  createdAt: 1,
  updatedAt: NOW,
};
const STORED: Record<string, string | null> = {
  'chat-W1': LIVE,
  'chat-W2': LONG,
  'chat-W3': null,
  'chat-W4': HELD,
  'chat-W5': null,
  'chat-W8': DONE,
};

const call = (id: string, n: number, toolName: string, toolArgs: unknown) => ({
  type: 'event.appended',
  event: {
    id: `${id}-${String(n)}`,
    appSessionId: id,
    sourceSessionId: 'primary',
    role: 'primary',
    kind: 'tool_call',
    toolName,
    toolUseId: `${id}-${String(n)}`,
    toolArgs,
    ts: NOW + n,
  },
});

async function open(browser: Browser, mode: 'dark' | 'light') {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.addInitScript({ content: 'window.__name = (value) => value;' });
  await page.addInitScript(
    (mode) => localStorage.setItem('droid-theme', JSON.stringify({ mode })),
    mode,
  );
  const sent: { type: string; appSessionId?: string }[] = [];
  let seq = 0;
  let send = (_event: object): void => {};
  await page.routeWebSocket(
    (to) => to.searchParams.has('bridgeProtocol'),
    (socket) => {
      send = (event) => {
        seq += 1;
        socket.send(
          JSON.stringify({ type: 'events.batch', generation: 'walk', firstSeq: seq, lastSeq: seq, events: [{ seq, event }] }),
        );
      };
      socket.onMessage((message) => {
        const command = JSON.parse(String(message)) as { type: string; requestId?: string; appSessionId?: string };
        sent.push(command);
        const { requestId, appSessionId = '' } = command;
        if (command.type === 'connect') send({ type: 'connection', status: 'connected' });
        else if (command.type === 'projects.list') send({ type: 'projects.snapshot', projects: [PROJECT] });
        else if (command.type === 'sessions.list')
          send({
            type: 'sessions.list',
            sessions: [
              session('lead-1', { projectTools: 'lead-2', title: 'Demo project' }),
              ...TASKS.flatMap((task) =>
                task.workers.map((one) =>
                  session(one.appSessionId, {
                    provider: one.harness,
                    projectTools: 'worker-3',
                    phase: one.state === 'working' ? 'running' : 'completed', streaming: one.state === 'working',
                  }),
                ),
              ),
            ],
          });
        else if (command.type === 'project.plan.read')
          send({
            type: 'project.plan.result',
            requestId,
            ok: true,
            plan: {
              goal: PROJECT.goal,
              tasks: TASKS.map(({ id, title }, order) => ({ id, title, owner: 'worker', harness: 'claude', order, doneWhen: 'It works', assumptions: [] })),
            },
          });
        else if (command.type === 'project.worker.plan.read')
          send(
            appSessionId in STORED
              ? { type: 'project.worker.plan.result', requestId, ok: true, todos: STORED[appSessionId] }
              : { type: 'project.worker.plan.result', requestId, ok: false, error: 'The chat cannot be read.' },
          );
        else if (command.type === 'library.artifact.search')
          send({ type: 'library.artifact.search.result', requestId, artifacts: [] });
        else if (command.type === 'library.snapshot')
          send({ type: 'library.snapshot', requestId, snapshot: {
                artifacts: [],
                memories: [],
                personalReads: [],
                profile: {
                  preferredName: '',
                  howToAddress: '',
                  timezone: 'UTC',
                  roleTitle: '',
                  workingStyle: '',
                  libraryOnlyHarnesses: {
                    claude: false,
                    codex: false,
                    droid: false,
                    opencode: false,
                  },
                  updatedAt: 1,
                },
                headerPreview: {
                  text: '',
                  charCount: 0,
                  charLimit: 2000,
                  approxTokens: 0,
                  includedRuleCount: 0,
                  truncatedRuleCount: 0,
                  topicCounts: [],
                },
                memoryTidy: { enabled: false, pendingCount: 0, threshold: 10 },
              }, });
        else if (command.type === 'session.loadHistory')
          send({
            type: 'session.history',
            appSessionId,
            transcripts: appSessionId === 'chat-W1' ? [call('chat-W1', 3, 'TodoWrite', { todos: LIVE_NEXT }).event] : [],
          });
      });
    },
  );
  await page.goto(url);
  await page.getByTestId('sidebar-project').filter({ hasText: PROJECT.name }).click({ timeout: 90_000 });
  await page.getByTestId('project-task').first().waitFor({ timeout: 90_000 });
  for (const id of ['chat-W1', 'chat-W2', 'chat-W3']) send(call(id, 2, 'Bash', { command: COMMAND }));
  await page.waitForTimeout(400);
  return { page, sent, send: (event: object) => { send(event); } };
}

const row = (page: Page, title: string) => page.getByTestId('project-task').filter({ hasText: title });
const opener = (page: Page, title: string) => row(page, title).locator('button[data-panel-trigger^="task:"]');
const tip = (page: Page) => page.getByRole('tooltip');
const shot = (page: Page, name: string) => page.screenshot({ path: join(out, `${stage}-${name}.png`) });
async function hover(page: Page, title: string) {
  await page.mouse.move(5, 5);
  await tip(page).waitFor({ state: 'detached' });
  const box = await row(page, title).boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + 120, box.y + 12);
  await tip(page).waitFor();
  await page.waitForTimeout(350);
}

const browser = await chromium.launch();
try {
  if (stage === 'before') {
    await Promise.all(
      (['dark', 'light'] as const).map(async (mode) => {
        const { page } = await open(browser, mode);
        await hover(page, '悬停任务显示');
        console.log(mode, 'tip:', await tip(page).innerText());
        console.log(mode, 'row:', await row(page, '悬停任务显示').innerText());
        await shot(page, `${mode}-hover`);
      }),
    );
  } else if (stage === 'reads') {
    const { page, sent } = await open(browser, 'dark');
    const reads = () => sent.filter(({ type }) => type === 'project.worker.plan.read').map(({ appSessionId }) => appSessionId).join(' ');
    console.log('first open:', reads());
    for (let run = 1; run < 4; run += 1) {
      sent.length = 0;
      await opener(page, 'Write the changelog').click();
      await page.getByTestId('project-tasks').waitFor({ state: 'detached' });
      await page.keyboard.press('Escape');
      await page.getByTestId('project-tasks').waitFor();
      await page.waitForTimeout(500);
      console.log('back', run, reads());
    }
  } else if (stage === 'chain') {
    await Promise.all(
      (['dark', 'light'] as const).map(async (mode) => {
        const { page, send } = await open(browser, mode);
        const said = (part: string, run: number) => async (error: Error) => {
          const state = await page.evaluate(() => ({ focus: document.activeElement?.getAttribute('aria-label'), over: [...document.querySelectorAll(':hover')].at(-1)?.outerHTML.slice(0, 120) }));
          console.log(mode, run, part, 'MISSED', error.name, JSON.stringify(state));
        };
        const title = '悬停任务显示';
        for (let run = 0; run < 12; run += 1) {
          send(call('chat-W1', 10 + run, 'TodoWrite', { todos: run % 2 ? LIVE : LIVE_NEXT }));
          await page.mouse.move(5, 5);
          await tip(page).waitFor({ state: 'detached', timeout: 3_000 });
          await row(page, 'Answer a quick').locator('button').last().focus();
          await page.keyboard.press('Shift+Tab');
          await opener(page, title).focus();
          await tip(page).waitFor({ timeout: 2_500 }).catch(said('keyboard', run));
          await page.keyboard.press('Escape');
          await tip(page).waitFor({ state: 'detached', timeout: 3_000 });
          const face = await row(page, title).getByTestId('project-worker').boundingBox();
          const box = await row(page, title).boundingBox();
          assert.ok(face && box);
          await page.mouse.move(face.x + 6, face.y + 6);
          await tip(page).waitFor({ timeout: 2_500 }).catch(said('avatar', run));
          await page.mouse.move(5, 5);
          await tip(page).waitFor({ state: 'detached', timeout: 3_000 });
          await page.mouse.move(box.x + 120, box.y + 12);
          await tip(page).waitFor({ timeout: 2_500 }).catch(said('row', run));
        }
        console.log(mode, 'chain done');
      }),
    );
  } else if (stage === 'miss') {
    await Promise.all(
      (['dark', 'light'] as const).map(async (mode) => {
        const { page } = await open(browser, mode);
        let misses = 0;
        const titles = TASKS.slice(0, 7).map(({ title }) => title);
        for (let run = 0; run < 42; run += 1) {
          const title = titles[run % titles.length];
          await page.mouse.move(5, 5);
          await tip(page).waitFor({ state: 'detached', timeout: 3_000 });
          const box = await row(page, title).boundingBox();
          assert.ok(box);
          await page.mouse.move(box.x + 120, box.y + 12);
          if (!(await tip(page).waitFor({ timeout: 2_500 }).then(() => true, () => false))) {
            misses += 1;
            const over = await page.evaluate(() => [...document.querySelectorAll(':hover')].slice(-2).map((one) => one.outerHTML.slice(0, 160)));
            console.log(mode, run, title, 'missed; over', JSON.stringify(over));
          }
        }
        console.log(mode, 'misses', misses, 'of 42');
      }),
    );
  } else if (stage === 'drift') {
    const { page } = await open(browser, 'light');
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { seen });
      const look = () => {
        const ys = [...document.querySelectorAll('[data-testid="project-task"]')].map((one) => Math.round(one.getBoundingClientRect().y)).join(',');
        if (seen.at(-1)?.split(' ')[1] !== ys) seen.push(`${String(Math.round(performance.now()))} ${ys}`);
        requestAnimationFrame(look);
      };
      look();
    });
    for (let run = 0; run < 12; run += 1) for (const title of ['Write the changelog', 'Read fails']) { await page.mouse.move(5, 5); await page.waitForTimeout(500); const box = await row(page, title).boundingBox(); if (box) await page.mouse.move(box.x + 120, box.y + 12); await page.waitForTimeout(900); }
    console.log(url, (await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).join('\n'));
  } else if (stage === 'loop') {
    await Promise.all(
      (['dark', 'light'] as const).map(async (mode) => {
        const { page, sent } = await open(browser, mode);
        for (let run = 0; run < 15; run += 1) {
          for (const [title, words] of [['Write the changelog', /No steps yet/], ['Read fails', /Couldn.t load/]] as const) {
            await hover(page, title);
            const said = await tip(page).innerText();
            if (!words.test(said))
              console.log(mode, run, title, JSON.stringify(said), 'on', await page.evaluate(() => [document.querySelector('[aria-describedby]')?.getAttribute('aria-label'), [...document.querySelectorAll(':hover')].at(-1)?.getAttribute('aria-label')]), sent.filter(({ appSessionId }) => appSessionId === 'chat-W7').length);
          }
        }
        console.log(mode, 'loop done');
      }),
    );
  } else {
    await Promise.all((['dark', 'light'] as const).map((mode) => walk(mode)));
    console.log('walk passed');
  }
} finally {
  await browser.close();
}

async function walk(mode: 'dark' | 'light') {
  const { page, send, sent } = await open(browser, mode);
  const noCommand = async () => {
    const text = await page.getByTestId('project-tasks').innerText();
    const names = await page.getByTestId('project-tasks').locator('button').evaluateAll((all) => all.map((one) => one.ariaLabel).join('\n'));
    assert.doesNotMatch(text + names + (await tip(page).allInnerTexts()).join(''), /zsh|run-tests|Running/);
  };
  await noCommand();
  // The row names the step the card spins on, though the list is only in the sidecar.
  assert.match(await row(page, '悬停任务显示').innerText(), /实现悬停清单和任务行文字/);
  assert.match(await row(page, 'Migrate thirty').innerText(), /Migration step 25 of 30/);
  assert.match(await row(page, 'Answer a quick').innerText(), /\nWorking/);
  assert.match(await row(page, 'Read fails').innerText(), /\nWorking/);
  await shot(page, `${mode}-rest`);

  await hover(page, '悬停任务显示');
  await noCommand();
  assert.equal(await tip(page).locator('li').count(), 5);
  assert.match(await tip(page).innerText(), /Todo list/);
  await shot(page, `${mode}-hover`);
  // It follows the worker while it is open.
  send(call('chat-W1', 3, 'TodoWrite', { todos: LIVE_NEXT }));
  await page.waitForTimeout(300);
  assert.match(await row(page, '悬停任务显示').innerText(), /隐藏实例走查/);
  assert.equal(await tip(page).locator('li .text-primary').count() > 0, true);

  await hover(page, 'Migrate thirty');
  const card = await tip(page).boundingBox();
  const step = await tip(page).locator('li').nth(24).boundingBox();
  assert.ok(card && step);
  console.log(mode, 'long card height', card.height);
  assert.ok(card.height <= 420, `The card is ${String(card.height)}px tall.`);
  assert.ok(step.y >= card.y && step.y + step.height <= card.y + card.height, 'The current step is out of sight.');
  await shot(page, `${mode}-long`);

  for (const [title, words, name] of [
    ['Answer a quick', /No steps yet/, 'none'],
    ['Publish the package', /Paused[\s\S]*Blocked: the registry needs a token[\s\S]*Draft the release notes/, 'paused'],
    ['Check the usage limit', /Paused[\s\S]*Stopped on Claude Code: Claude Code hit its usage limit[\s\S]*No steps yet/, 'paused-none'],
    ['Write the changelog', /No steps yet/, 'planned'],
    ['Read fails', /Couldn.t load the list/, 'failed'],
  ] as const) {
    await hover(page, title);
    const said = await tip(page).innerText();
    if (!words.test(said))
      console.log(mode, title, JSON.stringify(said), await tip(page).count(), JSON.stringify(sent.filter(({ appSessionId }) => appSessionId === 'chat-W7')), await page.evaluate(() => document.querySelector('[aria-describedby]')?.getAttribute('aria-label')));
    assert.match(said, words);
    await shot(page, `${mode}-${name}`);
  }

  // Keyboard: Tab to the row shows the card at once and describes the button.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  await row(page, 'Answer a quick').locator('button').last().focus();
  await page.keyboard.press('Shift+Tab');
  await tip(page).waitFor({ timeout: 2_000 });
  await tip(page).filter({ hasText: 'No steps yet' }).waitFor({ timeout: 5_000 });
  const described = await page.evaluate(() => {
    const at = document.activeElement;
    const id = at?.getAttribute('aria-describedby');
    return { name: at?.getAttribute('aria-label'), text: id && document.getElementById(id)?.textContent };
  });
  assert.match(described.name ?? '', /Answer a quick question, Working/);
  assert.match(described.text ?? '', /No steps yet/);
  await opener(page, '悬停任务显示').focus();
  await page.waitForTimeout(300);
  assert.match((await tip(page).innerText()), /Todo list/);
  await shot(page, `${mode}-keyboard`);
  await page.keyboard.press('Escape');
  await tip(page).waitFor({ state: 'detached', timeout: 3_000 });

  // The avatar keeps its own tip, and a click under the card opens the task.
  const face = await row(page, '悬停任务显示').getByTestId('project-worker').boundingBox();
  assert.ok(face);
  await page.mouse.move(face.x + 6, face.y + 6);
  await tip(page).filter({ hasText: 'Open Worker W1' }).waitFor({ timeout: 5_000 });
  assert.equal(await tip(page).count(), 1);
  await hover(page, '悬停任务显示');
  const target = await row(page, '悬停任务显示').boundingBox();
  assert.ok(target);
  await page.mouse.click(target.x + 120, target.y + 12);
  await page.getByTestId('project-tasks').waitFor({ state: 'detached', timeout: 5_000 });
  await tip(page).filter({ hasText: 'Todo list' }).waitFor({ state: 'detached', timeout: 3_000 });
  // The worker's page, which the card is to match.
  await page.getByRole('button', { name: /Worker W1/ }).first().click();
  await page.getByTestId('project-worker-detail').waitFor();
  await page.waitForTimeout(500);
  await shot(page, `${mode}-worker-page`);
  console.log(mode, 'worker page', JSON.stringify((await page.getByTestId('project-worker-detail').innerText()).slice(0, 200)));
  assert.equal(await page.getByTestId('worker-steps').locator('li').count(), 5);
  const reads = sent.filter(({ type }) => type === 'project.worker.plan.read');
  console.log(mode, 'plan reads', reads.map(({ appSessionId }) => appSessionId).join(' '));
  await page.close();
}
