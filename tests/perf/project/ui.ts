// The app's part of the Project perf scenario: the built renderer in headless
// Chromium, fed by a bridge that holds ten Projects in memory.

import type { Browser, Page } from '@playwright/test';
import type { ProjectView } from '@droidex/protocol';
import { quantile } from './sidecar';

const NOW = Date.now();
/** The Project of 200 tasks that is switched to and measured. */
const LARGE = 1;

const session = (id: string, patch: Record<string, unknown>) => ({
  appSessionId: id,
  provider: 'droid',
  providerSessionId: id,
  sessionPurpose: 'chat',
  interactionMode: 'auto',
  role: 'primary',
  title: 'Chat',
  goal: '',
  cwd: '',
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

function project(index: number, count: number): ProjectView {
  return {
    id: `p${String(index)}`,
    name: `Project ${String(index)}`,
    goal: `Goal ${String(index)}`,
    cwd: `/repo${String(index)}`,
    folder: `/projects/p${String(index)}`,
    lead: { provider: 'droid', appSessionId: `lead-${String(index)}` },
    waiting: [],
    createdAt: 1,
    updatedAt: NOW,
    tasks: Array.from({ length: count }, (_, k) => {
      const state = k < count * 0.7 ? 'done' : k < count * 0.75 ? 'working' : 'planned';
      return {
        id: `T${String(k + 1)}`,
        title: `Task ${String(k + 1)} of project ${String(index)}`,
        state,
        ...(state === 'done'
          ? { resolvedSummary: 'Checked and merged', resolvedAt: NOW - k * 1000 }
          : {}),
        workers:
          state === 'planned'
            ? []
            : [
                {
                  id: `W${String(k + 1)}`,
                  title: `Task ${String(k + 1)}`,
                  label: 'builder',
                  harness: 'droid',
                  appSessionId: `w-${String(index)}-${String(k)}`,
                  state: state === 'done' ? 'done' : 'working',
                  lastReport: 'Built it and ran the check',
                  reportedAt: NOW - k * 1000,
                },
              ],
      };
    }),
  };
}

const transcript = (index: string) =>
  Array.from({ length: 200 }, (_, k) => ({
    id: `e${index}-${String(k)}`,
    appSessionId: `lead-${index}`,
    ts: NOW - (200 - k) * 1000,
    timestamp: NOW,
    kind: 'text',
    role: k % 4 ? 'assistant' : 'user',
    text: `Line ${String(k)} of lead ${index}. `.repeat(8),
  }));

async function serveProjects(page: Page, projects: ProjectView[]) {
  let seq = 0;
  let send = (_event: object): void => {
    throw new Error('The app never connected.');
  };
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      send = (event) => {
        seq += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'perf',
            firstSeq: seq,
            lastSeq: seq,
            events: [{ seq, event }],
          }),
        );
      };
      socket.onMessage((message) => {
        const command = JSON.parse(String(message)) as {
          type: string;
          requestId?: string;
          projectId?: string;
          appSessionId?: string;
        };
        if (command.type === 'connect') send({ type: 'connection', status: 'connected' });
        else if (command.type === 'projects.list') send({ type: 'projects.snapshot', projects });
        else if (command.type === 'sessions.list')
          send({
            type: 'sessions.list',
            sessions: projects.flatMap((one, i) => [
              session(`lead-${String(i)}`, { projectTools: 'lead', title: one.name }),
              ...one.tasks.flatMap((task) =>
                task.workers.map((worker) =>
                  session(worker.appSessionId ?? '', {
                    projectTools: worker.id,
                    title: worker.title,
                    phase: worker.state === 'done' ? 'completed' : 'running',
                  }),
                ),
              ),
            ]),
          });
        else if (command.type === 'project.plan.read') {
          const one = projects.find(({ id }) => id === command.projectId);
          send({
            type: 'project.plan.result',
            requestId: command.requestId,
            ok: true,
            plan: {
              goal: one?.goal,
              tasks: one?.tasks.map(({ id, title }, order) => ({
                id,
                title,
                owner: 'worker',
                harness: 'droid',
                order,
                doneWhen: 'Tests pass',
                assumptions: [],
              })),
            },
          });
        } else if (command.type === 'session.loadHistory') {
          const lead = command.appSessionId?.split('lead-')[1];
          if (lead)
            send({
              type: 'session.history',
              appSessionId: command.appSessionId,
              transcripts: transcript(lead),
            });
        }
      });
    },
  );
  return (event: object) => {
    send(event);
  };
}

