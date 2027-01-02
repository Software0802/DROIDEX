// Isolated walkthrough of the Project lead's private memory. Synthetic data in scratch homes only.
//   npx tsx --test --test-name-pattern='^data' tasks/T249/walkthrough.mts   no browser
//   npx tsx --test tasks/T249/walkthrough.mts                               everything
// Screenshots go to test-results/private-memory, which git ignores.
import '../../sidecar/src/testing/isolatedTestEnv.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { chromium, expect, type Page } from '@playwright/test';
import type { ServerEvent } from '@droidex/protocol';
import { preview } from 'vite';
import {
  defaultProdUserDataDir,
  MigrationInterruptedError,
} from '../../sidecar/src/dedicatedDir/index.ts';
import { createProjectCommandHandler } from '../../sidecar/src/projects/bridge.ts';
import { firstMateMemoryPath } from '../../sidecar/src/projects/firstMateDirectory.ts';
import { evaluateFirstMateMemoryBlock } from '../../sidecar/src/projects/firstMateGuard.ts';
import { migrateProjectMemoryToDedicatedRoot } from '../../sidecar/src/projects/firstMateMigration.ts';
import { renderTeam } from '../../sidecar/src/projects/formats.ts';
import { LEAD_SEGMENT_AGE } from '../../sidecar/src/projects/leadSegment.ts';
import { ProjectService } from '../../sidecar/src/projects/ProjectService.ts';
import { FakeFactorySession } from '../../sidecar/src/testing/fakeFactoryRuntime.ts';
import { start, toolCaller } from '../../sidecar/src/testing/leadToolFixture.ts';
import { projectRuntime, runningWorker } from '../../sidecar/src/testing/projectRuntimeFixture.ts';
import { openProject } from '../../tests/integration/projectsFixture.ts';

const PORT = 4150;
const SHOTS = 'test-results/private-memory';
const LEAD_RULE = 'SYNTHETIC-LEAD-ONLY: ask before the release step.';
const SHARED_RULE = 'SYNTHETIC-SHARED: run the checks.';

