// Headless walk of the Tasks page with a stand-in bridge: no sidecar, no user data.
// Usage: npx tsx tasks/T146/walk.mts <before|after> <url>
import { chromium, type Page } from 'playwright-core';
import type { ClientCommand, ProjectView, ServerEvent, ProjectOverviewView } from '@droidex/protocol';
import { session } from '../../tests/fixtures/automationFixtures';
import { sampleDetail } from '../../src/features/projects/projectPanelFixtures';

const [label, url] = process.argv.slice(2);
const MIN = 60_000;
const now = Date.now();
const GOAL = 'Ship the offline export and keep it fast on old laptops';
const BRANCH = 'integration/offline-export';

const overview = (extra: Partial<ProjectOverviewView> = {}): ProjectOverviewView => ({
  protocolVersion: 2,
  conditionsSatisfied: 0,
  conditionsTotal: 0,
  nextWaitTarget: { kind: 'worker', label: 'Draw the memory page', etaMs: null, etaUnknown: true },
  needsUserDecision: false,
  activeRestrictionCount: 0,
  ruleRevision: 1,
  hasNewCommitsAfterVerification: false,
  quarantinedCount: 0,
  downgradeProtected: false,
  ...extra,
});

const worker = (id: string, title: string, harness: 'claude' | 'codex', state: string, extra = {}) => ({
  id, title, label: 'builder', harness, appSessionId: `worker-${id}`, state, reportedAt: now - 9 * MIN, ...extra,
});

function project(view: ProjectOverviewView, extra: Partial<ProjectView> = {}): ProjectView {
  return {
    id: 'offline', name: 'Offline export', goal: GOAL, cwd: '/repo', folder: '/projects/offline',
    integrationBranch: BRANCH,
    lead: { provider: 'claude', appSessionId: 'lead-1' },
    tasks: [
      { id: 'T1', title: 'Bundle the fonts', state: 'done', resolvedSummary: 'Fonts ship with the app', resolvedAt: now - 90 * MIN, workers: [worker('W1', 'Bundle the fonts', 'claude', 'done')] },
      { id: 'T2', title: 'Choose the export format', state: 'working', workers: [worker('W2', 'Choose the export format', 'codex', 'paused', { changedFiles: 12 })] },
      { id: 'T3', title: 'Draw the memory page', state: 'working', workers: [worker('W3', 'Draw the memory page', 'claude', 'working')] },
      { id: 'T4', title: 'Measure the first open', state: 'planned', dependsOn: ['T3'], waitsFor: ['T3'], workers: [] },
    ],
    waiting: [{ id: 'q1', kind: 'question', taskId: 'T2', workerId: 'W2', text: 'PDF or PNG for the export?', options: ['PDF', 'PNG'], createdAt: now - 5 * MIN }],
    overview: view,
    createdAt: now - 500 * MIN, updatedAt: now,
    ...extra,
  } as ProjectView;
}

const CASES: Record<string, { project: ProjectView; outputs: number }> = {
  none: { project: project(overview()), outputs: 6 },
  restricted: { project: project(overview({ activeRestrictionCount: 2 })), outputs: 6 },
  confirm: { project: project(overview({ activeRestrictionCount: 1, needsUserDecision: true }), { waiting: [] }), outputs: 6 },
  failed: { project: project(overview({ activeRestrictionCount: 1, unsavedRestrictionHold: 'Disk full' })), outputs: 6 },
  'none-no-outputs': { project: project(overview()), outputs: 0 },
  'restricted-no-outputs': { project: project(overview({ activeRestrictionCount: 1 })), outputs: 0 },
  'no-tasks': { project: project(overview(), { tasks: [], waiting: [] }), outputs: 0 },
};

const artifact = (index: number) => ({
  id: `art-${index}`, title: ['Release notes', 'Font sizes', 'Export format', 'Speed report', 'Walkthrough', 'Open points'][index],
  kind: 'doc', currentVersion: 1, tags: ['project:offline', 'report'], pinned: false, archived: false, scope: 'project',
  previewText: 'What changed and how it was checked, in a few short lines.',
  appSessionId: 'lead-1', createdAt: now - index * 20 * MIN, updatedAt: now - index * 20 * MIN,
});