/** Clicks a Project's sidebar row and times until the panel lists its tasks, two frames after. */
const open = (page: Page, index: number) =>
  page.evaluate(async (index) => {
    const name = new RegExp(`Project ${String(index)}(?!\\d)`);
    const row = [...document.querySelectorAll('[data-testid="sidebar-project"]')].find((entry) =>
      name.test(entry.textContent ?? ''),
    );
    if (!row) throw new Error(`No sidebar row for Project ${String(index)}.`);
    const start = performance.now();
    (row.querySelector<HTMLElement>('button') ?? (row as HTMLElement)).click();
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const shown = () => document.querySelector('[data-testid="project-tasks"]')?.textContent ?? '';
    while (!new RegExp(`of project ${String(index)}(?!\\d)`).test(shown())) {
      if (performance.now() - start > 8_000) throw new Error('The tasks never showed.');
      await frame();
    }
    await frame();
    await frame();
    return performance.now() - start;
  }, index);

export async function measureUi(browser: Browser, url: string) {
  const projects = [
    project(0, 200),
    project(LARGE, 200),
    project(2, 50),
    ...Array.from({ length: 7 }, (_, i) => project(i + 3, 20)),
  ];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // tsx names the functions inside an evaluated callback through this helper.
  await page.addInitScript({ content: 'window.__name = (value) => value;' });
  await page.addInitScript(() => {
    const long: number[] = [];
    Object.assign(window, { longTasks: long });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) long.push(entry.duration);
    }).observe({ entryTypes: ['longtask'] });
  });
  const send = await serveProjects(page, projects);
  await page.goto(url);
  await page.getByTestId('sidebar-project').first().waitFor();
  const firstOpenMs = await open(page, 3);

  const switches: number[] = [];
  for (let run = 0; run < 20; run += 1) {
    await open(page, 0);
    switches.push(await open(page, LARGE));
  }

  // Every group open, then the most rows any scroll position mounts.
  const list = page.getByTestId('project-tasks');
  for (const fold of await list.locator('h3 button[aria-expanded="false"]').all())
    await fold.click();
  let mountedRows = 0;
  let nodes = 0;
  for (const share of [0, 0.25, 0.5, 0.75, 1]) {
    await list.evaluate((element, share) => {
      element.scrollTop = (element.scrollHeight - element.clientHeight) * share;
    }, share);
    await page.waitForTimeout(150);
    mountedRows = Math.max(mountedRows, await page.getByTestId('project-task').count());
    nodes = Math.max(nodes, await list.locator('*').count());
  }

  // One worker reports; only its own row may change.
  await list.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.waitForTimeout(300);
  const working = (await page.getByTestId('project-task').allTextContents()).findIndex((text) =>
    text.includes('of project 1'),
  );
  if (working < 0) throw new Error('No task row is mounted.');
  await list.evaluate((element) => {
    const changed = new Set<Element>();
    Object.assign(window, { changedRows: changed });
    new MutationObserver((mutations) => {
      for (const { target } of mutations) {
        const from = target instanceof Element ? target : target.parentElement;
        const row = from?.closest('[data-testid="project-task"]');
        if (row) changed.add(row);
      }
    }).observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const large = projects[LARGE];
  const report = (step: number) => {
    projects[LARGE] = {
      ...large,
      updatedAt: NOW + step,
      tasks: large.tasks.map((task, i) =>
        i === 142 ? { ...task, workers: [{ ...task.workers[0], changedFiles: step }] } : task,
      ),
    };
    send({ type: 'projects.snapshot', projects });
  };
  report(1);
  await page.waitForTimeout(300);
  const changed = await page.evaluate(() =>
    [...(window as unknown as { changedRows: Set<Element> }).changedRows].map(
      (row) => row.textContent ?? '',
    ),
  );
  // Without this, a report that never reached a mounted row would pass.
  if (!changed.some((text) => text.includes('Task 143 of')))
    throw new Error('The reporting worker’s own row did not change.');
  const otherRowsChanged = changed.filter((text) => !text.includes('Task 143 of')).length;

  await page.evaluate(() => {
    (window as unknown as { longTasks: number[] }).longTasks.length = 0;
  });
  for (let step = 2; step < 52; step += 1) {
    report(step);
    await page.waitForTimeout(20);
  }
  const longTasks = await page.evaluate(
    () => (window as unknown as { longTasks: number[] }).longTasks.length,
  );
  await page.close();
  if (errors.length) throw new Error(`The page threw: ${errors[0]}`);
  return {
    firstOpenMs,
    switchP50Ms: quantile(switches, 0.5),
    switchP95Ms: quantile(switches, 0.95),
    mountedRows,
    nodes,
    otherRowsChanged,
    longTasks,
  };
}