async function scratch(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-memory-walk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function openChannel(home: string, channel: 'prod' | 'dev') {
  const prod = defaultProdUserDataDir(home, process.platform, {});
  const profileDir = channel === 'prod' ? prod : join(dirname(prod), 'DROIDEX Dev');
  const root = join(profileDir, 'projects');
  const dedicatedRoot = { home, env: {}, profileDir };
  const service = await ProjectService.open(root, () => undefined, undefined, { dedicatedRoot });
  const { id } = await service.create({
    name: 'Synthetic release',
    goal: 'Walk through private memory',
    cwd: home,
    lead: { provider: 'droid' },
  });
  return { service, id, root, dedicatedRoot };
}

/** A Project as an older version left it: lead rules in TEAM.md, no private folder. */
async function legacyProject(home: string) {
  const opened = await openChannel(home, 'dev');
  const { service, id, root, dedicatedRoot } = opened;
  await service.firstMate.onProjectDeleted(id);
  await writeFile(
    join(root, id, 'TEAM.md'),
    renderTeam({ rules: [SHARED_RULE], leadRules: [LEAD_RULE], decisions: [], routing: [] }),
  );
  const interrupt = () =>
    assert.rejects(
      migrateProjectMemoryToDedicatedRoot({
        ...dedicatedRoot,
        projectsDataDir: root,
        projectId: id,
        liveProjects: service.firstMate.liveMigrationPort(),
        hooks: {
          onBeforeStage(stage) {
            if (stage === 'commit') throw new MigrationInterruptedError(stage);
          },
        },
      }),
      MigrationInterruptedError,
    );
  const team = async () => (await service.readFile(id, 'TEAM.md')).content;
  return { ...opened, interrupt, team };
}

test('data: a member gets none of the lead memory, and cannot open it', async (t) => {
  const { h, runtime, projects, id, call, served, worker } = await runningWorker(t);
  await projects.firstMate.write(id, `# Lead\n- ${LEAD_RULE}`);

  const lead = await projects.firstMate.readForLead(id);
  assert.match(lead?.content ?? '', /SYNTHETIC-LEAD-ONLY/);

  const second = new FakeFactorySession('second-worker', {}, h.calls);
  h.runtime.createQueue.push(second);
  await call('start_agent', { ...start, task: 'T2', may_touch: ['notes/**'] });
  await second.waitForPrompts(1);
  await h.waitForIdle();
  for (const prompt of [...worker.prompts, ...second.prompts])
    assert.doesNotMatch(prompt, /SYNTHETIC-LEAD-ONLY|FirstMateMemory/);

  const member = served.get('worker');
  assert.ok(member);
  assert.doesNotMatch(
    await toolCaller(member.server)('read_team', { file: 'all' }),
    /SYNTHETIC-LEAD-ONLY/,
  );
  const folder = projects.firstMate.directory.projectDirOf(id);
  assert.ok(folder);
  const file = firstMateMemoryPath(folder);
  const block = evaluateFirstMateMemoryBlock(
    {
      confirmationType: 'other',
      request: {
        requestId: 'walk',
        appSessionId: 'second-worker',
        kind: 'other',
        title: 'Read',
        detail: file,
        canAlwaysAllow: false,
        raw: { toolName: 'Read', input: { file_path: file } },
      },
    },
    { cwd: h.home },
  );
  assert.ok(block);
  runtime.close();
});

for (const due of ['fifteen compactions', 'three days'] as const)
  test(`data: after ${due} the memory is tidied and the renewed lead gets it`, async (t) => {
    const { h, runtime, projects, id, historyLoaded } = await projectRuntime();
    t.after(async () => {
      runtime.close();
      await h.dispose();
    });
    h.runtime.createQueue.push(new FakeFactorySession(`old-${due}`, {}, h.calls));
    historyLoaded.resolve();
    await runtime.start();
    const receipt = await runtime.deliver(id, 'Start', () => true);
    assert.equal(receipt.status, 'accepted');
    await receipt.settled;
    const appSessionId = projects.read(id).lead.appSessionId;
    const summary = appSessionId && h.manager.registry.getCanonicalSummary(appSessionId);
    assert.ok(summary);
    await projects.firstMate.write(id, `- ${LEAD_RULE}`);
    const tidy = t.mock.method(projects.memory, 'expireLeadMemory');
    const next = new FakeFactorySession(`new-${due}`, {}, h.calls);

    if (due === 'fifteen compactions') {
      for (let n = 1; n <= 14; n += 1)
        await runtime.notifyCompaction(appSessionId, `c-${String(n)}`);
      await h.handle({ type: 'session.send', appSessionId, text: 'After fourteen' });
      assert.equal(tidy.mock.callCount(), 0, 'fourteen compactions are not enough');
      h.runtime.createQueue.push(next);
      await runtime.notifyCompaction(appSessionId, 'c-15');
    } else {
      h.runtime.createQueue.push(next);
      await projects.leadSessions.editLeadSegment(
        id,
        summary,
        () => true,
        (segment, now) => ({ ...segment, startedAt: now - LEAD_SEGMENT_AGE }),
      );
    }
    await h.handle({ type: 'session.send', appSessionId, text: 'Continue' });
    assert.equal(tidy.mock.callCount(), 1);
    const renewed = h.manager.registry.getCanonicalSummary(appSessionId);
    assert.equal(renewed?.providerSessionId, `new-${due}`);
    assert.match(next.prompts[0], /SYNTHETIC-LEAD-ONLY/);
  });

test('data: production and Dev keep separate folders for a Project of the same name', async (t) => {
  const home = await scratch(t);
  const prod = await openChannel(home, 'prod');
  const dev = await openChannel(home, 'dev');
  await prod.service.firstMate.write(prod.id, 'production text');
  await dev.service.firstMate.write(dev.id, 'dev text');

  const prodFile = join(home, '.droidex', 'project', 'Synthetic release', 'FirstMateMemory.md');
  const devFile = join(home, '.droidex/profiles/dev/project/Synthetic release/FirstMateMemory.md');
  assert.match(await readFile(prodFile, 'utf8'), /production text/);
  assert.match(await readFile(devFile, 'utf8'), /dev text/);

  await dev.service.firstMate.write(dev.id, 'dev text, second edit');
  await dev.service.firstMate.onProjectDeleted(dev.id);
  assert.match(await readFile(prodFile, 'utf8'), /production text/);
  await assert.rejects(readFile(devFile));
});

test('data: an interrupted move resumes, and its undo restores the old rules', async (t) => {
  const project = await legacyProject(await scratch(t));
  const before = await project.team();
  await project.interrupt();
  assert.equal(await project.team(), before, 'the old file is untouched until the move commits');
  assert.equal((await project.service.firstMate.readForUser(project.id)).migrationNeeded, true);
  const handled: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects: project.service, runtime: {} as never }),
    (event) => handled.push(event),
  );
  await handle({ type: 'project.memory_migration.run', requestId: 'run', projectId: project.id });
  assert.match(JSON.stringify(handled.at(-1)), /"status":"completed"/);
  assert.doesNotMatch(await project.team(), /SYNTHETIC-LEAD-ONLY/);
  await handle({ type: 'project.memory_migration.undo', requestId: 'undo', projectId: project.id });
  assert.match(JSON.stringify(handled.at(-1)), /"status":"undone"/);
  assert.match(await project.team(), /SYNTHETIC-LEAD-ONLY/);
});

/** Answers the Memory page from the real command handler; the fixture keeps the rest. */
async function connect(page: Page, service: ProjectService) {
  let bridge: Awaited<ReturnType<typeof openProject>> | undefined;
  const waiting: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects: service, runtime: {} as never }),
    (event) => {
      if (bridge) bridge.emit(event);
      else waiting.push(event);
    },
  );
  const route = page.routeWebSocket.bind(page);
  page.routeWebSocket = (url, handler) =>
    route(url, (socket) => {
      const listen = socket.onMessage.bind(socket);
      socket.onMessage = (listener) => {
        listen((message) => {
          const command = JSON.parse(String(message)) as { type: string };
          if (/^project\.(context|memory_migration)\./.test(command.type)) void handle(command);
          else listener(message);
        });
      };
      return handler(socket);
    });
  return async (project: Parameters<typeof openProject>[1]) => {
    bridge = await openProject(page, project);
    for (const event of waiting.splice(0)) bridge.emit(event);
    return bridge;
  };
}

