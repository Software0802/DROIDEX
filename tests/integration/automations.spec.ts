import { expect, test, type Locator, type Page } from '@playwright/test';

import type {
  Automation,
  AutomationRun,
  AutomationSnapshot,
  ServerEvent,
  SessionSummary,
} from '@droidex/protocol';
import { automationCommandSchema } from '@droidex/protocol/wire';
import { defaultAutomationDraft } from '../../src/features/automations/schedule';
import { automationBridge, scheduledPrompt, session } from '../fixtures/automationFixtures';
import { pasteAttachment } from './pasteAttachment';

const DST_NOW = Date.parse('2027-03-13T17:00:00Z');

// The chat's own sidebar row, not the first text that happens to match: the
// open chat's header carries the same title.
async function openChat(page: Page, title: string) {
  await page.getByTestId('session-row').filter({ hasText: title }).first().click();
}

async function openConversation(page: Page) {
  await page.goto('/');
  await openChat(page, session.title);
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
}

// Scheduling lives in the draft's right-click menu.
async function openSchedule(page: Page) {
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Schedule prompt…' }).click();
}

async function setScheduleTime(surface: Locator, hour: string, minute = '00') {
  await surface.getByRole('textbox', { name: 'Hour', exact: true }).fill(hour);
  const minutes = surface.getByRole('textbox', { name: 'Minute', exact: true });
  await minutes.fill(minute);
  await minutes.press('Tab');
}

function submittedInstant(command: unknown) {
  const mutation = automationCommandSchema.parse(command);
  if (
    mutation.type !== 'automations.update' &&
    mutation.type !== 'automations.create' &&
    mutation.type !== 'automations.confirmProposal'
  ) {
    throw new Error('Expected a schedule submission command.');
  }
  const schedule =
    mutation.type === 'automations.update' ? mutation.patch.schedule : mutation.input?.schedule;
  if (schedule?.kind !== 'once') throw new Error('Expected a one-time schedule command.');
  return new Date(schedule.runAt).toISOString();
}

test.describe('one-time DST-gap schedules', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('Send later blocks nonexistent local time and submits the corrected instant', async ({
    page,
  }) => {
    await page.clock.setFixedTime(DST_NOW);
    const backend = await automationBridge(page, [], [session], { now: DST_NOW });
    await openConversation(page);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Continue after DST');
    await openSchedule(page);
    const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
    const date = dialog.getByRole('textbox', { name: 'Date, year month day' });
    await date.fill('2027-03-14');
    await date.press('Tab');
    await setScheduleTime(dialog, '03');
    await setScheduleTime(dialog, '02');
    await expect(dialog.getByRole('alert')).toContainText('does not exist');
    const submit = dialog.getByRole('button', { name: 'Schedule prompt', exact: true });
    await expect(submit).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Minute', exact: true }).press('Enter');
    await dialog.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
    expect(backend.requests).toEqual([]);
    await dialog.getByRole('button', { name: 'Tomorrow, 9 AM', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: 'Hour', exact: true })).toHaveValue('09');
    await expect(submit).toBeEnabled();
    await setScheduleTime(dialog, '04', '15');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect.poll(() => backend.requests.length).toBe(1);
    expect(backend.requests[0]).toMatchObject({
      type: 'automations.create',
      input: {
        target: { kind: 'existing-session', appSessionId: session.appSessionId },
      },
    });
    expect(submittedInstant(backend.requests[0])).toBe('2027-03-14T08:15:00.000Z');
    backend.settle(true);
    await expect(dialog).toHaveCount(0);
  });
});

