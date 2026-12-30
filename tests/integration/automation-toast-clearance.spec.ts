import { devices, expect, test, type Locator, type Page } from '@playwright/test';
import type {
  AutomationSnapshot,
  EnvironmentReport,
  ServerEvent,
  SessionSummary,
} from '@droidex/protocol';
import { automationCommandSchema } from '@droidex/protocol/wire';
import {
  createAutomationRecord,
  normalizeAutomationInput,
} from '../../sidecar/src/automations/automationInput';
import { session } from '../fixtures/automationFixtures';

const SETUP_BLOCKER_REPORT: EnvironmentReport = {
  platform: 'darwin',
  arch: 'arm64',
  osVersion: '15.0',
  node: { present: true, version: '22.0.0' },
  cli: { present: false, path: '' },
  packageManagers: { brew: false, npm: true, curl: true, pnpm: false },
  auth: { apiKeyConfigured: false, loginPresent: false },
  availableChannels: ['npm'],
};

const SETUP_TOAST_MESSAGE = 'Finish setting up Droid to start running agents.';
const LONG_ERROR_MESSAGE =
  'Could not save this automation because the synthetic test server rejected the schedule payload; adjust the schedule or retry.';

interface ToastBridgeOptions {
  themeMode?: 'dark' | 'light';
  failNextCreate?: boolean;
  sessions?: SessionSummary[];
}

async function setupAutomationToastBridge(page: Page, options: ToastBridgeOptions = {}) {
  const themeMode = options.themeMode ?? 'dark';
  const sessions = options.sessions ?? [session];
  let failNextCreate = options.failNextCreate ?? false;

  await page.addInitScript((mode: 'dark' | 'light') => {
    window.localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
  }, themeMode);

  const snapshot: AutomationSnapshot = {
    automations: [],
    runs: [],
    proposals: [],
    sessionOrigins: {},
    activeRunCount: 0,
    queuedRunCount: 0,
    scheduler: { ready: true, nextWakeAt: null, activeRunId: null },
  };
  const requests: unknown[] = [];

  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let sequence = 0;
      const emit = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'automation-toast-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      };

      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command: unknown = JSON.parse(message);
        if (typeof command !== 'object' || command === null || !('type' in command)) return;

        if (command.type === 'connect') {
          emit({ type: 'connection', status: 'connected' });
          emit({ type: 'env.report', report: SETUP_BLOCKER_REPORT });
        }
        if (command.type === 'env.detect') {
          emit({ type: 'env.report', report: SETUP_BLOCKER_REPORT });
        }
        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions });
        }
        if (
          command.type === 'session.loadHistory' &&
          'appSessionId' in command &&
          typeof command.appSessionId === 'string'
        ) {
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
        const mutation = parsed.data;
        if (mutation.type === 'automations.create') {
          requests.push(command);
          if (failNextCreate) {
            failNextCreate = false;
            emit({
              type: 'automations.result',
              requestId: mutation.requestId,
              ok: false,
              error: LONG_ERROR_MESSAGE,
            });
            return;
          }
          snapshot.automations.push(
            createAutomationRecord(normalizeAutomationInput(mutation.input), Date.now()),
          );
          emit({ type: 'automations.snapshot', snapshot });
          emit({ type: 'automations.result', requestId: mutation.requestId, ok: true });
        }
      });
    },
  );

  return {
    requests,
    setFailNextCreate(next: boolean) {
      failNextCreate = next;
    },
  };
}

