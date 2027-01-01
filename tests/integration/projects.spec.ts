import { expect, test } from '@playwright/test';
import { PROJECT, openProject, LEAD } from './projectsFixture';

test('Project document links preview the clicked file and cannot bypass workspace denial', async ({
  page,
}) => {
  const { appSessionId } = LEAD;
  const bridge = await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', appSessionId } },
    lead: { session: LEAD, transcript: [] },
  });
  await page.evaluate(() => {
    Reflect.set(window, 'droidex', {
      canonicalPath: async (path: string, root?: string) =>
        root === '/repo' ? path.replace(/^\/alias\//, '/repo/') : path,
      attachmentPreview: async (path: string) => ({
        category: 'text',
        previewable: true,
        text: path,
        totalSize: path.length,
      }),
      filesAuthorizeRoot: async () => {
        throw new Error('Files access was not authorized.');
      },
    });
  });
  bridge.emit({
    type: 'event.appended',
    event: {
      id: 'reply',
      appSessionId,
      sourceSessionId: appSessionId,
      role: 'primary',
      kind: 'text',
      ts: 1,
      text: 'Read [Plan]( /tmp/实施包.md) and [Start](/tmp/开工%20提示.txt) before [Notes](docs/notes.md).\n\n[Alias](/alias/docs/notes.md)',
    },
  });
  const chat = page.getByRole('region', { name: 'Project chat' });
  const dialog = page.getByRole('dialog');
  const sentence = 'Read Plan and Start before Notes.';
  await chat.getByText(sentence).selectText();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(sentence);
  await chat.getByText('Plan', { exact: true }).click();
  await expect(dialog).toContainText('/tmp/实施包.md');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await chat.getByText('Start', { exact: true }).press('Enter');
  await expect(dialog).toContainText('/tmp/开工 提示.txt');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  for (const label of ['Notes', 'Alias']) {
    await chat.getByText(label, { exact: true }).click();
    await expect(dialog).toContainText('Files access was not authorized.');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('words typed while a message is on its way to the lead stay in the composer', async ({
  page,
}) => {
  const bridge = await openProject(page);
  bridge.hold('project.message');
  const composer = page.getByRole('textbox', { name: 'Message the lead' });
  await composer.fill('Use the new tokenizer');
  await page.getByRole('button', { name: 'Send to the lead' }).click();
  await expect.poll(() => bridge.messages).toEqual(['Use the new tokenizer']);
  await composer.fill('Use the new tokenizer, and keep the old tests');
  bridge.release();
  await expect(page.getByRole('button', { name: 'Send to the lead' })).toBeEnabled();
  await expect(composer).toHaveText('Use the new tokenizer, and keep the old tests');
});

test('deleting asks first, and Cancel gives focus back to the project menu', async ({ page }) => {
  await openProject(page);
  const options = page.getByRole('button', { name: 'Project options' });
  await options.click();
  await page.getByRole('menuitem', { name: 'Delete project…' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Delete Parser rewrite?');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(options).toBeFocused();
});

test("a lead on another harness carries on below the old lead's chat, which stays on screen", async ({
  page,
}) => {
  const said = (appSessionId: string, id: string, text: string, author?: 'user') => ({
    id,
    appSessionId,
    sourceSessionId: appSessionId,
    role: 'primary' as const,
    kind: 'text' as const,
    ...(author && { author }),
    text,
    ts: 1,
  });
  const droid = { provider: 'droid' as const, appSessionId: LEAD.appSessionId };
  const bridge = await openProject(page, {
    project: { ...PROJECT, lead: droid },
    lead: {
      session: { ...LEAD, phase: 'running', streaming: true },
      transcript: [said(LEAD.appSessionId, 'old', 'Parser step 2 is building.')],
    },
  });
  const chat = page.getByRole('region', { name: 'Project chat' });
  const old = chat.getByText('Parser step 2 is building.');
  await expect(old).toBeVisible();
  await chat.getByRole('textbox', { name: 'Prompt' }).fill('Also update the changelog');
  await page.keyboard.press('ControlOrMeta+Enter');
  const queued = chat.getByText('Also update the changelog');
  await expect(chat.getByText('Queued · sends after the current turn')).toBeVisible();

  // The divider stands where the new lead will speak.
  bridge.emit({
    type: 'projects.snapshot',
    projects: [{ ...PROJECT, lead: { provider: 'codex' }, earlierLeads: [droid] }],
  });
  const divider = chat.getByRole('separator', { name: /^Switched to Codex/ });
  await expect(divider).toBeVisible();
  await expect(old).toBeVisible();
  await chat.getByRole('textbox', { name: 'Message the lead' }).fill('Keep step 2 small');

  // Its chat opens, and nothing blanks while that chat's history is on its way.
  const next = {
    ...LEAD,
    appSessionId: 'lead-3',
    provider: 'codex' as const,
    providerSessionId: 'codex-lead',
    goal: '',
    phase: 'running' as const,
    streaming: true,
  };
  bridge.emit({ type: 'session.created', clientRef: 'project-lead', session: next });
  bridge.emit({
    type: 'projects.snapshot',
    projects: [
      {
        ...PROJECT,
        lead: { provider: 'codex', appSessionId: next.appSessionId },
        earlierLeads: [droid],
      },
    ],
  });
  // What was typed meanwhile, or queued for the old lead, moves into the new lead's composer.
  await expect(chat.getByRole('textbox', { name: 'Prompt' })).toHaveText('Keep step 2 small');
  await expect(queued).toBeVisible();
  await expect(old).toBeVisible();
  await expect(chat.getByText('Loading conversation…')).toHaveCount(0);
  await expect(divider).toBeVisible();

  const wake = `From DROIDEX, not the user: your Project woke you.\n\nA worker reported (wake 0b0e8d1c-5a7f-4c3e-9d2a-1f6b7c8d9e0f):\nYou are the Project's lead now: the user moved the lead to you from another chat, which has stopped.\n`;
  bridge.emit({ type: 'event.appended', event: said(next.appSessionId, 'wake', wake, 'user') });
  bridge.emit({
    type: 'event.appended',
    event: said(next.appSessionId, 'reply', 'Picking up step 2.'),
  });
  await expect(chat.getByText("Carries on from the Project's notes and plan")).toBeVisible();
  await expect(chat.getByText('Picking up step 2.')).toBeVisible();
  await expect(old).toBeVisible();
  await expect(chat.getByTestId('project-lead-switch')).toHaveCount(1);
});

const GLM = {
  id: 'glm-5.3',
  displayName: 'GLM-5.3 [Z.AI Coding Plan]',
  isCustom: false,
  isDefault: true,
};

test('the lead picker restarts the lead only when another model is chosen', async ({ page }) => {
  const bridge = await openProject(page, {
    project: { ...PROJECT, lead: { provider: 'droid', modelId: GLM.id } },
  });
  const minimax = { id: 'minimax-m3', displayName: 'MiniMax M3', isCustom: false };
  bridge.emit({ type: 'catalog.updated', catalog: 'models', items: [GLM, minimax] });
  const ready = { readiness: 'ready', models: [] } as const;
  bridge.emit({
    type: 'provider.status',
    statuses: [
      { provider: 'droid', ...ready },
      { provider: 'claude', readiness: 'unauthenticated', models: [] },
      { provider: 'codex', ...ready },
    ],
  });
  const chip = page.getByRole('button', { name: /GLM-5\.3/ });
  await chip.click();
  const picker = page.getByRole('dialog', { name: 'Lead model' });
  // A new model restarts the lead, so the arrows only move the highlight:
  // closing sends nothing, nor does choosing the model the lead runs on.
  await page.keyboard.press('ArrowDown');
  await expect(picker.getByRole('option', { selected: true })).toHaveText('MiniMax M3');
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await chip.click();
  await picker.getByRole('option', { selected: true }).click();
  // Enter chooses the highlighted model, once.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => bridge.leadSets).toEqual([{ provider: 'droid', modelId: 'minimax-m3' }]);
});

for (const theme of ['dark', 'light'] as const) {
  test(`a paused task explains the failed start and can continue in ${theme}`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript((mode) => {
      localStorage.setItem('droid-theme', JSON.stringify({ mode, presetId: 'pitch-black' }));
    }, theme);
    const { continued } = await openProject(page, {
      project: {
        ...PROJECT,
        tasks: [
          {
            id: 'T3',
            title: 'Parser step 3',
            state: 'paused',
            workers: [
              {
                id: 'W4',
                title: 'Parser step 3',
                label: 'builder',
                harness: 'droid',
                state: 'paused',
                canContinue: true,
                pauseReason: 'Could not start after waiting in the queue: Harness unavailable',
              },
            ],
          },
        ],
      },
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: /open parser step 3,/i }).click();
    const task = page.getByTestId('project-task-view');
    await expect(task.getByText(/harness unavailable/i)).toBeVisible();
    await expect(task.getByText('Continue when the issue is resolved.')).toBeVisible();
    await task.screenshot({ path: testInfo.outputPath('paused-task.png') });
    await task.getByRole('button', { name: 'Continue worker' }).click();
    await expect.poll(() => continued).toEqual(['W4']);
  });
}