test('scheduling targets the original conversation and preserves drafts until acknowledged', async ({
  page,
}) => {
  const backend = await automationBridge(page);
  await openConversation(page);
  const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await composer.fill('Continue once the limit resets');
  await composer.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Schedule prompt…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
  await expect(dialog).toContainText('Continue the review');
  await dialog.getByRole('button', { name: 'Tomorrow, 9 AM' }).click();
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  expect(backend.requests[0]).toMatchObject({
    type: 'automations.create',
    input: {
      target: { kind: 'existing-session', appSessionId: session.appSessionId },
      prompt: 'Continue once the limit resets',
      files: [],
      schedule: { kind: 'once' },
    },
  });
  await expect(composer).toHaveText('Continue once the limit resets');
  backend.settle(false);
  await expect(dialog.getByRole('alert')).toContainText('attachment could not be saved');
  await expect(composer).toHaveText('Continue once the limit resets');
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(2);
  await composer.fill('Keep this newer draft');
  backend.settle(true);
  await expect(dialog).toHaveCount(0);
  await expect(composer).toHaveText('Keep this newer draft');
  const scheduled = page.getByRole('region', { name: 'Scheduled prompts', exact: true });
  await expect(scheduled).toContainText('Continue once the limit resets');
  await expect(scheduled).toContainText('Once ·');
  await page.getByTestId('automations-nav').click();
  await expect(page.getByText('Continue once the limit resets', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open target conversation' })).toBeAttached();
});

test('switching chats after create keeps the acknowledgement scoped to its original target', async ({
  page,
}) => {
  const otherSession = { ...session, appSessionId: 'other-target', title: 'Review the design' };
  const backend = await automationBridge(page, [], [session, otherSession]);
  await openConversation(page);
  const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await composer.fill('Continue the original review later');
  await openSchedule(page);
  const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  await openChat(page, otherSession.title);
  await expect(dialog).toHaveCount(0);
  await composer.fill('Keep this design draft');
  await pasteAttachment(page, () => Promise.resolve('/tmp/notes.txt'));
  await expect(page.getByRole('button', { name: 'Remove file', exact: true })).toBeVisible();
  await composer.focus();
  backend.settle(true);
  await expect(page.getByText('Prompt scheduled.', { exact: true })).toBeVisible();
  await expect(composer).toHaveText('Keep this design draft');
  await expect(page.getByRole('button', { name: 'Remove file', exact: true })).toBeVisible();
  await expect(composer).toBeFocused();
  const scheduled = page.getByRole('region', { name: 'Scheduled prompts', exact: true });
  await expect(scheduled).toHaveCount(0);
  expect(backend.requests).toHaveLength(1);
  expect(backend.requests[0]).toMatchObject({
    type: 'automations.create',
    input: {
      target: { kind: 'existing-session', appSessionId: session.appSessionId },
      prompt: 'Continue the original review later',
      files: [],
    },
  });
  await openChat(page, session.title);
  await expect(scheduled).toContainText('Continue the original review later');
  await expect(composer).not.toContainText('Continue the original review later');
  await openChat(page, otherSession.title);
  await expect(composer).toHaveText('Keep this design draft');
});

test('an unacknowledged save preserves the draft and requires checking Automations before retrying', async ({
  page,
}) => {
  await page.clock.install();
  const backend = await automationBridge(page);
  await openConversation(page);
  const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await composer.fill('Continue after reset');
  await openSchedule(page);
  const dialog = page.getByRole('dialog', { name: 'Schedule prompt', exact: true });
  await dialog.getByRole('button', { name: 'Schedule prompt', exact: true }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  await page.clock.fastForward(10_001);
  await expect(dialog.getByRole('alert')).toContainText('Check Automations');
  await expect(dialog.getByRole('button', { name: 'Schedule prompt', exact: true })).toBeDisabled();
  backend.settle(true);
  await expect(composer).toHaveText('Continue after reset');
  await dialog.getByRole('button', { name: 'Close schedule' }).click();
  await page.getByTestId('automations-nav').click();
  await expect(page.getByText('Continue after reset', { exact: true })).toBeVisible();
  expect(backend.requests).toHaveLength(1);
});

test('the unified list bounds mounted rows and edits scheduled prompts without model overrides', async ({
  page,
}) => {
  const backend = await automationBridge(
    page,
    Array.from({ length: 400 }, (_, index) => {
      const automation = scheduledPrompt(index);
      if (index === 1) {
        automation.enabled = false;
        automation.nextRunAt = null;
        automation.lastRunStatus = 'queued';
        automation.lastRunAt = Date.now();
      }
      return automation;
    }),
  );
  await page.goto('/');
  await page.getByTestId('automations-nav').click();
  const list = page.getByRole('list', { name: 'Automations', exact: true });
  await expect(list.getByRole('listitem').first()).toBeVisible();
  expect(await list.getByRole('listitem').count()).toBeLessThan(25);
  await page.getByText('Continue review 0', { exact: true }).click();
  await expect(
    page.getByText('Keeps its model, workspace, and permissions. No new chat is created.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Automation frequency' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => backend.requests.length).toBe(1);
  expect(backend.requests[0]).toMatchObject({
    type: 'automations.update',
    id: 'scheduled-0',
    patch: {
      target: { kind: 'existing-session', appSessionId: session.appSessionId },
      modelId: null,
      reasoningEffort: null,
    },
  });
  await expect(page.getByRole('button', { name: 'Close automation editor' })).toHaveCount(0);
  const queuedRow = list.getByRole('listitem').filter({ hasText: 'Continue review 1' }).first();
  await queuedRow.hover();
  await expect(queuedRow.getByRole('button', { name: 'Delete automation' })).toBeEnabled();
  await queuedRow.getByRole('button', { name: 'Cancel pending delivery' }).click();
  await expect.poll(() => backend.requests.length).toBe(2);
  expect(backend.requests[1]).toMatchObject({
    type: 'automations.setEnabled',
    id: 'scheduled-1',
    enabled: false,
  });
  await list.hover();
  await expect(async () => {
    await page.mouse.wheel(0, 100_000);
    await expect(page.getByText('Continue review 399', { exact: true })).toBeInViewport({
      timeout: 250,
    });
  }).toPass();
  expect(await list.getByRole('listitem').count()).toBeLessThan(25);
});

function scheduledAutomation(id: string, title: string, now = Date.now()): Automation {
  return {
    ...defaultAutomationDraft(null, 'default-model', 'high'),
    id,
    title,
    prompt: `Run task for ${title}`,
    target: { kind: 'new-session' },
    schedule: { kind: 'daily', time: '09:00' },
    timezone: 'UTC',
    nextRunAt: now + 3_600_000,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    lastRunDurationMs: null,
    lastAppSessionId: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

async function manualRunBridge(page: Page, automations: Automation[]) {
  const now = Date.now();
  const sessions: SessionSummary[] = [session];
  const snapshot: AutomationSnapshot = {
    automations,
    runs: [],
    proposals: [],
    sessionOrigins: {},
    activeRunCount: 0,
    queuedRunCount: 0,
    scheduler: { ready: true, nextWakeAt: null, activeRunId: null },
  };
  const pendingRunRequests: { requestId: string; automationId: string }[] = [];
  const loadedSessionIds: string[] = [];
  let emitEvent: (event: ServerEvent) => void = () => {
    throw new Error('Bridge is not connected.');
  };

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let sequence = 0;
      const emit = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'manual-run-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      };
      emitEvent = emit;
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command: unknown = JSON.parse(message);
        if (typeof command !== 'object' || command === null || !('type' in command)) return;
        if (command.type === 'connect') {
          emit({ type: 'connection', status: 'connected' });
        }
        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions });
        }
        if (
          command.type === 'session.loadHistory' &&
          'appSessionId' in command &&
          typeof command.appSessionId === 'string'
        ) {
          loadedSessionIds.push(command.appSessionId);
          emit({ type: 'session.history', appSessionId: command.appSessionId, transcripts: [] });
        }
        if (command.type === 'automations.list') {
          emit({ type: 'automations.snapshot', snapshot });
        }
        if (command.type === 'catalog.models') {
          emit({
            type: 'catalog.updated',
            catalog: 'models',
            items: [
              {
                id: 'default-model',
                displayName: 'Default model',
                isCustom: false,
                isDefault: true,
                supportedReasoningEfforts: ['high'],
                defaultReasoningEffort: 'high',
              },
            ],
          });
        }
        const parsed = automationCommandSchema.safeParse(command);
        if (!parsed.success) return;
        if (parsed.data.type === 'automations.runNow') {
          pendingRunRequests.push({
            requestId: parsed.data.requestId,
            automationId: parsed.data.id,
          });
        }
      });
    },
  );

  function takeRequest(automationId: string) {
    const index = pendingRunRequests.findIndex((entry) => entry.automationId === automationId);
    if (index === -1) throw new Error(`No pending runNow request for ${automationId}.`);
    const [request] = pendingRunRequests.splice(index, 1);
    return request;
  }

  function refreshCounts() {
    snapshot.queuedRunCount = snapshot.runs.filter((run) => run.status === 'queued').length;
    snapshot.activeRunCount = snapshot.runs.filter(
      (run) => run.status === 'starting' || run.status === 'running',
    ).length;
    snapshot.scheduler.activeRunId =
      snapshot.runs.find((run) => run.status === 'starting' || run.status === 'running')?.id ??
      null;
  }

  return {
    loadedSessionIds,
    async waitForRunNow(automationId: string) {
      await expect
        .poll(() => pendingRunRequests.some((entry) => entry.automationId === automationId))
        .toBe(true);
    },
    acceptRunNow(automationId: string, runId: string) {
      const request = takeRequest(automationId);
      const automation = snapshot.automations.find((entry) => entry.id === automationId);
      if (!automation) throw new Error(`Unknown automation ${automationId}.`);
      const run: AutomationRun = {
        id: runId,
        automationId: automation.id,
        automation: {
          id: automation.id,
          title: automation.title,
          prompt: automation.prompt,
          target: automation.target,
          files: automation.files,
          workspaceCwd: automation.workspaceCwd,
          executionMode: automation.executionMode,
          timezone: automation.timezone,
          modelId: automation.modelId,
          reasoningEffort: automation.reasoningEffort,
          autonomy: automation.autonomy,
        },
        scheduledAt: now,
        requestedAt: now,
        trigger: 'manual',
        status: 'queued',
        startedAt: null,
        finishedAt: null,
        clientRef: null,
        appSessionId: null,
        resolvedCwd: null,
        error: null,
        effectiveModelId: automation.modelId,
        effectiveReasoningEffort: automation.reasoningEffort,
        selectionVerified: null,
      };
      snapshot.runs.push(run);
      refreshCounts();
      emitEvent({ type: 'automations.snapshot', snapshot });
      emitEvent({ type: 'automations.result', requestId: request.requestId, ok: true, runId });
    },
    rejectRunNow(automationId: string, error: string) {
      const request = takeRequest(automationId);
      emitEvent({ type: 'automations.result', requestId: request.requestId, ok: false, error });
    },
    startRun(runId: string, appSessionId: string) {
      const run = snapshot.runs.find((entry) => entry.id === runId);
      if (!run) throw new Error(`Unknown run ${runId}.`);
      const created: SessionSummary = {
        ...session,
        appSessionId,
        providerSessionId: `provider-${appSessionId}`,
        title: run.automation.title,
        goal: run.automation.prompt,
      };
      sessions.push(created);
      run.status = 'running';
      run.startedAt = now;
      run.appSessionId = appSessionId;
      snapshot.sessionOrigins[appSessionId] = {
        automationId: run.automationId,
        automationTitle: run.automation.title,
        runId: run.id,
        trigger: 'manual',
      };
      refreshCounts();
      emitEvent({
        type: 'session.created',
        clientRef: `automation-run:${run.id}`,
        session: created,
      });
      emitEvent({ type: 'automations.snapshot', snapshot });
    },
    failRun(runId: string, error: string | null) {
      const run = snapshot.runs.find((entry) => entry.id === runId);
      if (!run) throw new Error(`Unknown run ${runId}.`);
      run.status = 'failed';
      run.finishedAt = now;
      run.error = error;
      refreshCounts();
      emitEvent({ type: 'automations.snapshot', snapshot });
    },
  };
}