/** Moves keyboard focus forward until it lands on the button, as a user without a mouse would. */
async function press(page: Page, name: string) {
  const button = page
    .getByRole('region', { name: 'First Mate memory' })
    .getByRole('button', { name, exact: true });
  await expect(button).toBeEnabled();
  for (let step = 0; step < 60; step += 1) {
    if (await button.evaluate((element) => element === document.activeElement)) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('Tab');
  }
  assert.fail(`${name} cannot be reached with Tab`);
}

test('page: view, edit, limit, move and undo, in light and dark, by keyboard', async (t) => {
  await mkdir(SHOTS, { recursive: true });
  // Serves the build in dist/; run `npx vite build` first.
  const server = await preview({
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: PORT, strictPort: true },
  });
  t.after(() => server.close());
  process.env.DROIDEX_TEST_URL = `http://127.0.0.1:${String(PORT)}/`;
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-mock-keychain'],
  });
  t.after(() => browser.close());

  for (const theme of ['light', 'dark'] as const) {
    const project = await legacyProject(await scratch(t));
    const { service, id } = project;
    await project.interrupt();

    const page = await browser.newPage({
      viewport: { width: 1370, height: 960 },
      colorScheme: theme,
    });
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    await page.addInitScript((mode) => {
      localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
    }, theme);
    const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${theme}-${name}.png`) });
    const open = await connect(page, service);
    await open({ project: service.read(id) });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    await page.getByRole('button', { name: 'Project options' }).click();
    await page.getByRole('menuitem', { name: /settings/i }).click();
    await page.getByRole('navigation', { name: 'Settings' }).getByText('Memory').click();
    const section = page.getByRole('region', { name: 'First Mate memory' });
    const body = page.getByTestId('first-mate-memory-body');
    const count = page.getByTestId('first-mate-char-count');
    await expect(section).toContainText('~/.droidex/profiles/dev/project/Synthetic release');
    await shot('1-before-move');

    // The move was interrupted before it committed: preview it, then finish it.
    await press(page, 'Preview legacy migration');
    await expect(section).toContainText('SYNTHETIC-LEAD-ONLY');
    await shot('2-preview');
    await press(page, 'Migrate legacy memory');
    await expect(section.getByRole('status')).toHaveText('Legacy memory migrated.');
    await expect(body).toContainText('SYNTHETIC-LEAD-ONLY');
    assert.doesNotMatch(await project.team(), /SYNTHETIC-LEAD-ONLY/);
    await shot('3-moved');

    await press(page, 'Undo migration');
    await expect(section.getByRole('status')).toContainText('Restored 1 Project(s)');
    assert.match(await project.team(), /SYNTHETIC-LEAD-ONLY/);
    await shot('4-undone');

    await press(page, 'Preview legacy migration');
    await press(page, 'Migrate legacy memory');
    await expect(body).toContainText('SYNTHETIC-LEAD-ONLY');

    // One character over the limit, in characters that take two UTF-16 units each.
    await press(page, 'Edit');
    const editor = page.getByRole('textbox', { name: /Lead private memory/ });
    await expect(editor).toBeFocused();
    await editor.fill('😀'.repeat(2_001));
    await expect(count).toHaveText('2,001 / 2,000 chars');
    await expect(section.getByRole('alert')).toContainText('Shorten the text before saving');
    await expect(section.getByRole('button', { name: 'Save' })).toBeDisabled();
    await shot('5-over-limit');
    await assert.rejects(service.firstMate.write(id, '😀'.repeat(2_001)), /2,?000/);
    assert.match((await service.firstMate.readForLead(id))?.content ?? '', /SYNTHETIC-LEAD-ONLY/);

    await editor.fill('😀'.repeat(2_000));
    await expect(section.getByRole('alert')).toHaveCount(0);
    await press(page, 'Save');
    await expect(body).toHaveText('😀'.repeat(2_000));
    await expect(count).toHaveText('2,000 / 2,000 chars');
    assert.equal((await service.firstMate.readForLead(id))?.content.trim(), '😀'.repeat(2_000));
    const overflow = await section.evaluate((box) => box.scrollWidth - box.clientWidth);
    assert.ok(overflow <= 0, `the section overflows by ${String(overflow)}px`);
    await shot('6-saved-at-limit');

    // The edit above is newer than the move, so the page offers an export instead.
    await press(page, 'Undo migration');
    await expect(section.getByRole('alert')).toContainText('Export a private backup instead');
    await shot('7-undo-refused');
    await press(page, 'Export private backup');
    await expect(section.getByRole('status')).toContainText('Private backup saved to');

    assert.deepEqual(problems, []);
    await page.close();
  }
  t.diagnostic(`${String((await readdir(SHOTS)).length)} screenshots in ${SHOTS}`);
});