async function openCreateAutomationEditor(page: Page) {
  await page.goto('/');
  await expect(page.getByText(SETUP_TOAST_MESSAGE, { exact: true })).toBeVisible();
  await page.getByTestId('automations-nav').click();
  await expect(page.getByTestId('automations-workspace')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Create automation', exact: true }).click();
  const editor = page.locator('aside').filter({ hasText: 'New automation' });
  await expect(editor).toBeVisible();
  return editor;
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('Expected element to have a visible bounding box.');
  return {
    ...rect,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
  };
}

async function expectToastClearsTarget(toastLocator: Locator, targetLocator: Locator) {
  await expect
    .poll(async () => {
      const toastRect = await toastLocator.boundingBox();
      const targetRect = await targetLocator.boundingBox();
      if (!toastRect || !targetRect) return Number.NEGATIVE_INFINITY;
      return targetRect.y - (toastRect.y + toastRect.height);
    })
    .toBeGreaterThanOrEqual(8);
}

test('persistent and timed toasts lift above the automation editor footer and restore on close', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  const backend = await setupAutomationToastBridge(page, { themeMode: 'dark' });
  const editor = await openCreateAutomationEditor(page);

  const notifications = page.getByRole('region', { name: 'Notifications', exact: true });
  const setupToast = notifications.locator('[data-toast]').filter({ hasText: SETUP_TOAST_MESSAGE });
  const submitButton = editor.getByRole('button', { name: 'Create automation', exact: true });
  const initialValidation = editor.getByText('Add a title.', { exact: true });

  await expect(initialValidation).toBeVisible();
  await expect(submitButton).toBeDisabled();
  await expectToastClearsTarget(setupToast, initialValidation);
  await expectToastClearsTarget(setupToast, submitButton);

  const initialToastBox = await box(setupToast);
  expect(initialToastBox.y).toBeGreaterThanOrEqual(0);

  // Trigger a long wrapped validation message via Custom schedule.
  await editor
    .getByRole('textbox', { name: 'Automation title', exact: true })
    .fill('Nightly check');
  await editor
    .getByRole('textbox', { name: 'Automation prompt', exact: true })
    .fill('Summarize open issues.');
  await editor.getByRole('button', { name: 'Automation frequency', exact: true }).click();
  await page.getByRole('option', { name: 'Custom schedule', exact: true }).click();
  const cronInput = editor.getByRole('textbox', { name: 'Cron expression', exact: true });
  await cronInput.fill('very-long-invalid-cron-expression-token-for-wrapping 0 * * *');

  const longValidation = editor.getByText(
    '“very-long-invalid-cron-expression-token-for-wrapping” is not a valid cron minute field.',
    { exact: true },
  );
  await expect(longValidation).toBeVisible();
  const wrappedValidationBox = await box(longValidation);
  expect(wrappedValidationBox.height).toBeGreaterThan(20);
  await expectToastClearsTarget(setupToast, longValidation);
  await expectToastClearsTarget(setupToast, submitButton);

  // Fix the cron expression so validation clears and trigger a long timed error toast alongside the standing toast.
  await cronInput.fill('0 9 * * 1-5');
  await expect(longValidation).toHaveCount(0);
  await expect(submitButton).toBeEnabled();
  await expectToastClearsTarget(setupToast, submitButton);

  backend.setFailNextCreate(true);
  await submitButton.click();
  const errorToast = notifications.locator('[data-toast]').filter({ hasText: LONG_ERROR_MESSAGE });
  await expect(errorToast).toBeVisible();
  await expectToastClearsTarget(setupToast, submitButton);
  await expectToastClearsTarget(errorToast, submitButton);

  // Verify the non-anchor CSS fallback (.toast-stack in src/index.css) also keeps toasts clear of the footer.
  await notifications.evaluate((element: HTMLElement) => {
    element.style.removeProperty('bottom');
  });
  await expectToastClearsTarget(setupToast, submitButton);

  // Closing the editor must clear the CSS custom property and return the toast stack to rest (~44px).
  await editor.getByRole('button', { name: 'Close automation editor', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--automation-editor-footer-offset'),
      ),
    )
    .toBe('');
  await expect
    .poll(() => notifications.evaluate((el) => Math.round(parseFloat(getComputedStyle(el).bottom))))
    .toBe(44);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('narrow desktop window clears multi-line wrapped validation in both light and dark themes', async ({
  page,
}) => {
  for (const themeMode of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 680, height: 600 });
    await setupAutomationToastBridge(page, { themeMode });
    const editor = await openCreateAutomationEditor(page);

    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
      .toBe(themeMode);

    const notifications = page.getByRole('region', { name: 'Notifications', exact: true });
    const setupToast = notifications
      .locator('[data-toast]')
      .filter({ hasText: SETUP_TOAST_MESSAGE });
    const submitButton = editor.getByRole('button', { name: 'Create automation', exact: true });

    await editor
      .getByRole('textbox', { name: 'Automation title', exact: true })
      .fill('Narrow test');
    await editor
      .getByRole('textbox', { name: 'Automation prompt', exact: true })
      .fill('Run checks.');
    const repeatButton = editor.getByRole('button', { name: 'Automation frequency', exact: true });
    await repeatButton.click();
    await expect(page.getByRole('option', { name: 'Custom schedule', exact: true })).toBeVisible();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await editor
      .getByRole('textbox', { name: 'Cron expression', exact: true })
      .fill('narrow-window-invalid-cron-expression-token-that-wraps 0 * * *');

    const wrappedValidation = editor.getByText(
      '“narrow-window-invalid-cron-expression-token-that-wraps” is not a valid cron minute field.',
      { exact: true },
    );
    await expect(wrappedValidation).toBeVisible();
    const validationBox = await box(wrappedValidation);
    expect(validationBox.height).toBeGreaterThan(24);
    await expectToastClearsTarget(setupToast, wrappedValidation);
    await expectToastClearsTarget(setupToast, submitButton);

    const toastBox = await box(setupToast);
    expect(toastBox.y).toBeGreaterThanOrEqual(0);
  }
});