async function clickRunNowOnRow(page: Page, title: string) {
  const row = page
    .getByRole('list', { name: 'Automations', exact: true })
    .getByRole('listitem')
    .filter({ hasText: title })
    .first();
  await row.hover();
  await row.getByRole('button', { name: 'Run now and open its chat', exact: true }).click();
}

test('manual Run now keeps an open editor intact and offers Open toasts for multiple queued runs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  const pageErrors: Error[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => {
    pageErrors.push(error);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  const backend = await manualRunBridge(page, [
    scheduledAutomation('auto-a', 'Daily review'),
    scheduledAutomation('auto-b', 'Nightly checks'),
  ]);

  await page.goto('/');
  await page.getByTestId('automations-nav').click();
  await expect(page.getByTestId('automations-workspace')).toBeVisible();
  await page.getByRole('button', { name: 'Toggle sidebar', exact: true }).click();

  // Trigger Run now while idle, then open Create automation before the run starts.
  await clickRunNowOnRow(page, 'Daily review');
  await backend.waitForRunNow('auto-a');
  backend.acceptRunNow('auto-a', 'run-a');

  await page.getByRole('button', { name: 'Create automation', exact: true }).click();
  const titleInput = page.getByRole('textbox', { name: 'Automation title', exact: true });
  const promptInput = page.getByRole('textbox', { name: 'Automation prompt', exact: true });
  await titleInput.fill('Release notes draft');
  await promptInput.click();
  await page.keyboard.type('Summarize merged pull requests');

  // Trigger a second Run now while the editor is already open.
  await clickRunNowOnRow(page, 'Nightly checks');
  await backend.waitForRunNow('auto-b');
  backend.acceptRunNow('auto-b', 'run-b');

  // Both runs become ready; neither should navigate away or touch the editor draft.
  backend.startRun('run-a', 'session-a');
  const firstToast = page.getByRole('status').filter({ hasText: 'Started Daily review' });
  await expect(firstToast).toBeVisible();
  await expect(page.getByTestId('automations-workspace')).toBeVisible();
  await expect(titleInput).toHaveValue('Release notes draft');
  await expect(promptInput).toContainText('Summarize merged pull requests');

  backend.startRun('run-b', 'session-b');
  const secondToast = page.getByRole('status').filter({ hasText: 'Started Nightly checks' });
  await expect(secondToast).toBeVisible();
  await expect(firstToast).toBeVisible();
  await expect(titleInput).toHaveValue('Release notes draft');
  await expect(promptInput).toContainText('Summarize merged pull requests');

  // Clicking Open navigates to the exact session for that toast.
  await secondToast.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByTestId('automations-workspace')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Nightly checks', exact: true }),
  ).toBeVisible();
  await expect.poll(() => backend.loadedSessionIds).toContain('session-b');
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('manual Run now auto-opens the session when no editor is open', async ({ page }) => {
  const backend = await manualRunBridge(page, [scheduledAutomation('auto-a', 'Daily review')]);

  await page.goto('/');
  await page.getByTestId('automations-nav').click();
  await clickRunNowOnRow(page, 'Daily review');
  await backend.waitForRunNow('auto-a');
  backend.acceptRunNow('auto-a', 'run-a');
  backend.startRun('run-a', 'session-auto-open');

  await expect(page.getByTestId('automations-workspace')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toBeVisible();
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Daily review', exact: true }),
  ).toBeVisible();
  await expect.poll(() => backend.loadedSessionIds).toContain('session-auto-open');
});