const sent: Record<string, number> = {};
async function serve(page: Page, { project, outputs }: (typeof CASES)[string]) {
  let seq = 0;
  await page.routeWebSocket((u) => u.searchParams.has('bridgeProtocol'), (socket) => {
    const send = (event: unknown) => {
      seq++;
      socket.send(JSON.stringify({ type: 'events.batch', generation: 'walk', firstSeq: seq, lastSeq: seq, events: [{ seq, event: event as ServerEvent }] }));
    };
    socket.onMessage((message) => {
      if (typeof message !== 'string') return;
      const command = JSON.parse(message) as ClientCommand & { requestId: string };
      sent[command.type] = (sent[command.type] ?? 0) + 1;
      const { requestId } = command;
      const ok = (type: string, body: object) => send({ type, requestId, ok: true, ...body });
      const artifacts = Array.from({ length: outputs }, (_, i) => artifact(i));
      switch (command.type as string) {
        case 'connect': return send({ type: 'connection', status: 'connected' });
        case 'sessions.list': return send({ type: 'sessions.list', sessions: [{ ...session, appSessionId: 'lead-1', provider: 'claude', projectTools: 'lead-11', title: 'Lead', cwd: '/repo' }] });
        case 'projects.list': return send({ type: 'projects.snapshot', projects: [project] });
        case 'project.plan.read': return ok('project.plan.result', { plan: { goal: GOAL, tasks: project.tasks.map(({ id, title }, order) => ({ id, title, owner: 'worker', order, doneWhen: 'It opens offline', assumptions: [] })) } });
        case 'project.detail.read': return ok('project.detail.result', { detail: { ...sampleDetail(), projectId: project.id } });
        case 'project.environment.read': return ok('project.environment.result', { environment: { folder: '/repo', branch: BRANCH, branches: ['refs/heads/main'], folders: [], copies: [] } });
        case 'project.context.read': return ok('project.context.result', { context: { tidy: { removed: [] }, tokens: 10, teamVersion: 'v1', instructions: '', memory: ['Fonts come from the app bundle.'], every: [], notes: [] } });
        case 'session.loadHistory': return send({ type: 'session.history', appSessionId: (command as { appSessionId?: string }).appSessionId, transcripts: [] });
        case 'library.artifact.search': return send({ type: 'library.artifact.search.result', requestId, artifacts });
        case 'library.snapshot': return send({ type: 'library.snapshot', requestId, snapshot: { artifacts, memories: [], personalReads: [], profile: { preferredName: '', howToAddress: '', timezone: 'UTC', roleTitle: '', workingStyle: '', libraryOnlyHarnesses: { claude: false, codex: false, droid: false, opencode: false }, updatedAt: 1 }, headerPreview: { text: '', charCount: 0, charLimit: 2000, approxTokens: 0, includedRuleCount: 0, truncatedRuleCount: 0, topicCounts: [] }, memoryTidy: { enabled: false, pendingCount: 0, threshold: 10 } } });
        default:
          if (process.env.TRACE) console.log('unanswered', JSON.stringify(command).slice(0, 200));
      }
    });
  });
}