test('navigating away clears footer offset and preserves composer, board, and approval placement', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAutomationToastBridge(page, { themeMode: 'dark' });
  const editor = await openCreateAutomationEditor(page);
  const notifications = page.getByRole('region', { name: 'Notifications', exact: true });
  const setupToast = notifications.locator('[data-toast]').filter({ hasText: SETUP_TOAST_MESSAGE });

  await expectToastClearsTarget(
    setupToast,
    editor.getByRole('button', { name: 'Create automation', exact: true }),
  );

  // Navigate directly to a chat without closing the automation editor first.
  await page.getByTestId('session-row').filter({ hasText: session.title }).first().click();
  const composer = page.getByRole('textbox', { name: 'Prompt', exact: true });
  await expect(composer).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--automation-editor-footer-offset'),
      ),
    )
    .toBe('');

  // Docked composer clearance still works.
  await expectToastClearsTarget(setupToast, composer);

  // Coexistence with --board-toasts-bottom and --approval-panel-offset.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--board-toasts-bottom', '180px');
  });
  await expect
    .poll(() => notifications.evaluate((el) => Math.round(parseFloat(getComputedStyle(el).bottom))))
    .toBe(180);

  await page.evaluate(() => {
    document.documentElement.style.setProperty('--approval-panel-offset', '240px');
  });
  await expect
    .poll(() => notifications.evaluate((el) => Math.round(parseFloat(getComputedStyle(el).bottom))))
    .toBe(256);

  await page.evaluate(() => {
    document.documentElement.style.removeProperty('--board-toasts-bottom');
    document.documentElement.style.removeProperty('--approval-panel-offset');
  });
});

test('Alt+T focuses the lifted toast and Escape dismisses only the toast', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupAutomationToastBridge(page, { themeMode: 'dark' });
  const editor = await openCreateAutomationEditor(page);
  const notifications = page.getByRole('region', { name: 'Notifications', exact: true });
  const setupToast = notifications.locator('[data-toast]').filter({ hasText: SETUP_TOAST_MESSAGE });

  await expect(setupToast).toBeVisible();
  await page.keyboard.press('Alt+KeyT');
  await expect(setupToast).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(setupToast).toHaveCount(0);
  await expect(editor).toBeVisible();
});

test.describe('phone layout (< 640px)', () => {
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
  test.use({
    userAgent,
    deviceScaleFactor,
    isMobile,
    hasTouch,
    viewport: { width: 390, height: 844 },
  });

  test('toasts stay top-stacked on phone when the automation editor is open', async ({ page }) => {
    await setupAutomationToastBridge(page, { themeMode: 'dark' });
    await page.goto('/');
    await expect(page.getByText(SETUP_TOAST_MESSAGE, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('button', { name: 'Automations', exact: true }).first().click();
    await page.getByRole('button', { name: 'Create automation', exact: true }).click();

    const editor = page.locator('aside').filter({ hasText: 'New automation' });
    await expect(editor).toBeVisible();
    const notifications = page.getByRole('region', { name: 'Notifications', exact: true });
    const setupToast = notifications
      .locator('[data-toast]')
      .filter({ hasText: SETUP_TOAST_MESSAGE });

    await expect(setupToast).toBeVisible();
    const toastBox = await box(setupToast);
    const submitBox = await box(
      editor.getByRole('button', { name: 'Create automation', exact: true }),
    );
    expect(toastBox.y).toBeLessThan(120);
    expect(toastBox.bottom).toBeLessThan(submitBox.y - 200);
    const computedBottom = await notifications.evaluate((el) => getComputedStyle(el).bottom);
    expect(computedBottom).not.toBe('44px');
  });
});