test('manual Run now failures keep editor untouched and Alt+T opens ready toast by keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  const backend = await manualRunBridge(page, [
    scheduledAutomation('auto-edit', 'Editable task'),
    scheduledAutomation('auto-fail', 'Failing task'),
    scheduledAutomation('auto-reject', 'Rejected task'),
    scheduledAutomation('auto-ready', 'Keyboard task'),
  ]);

  await page.goto('/');
  await page.getByTestId('automations-nav').click();
  await page.getByRole('button', { name: 'Toggle sidebar', exact: true }).click();
  await page.getByText('Editable task', { exact: true }).click();

  const titleInput = page.getByRole('textbox', { name: 'Automation title', exact: true });
  await titleInput.fill('Unsaved edit in progress');

  await clickRunNowOnRow(page, 'Failing task');
  await backend.waitForRunNow('auto-fail');
  backend.acceptRunNow('auto-fail', 'run-fail');
  backend.failRun('run-fail', 'Model unavailable.');
  await expect(page.getByRole('alert').filter({ hasText: 'Model unavailable.' })).toBeVisible();
  await expect(titleInput).toHaveValue('Unsaved edit in progress');

  await clickRunNowOnRow(page, 'Rejected task');
  await backend.waitForRunNow('auto-reject');
  backend.rejectRunNow('auto-reject', 'Scheduler busy.');
  await expect(page.getByRole('alert').filter({ hasText: 'Scheduler busy.' })).toBeVisible();
  await expect(titleInput).toHaveValue('Unsaved edit in progress');

  await clickRunNowOnRow(page, 'Keyboard task');
  await backend.waitForRunNow('auto-ready');
  backend.acceptRunNow('auto-ready', 'run-ready');
  backend.startRun('run-ready', 'session-keyboard');

  const readyToast = page.getByRole('status').filter({ hasText: 'Started Keyboard task' });
  await expect(readyToast).toBeVisible();
  await expect(titleInput).toHaveValue('Unsaved edit in progress');

  await page.keyboard.press('Alt+KeyT');
  await expect(readyToast).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(readyToast.getByRole('button', { name: 'Open', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('automations-workspace')).toHaveCount(0);
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Keyboard task', exact: true }),
  ).toBeVisible();
  await expect.poll(() => backend.loadedSessionIds).toContain('session-keyboard');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`manual Run now preserves editor in narrow viewport (${colorScheme} theme)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 680, height: 600 });
    await page.emulateMedia({ colorScheme });
    await page.addInitScript((mode) => {
      window.localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
    }, colorScheme);
    const backend = await manualRunBridge(page, [scheduledAutomation('auto-narrow', 'Narrow run')]);

    await page.goto('/');
    await page.getByTestId('automations-nav').click();
    await clickRunNowOnRow(page, 'Narrow run');
    await backend.waitForRunNow('auto-narrow');
    backend.acceptRunNow('auto-narrow', 'run-narrow');

    await page.getByRole('button', { name: 'Create automation', exact: true }).click();
    const titleInput = page.getByRole('textbox', { name: 'Automation title', exact: true });
    await titleInput.fill('Narrow draft');

    backend.startRun('run-narrow', 'session-narrow');
    const readyToast = page.getByRole('status').filter({ hasText: 'Started Narrow run' });
    await expect(readyToast).toBeVisible();
    await expect(titleInput).toHaveValue('Narrow draft');

    await readyToast.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByTestId('automations-workspace')).toHaveCount(0);
    await expect(
      page.getByRole('main').getByRole('button', { name: 'Narrow run', exact: true }),
    ).toBeVisible();
    await expect.poll(() => backend.loadedSessionIds).toContain('session-narrow');
  });
}