if (process.env.CHECK) {
  const { projectViewSchema } = await import('@droidex/protocol/wire');
  for (const [name, { project }] of Object.entries(CASES)) console.log(name, JSON.stringify(projectViewSchema.safeParse(project).error?.issues ?? 'ok'));
  process.exit();
}
async function steps(page: Page, at: string) {
  const said: string[] = [];
  const check = (what: string, ok: boolean) => said.push(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  const shot = (name: string) => page.screenshot({ path: `tasks/T146/shots/${label}-${name}-${at}.png` });
  const row = page.getByTestId('project-restriction-notice');
  const focusedTrigger = () => page.evaluate(() => document.activeElement?.closest('[data-panel-trigger]')?.getAttribute('data-panel-trigger'));

  await row.focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('project-detail-view').waitFor();
  check('Enter on the row opens Project details on Restrictions', (await page.getByRole('tab', { name: 'Restrictions' }).getAttribute('aria-selected')) === 'true');
  check('the failed save can be retried there', await page.getByRole('button', { name: 'Retry save' }).isVisible());
  await shot('details-restrictions');
  await page.keyboard.press('Escape');
  await row.waitFor();
  check('Escape comes back with focus on the row', (await focusedTrigger()) === 'restrictions');

  const done = page.locator('h3 button', { hasText: 'Done' });
  const before = await page.getByTestId('project-task').count();
  const open = await done.getAttribute('aria-expanded');
  await done.click();
  check('Done folds', (await done.getAttribute('aria-expanded')) !== open && (await page.getByTestId('project-task').count()) === before - 1);
  await page.getByRole('button', { name: /Draw the memory page, / }).first().click();
  await page.getByRole('button', { name: 'Conditions and evidence' }).click();
  check('a task still opens Conditions', (await page.getByRole('tab', { name: 'Conditions' }).getAttribute('aria-selected')) === 'true');
  await page.keyboard.press('Escape');
  check('Escape goes back to the task, on its button', (await focusedTrigger()) === 'conditions');
  await page.keyboard.press('Escape');
  await row.waitFor();
  check('Done is still folded after coming back', (await done.getAttribute('aria-expanded')) === 'false');

  await page.getByRole('button', { name: /^Needs you: / }).click();
  await page.waitForTimeout(200);
  check('the bell focuses the Needs you group', (await page.evaluate(() => document.activeElement?.textContent ?? '')).startsWith('Needs you'));

  await page.getByRole('button', { name: 'Project options' }).click();
  await page.getByRole('menuitem', { name: /settings/i }).click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Environment' }).filter({ hasText: 'Notifications' });
  await dialog.waitFor();
  for (const [section, wanted] of [['Memory', GOAL], ['Environment', BRANCH]]) {
    await dialog.getByRole('button', { name: section }).or(dialog.getByRole('tab', { name: section })).first().click();
    await page.waitForTimeout(300);
    const text = await dialog.evaluate((d) => d.innerText + [...d.querySelectorAll('textarea')].map((t) => t.value).join(' '));
    check(`settings, ${section} shows "${wanted}"`, text.includes(wanted));
    await shot(`settings-${section.toLowerCase()}`);
  }
  console.log(`steps ${at}\n  ${said.join('\n  ')}`);
}

const browser = await chromium.launch({ headless: true });
const only = process.env.ONLY?.split(',');
const jobs: (() => Promise<void>)[] = [];
try {
  for (const theme of ['dark', 'light'] as const)
    for (const [size, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }))
      for (const [name, data] of Object.entries(CASES)) {
        if (only && !only.includes(name)) continue;
        jobs.push(async () => {
        const page = await browser.newPage({ viewport, colorScheme: theme, reducedMotion: 'reduce' });
        page.setDefaultTimeout(10_000);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.addInitScript((mode) => {
          localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
        }, 'system');
        await serve(page, data);
        await page.goto(url);
        // On a phone the sidebar is a drawer off screen, so its row is clicked in the page.
        await page.getByTestId('sidebar-project').first().evaluate((row) => (row as HTMLElement).click());
        if (size === 'phone') await page.getByRole('tab', { name: /^Tasks/ }).click();
        const tasks = page.getByTestId('project-tasks');
        await tasks.waitFor();
        await page.waitForTimeout(700);
        await page.screenshot({ path: `tasks/T146/shots/${label}-${name}-${size}-${theme}.png` });
        const text = (await tasks.innerText()).replace(/\s+/g, ' ').slice(0, 260);
        console.log(`${label} ${name} ${size} ${theme} [${await page.evaluate(() => document.documentElement.dataset.theme)}] errors=${errors.length}\n   ${text}`);
        if (errors.length) console.log(errors);
        if (process.env.STEPS && name === 'failed') await steps(page, `${size}-${theme}`);
        await page.close();
        });
      }
  // Four pages at a time keeps the run short without loading the machine.
  await Promise.all([0, 1, 2, 3].map(async () => { for (let job = jobs.shift(); job; job = jobs.shift()) await job(); }));
} finally {
  await browser.close();
}
if (process.env.TRACE) console.log(sent);
