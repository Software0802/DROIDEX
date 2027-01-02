import { devices, expect, test, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import type { ClientCommand, ServerEvent, SessionSummary } from '@droidex/protocol';
import { openProject, PROJECT, LEAD } from './projectsFixture';

const shot = (page: Page, name: string) => page.screenshot({ path: `/tmp/w14shots/${name}.png` });

async function open(page: Page, sessions: SessionSummary[], theme = 'light') {
  const commands: ClientCommand[] = [];
  let emit: (event: ServerEvent) => void = () => undefined;
  let seq = 0;
  await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
  await page.addInitScript((mode) => {
    localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
    localStorage.setItem('droid-theme', JSON.stringify({ mode }));
  }, theme);
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      emit = (event) => {
        seq += 1;
        socket.send(JSON.stringify({ type: 'events.batch', generation: 'w14', firstSeq: seq, lastSeq: seq, events: [{ seq, event }] }));
      };
      socket.onMessage((raw) => {
        if (typeof raw !== 'string') return;
        const command = JSON.parse(raw) as ClientCommand;
        commands.push(command);
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'sessions.list') emit({ type: 'sessions.list', sessions, catalogComplete: true });
        if (command.type === 'session.loadHistory')
          emit({ type: 'session.history', appSessionId: command.appSessionId, transcripts: [{ id: `h-${command.appSessionId}`, appSessionId: command.appSessionId, sourceSessionId: 'user', role: 'primary', ts: 1, kind: 'text', text: 'hello', author: 'user' }] });
      });
    },
  );
  await page.goto('/');
  return {
    commands,
    sent: () => commands.filter((c) => c.type === 'session.send').map((c) => [(c as any).appSessionId, (c as any).text]),
    emit: (event: ServerEvent) => emit(event),
  };
}
const chat = (page: Page, title: string) => page.getByTestId('session-row').filter({ hasText: title }).first().click();
const box = (page: Page) => page.getByRole('textbox', { name: 'Prompt', exact: true });
const A = sessionSummary('a', { title: 'Alpha', cwd: '/repo', phase: 'running', streaming: true });
const B = sessionSummary('b', { title: 'Beta', cwd: '/repo' });

for (const theme of ['light', 'dark']) {
  test(`C5 stop holds, send now ${theme}`, async ({ page }) => {
    const b = await open(page, [A, B], theme);
    await chat(page, 'Alpha');
    for (const text of ['first queued', 'second queued']) {
      await box(page).fill(text);
      await box(page).press('ControlOrMeta+Enter');
    }
    await expect(page.getByText('Queued · sends after the current turn')).toBeVisible();
    await page.getByRole('button', { name: 'Stop turn' }).click();
    await expect.poll(() => b.commands.some((c) => c.type === 'session.interrupt')).toBe(true);
    b.emit({ type: 'session.updated', session: { ...A, phase: 'paused', streaming: false } });
    await expect(page.getByText('Queued · held until you send it')).toBeVisible();
    await page.waitForTimeout(500);
    expect(b.sent()).toEqual([]);
    await shot(page, `c5-held-${theme}`);
    await page.getByRole('button', { name: 'Send now' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(b.sent).toEqual([['a', 'first queued']]);
    b.emit({ type: 'session.updated', session: { ...A } });
    await expect(page.getByText('Queued · sends after the current turn')).toBeVisible();
    b.emit({ type: 'session.updated', session: { ...A, phase: 'paused', streaming: false } });
    await expect.poll(b.sent).toEqual([['a', 'first queued'], ['a', 'second queued']]);
  });

  test(`C7 plan ${theme}`, async ({ page }) => {
    const spec = sessionSummary('a', { title: 'Alpha', cwd: '/repo', phase: 'running', streaming: true, interactionMode: 'spec', autonomy: 'low' });
    const b = await open(page, [spec, B], theme);
    await chat(page, 'Alpha');
    b.emit({ type: 'approval.requested', request: { appSessionId: 'a', requestId: 'p', kind: 'spec', title: 'Plan', detail: '', plan: '# Plan\nDo it', canAlwaysAllow: false, raw: null } });
    const comment = page.getByPlaceholder('Add a comment (optional)…');
    await comment.click();
    await page.keyboard.type('line one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('line two');
    await expect(comment).toHaveValue('line one\nline two');
    await expect(page.getByRole('radio', { name: 'Auto-accept edits' })).toBeChecked();
    await shot(page, `c7-plan-${theme}`);
    expect(b.commands.some((c) => c.type === 'approval.respond')).toBe(false);
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => b.commands.find((c) => c.type === 'approval.respond')).toMatchObject({ outcome: 'proceed_once' });
  });
}

test('C5 failed turn holds; own message lets it follow', async ({ page }) => {
  const b = await open(page, [A, B]);
  await chat(page, 'Alpha');
  await box(page).fill('queued');
  await box(page).press('ControlOrMeta+Enter');
  await expect(page.getByText('Queued · sends after the current turn')).toBeVisible();
  b.emit({ type: 'error', appSessionId: 'a', message: 'It broke' });
  await expect(page.getByText('Queued · held until you send it')).toBeVisible();
  await box(page).fill('try again');
  await box(page).press('Enter');
  await expect.poll(b.sent).toEqual([['a', 'try again']]);
  b.emit({ type: 'session.updated', session: { ...A } });
  await expect(page.getByText('Queued · sends after the current turn')).toBeVisible();
  b.emit({ type: 'session.updated', session: { ...A, phase: 'completed', streaming: false } });
  await expect.poll(b.sent).toEqual([['a', 'try again'], ['a', 'queued']]);
});

test('C6 off screen delivery and restart', async ({ page }) => {
  const b = await open(page, [A, B]);
  await chat(page, 'Alpha');
  for (const text of ['one', 'two']) {
    await box(page).fill(text);
    await box(page).press('ControlOrMeta+Enter');
  }
  await chat(page, 'Beta');
  await expect(page.getByText(/Queued ·/)).toHaveCount(0);
  b.emit({ type: 'session.updated', session: { ...A, phase: 'completed', streaming: false } });
  await expect.poll(b.sent).toEqual([['a', 'one']]);
  // On another page too.
  await page.getByRole('button', { name: 'Library', exact: true }).first().click();
  await page.waitForTimeout(400);
  await page.reload();
  await chat(page, 'Alpha');
  await expect(page.getByText('two', { exact: true })).toBeVisible();
  await page.waitForTimeout(700);
  expect(b.sent()).toEqual([['a', 'one']]);
});

test('C6 delivery while another page is open', async ({ page }) => {
  const b = await open(page, [A, B]);
  await chat(page, 'Alpha');
  await box(page).fill('one');
  await box(page).press('ControlOrMeta+Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).first().click();
  await expect(box(page)).toHaveCount(0);
  b.emit({ type: 'session.updated', session: { ...A, phase: 'completed', streaming: false } });
  await expect.poll(b.sent).toEqual([['a', 'one']]);
});

test('C1 and C2 new chat draft', async ({ page }) => {
  const b = await open(page, [B]);
  const fresh = box(page);
  await fresh.fill('unsent first prompt');
  await chat(page, 'Beta');
  await expect(fresh).not.toContainText('unsent');
  await page.getByRole('button', { name: /^New chat/ }).first().click();
  await expect(fresh).toContainText('unsent first prompt');
  await fresh.press('Enter');
  await expect.poll(() => b.commands.filter((c) => c.type === 'session.create').length).toBe(1);
  await expect(fresh).not.toContainText('unsent');
  const create = b.commands.find((c) => c.type === 'session.create') as Extract<ClientCommand, { type: 'session.create' }>;
  b.emit({ type: 'error', code: 'session.create_failed', clientRef: create.clientRef, message: 'Sign in to Droid first' });
  await expect(fresh).toContainText('unsent first prompt');
  await shot(page, 'c2-returned');
});

test('C3 question ignores typing', async ({ page }) => {
  const b = await open(page, [A, B]);
  await chat(page, 'Alpha');
  await box(page).click();
  await page.keyboard.type('hel');
  b.emit({ type: 'question.requested', question: { appSessionId: 'a', requestId: 'q', questions: [{ index: 0, question: 'Which one?', options: [{ label: 'Apple' }, { label: 'Banana' }] }] } });
  await expect(page.getByText('Which one?')).toBeVisible();
  await page.keyboard.type('ab', { delay: 60 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  expect(b.commands.some((c) => c.type === 'question.respond')).toBe(false);
  await expect(page.getByText('Which one?')).toBeVisible();
  await page.waitForTimeout(1100);
  await page.keyboard.press('b');
  await page.waitForTimeout(200);
  if (!b.commands.some((c) => c.type === 'question.respond')) await page.keyboard.press('Enter');
  await expect.poll(() => b.commands.find((c) => c.type === 'question.respond')).toMatchObject({ cancelled: false, answers: [{ selected: ['Banana'] }] });
});

test('K1 palette ignores composing Enter', async ({ page }) => {
  await open(page, [B]);
  await expect(box(page)).toBeVisible();
  await page.getByRole('button', { name: /^Search/ }).first().click();
  const input = page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByRole('textbox')).first();
  await input.fill('settings');
  await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })));
  await page.waitForTimeout(200);
  await expect(input).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
});

const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
test.describe('phone', () => {
  test.use({ userAgent, deviceScaleFactor, isMobile, hasTouch, viewport: { width: 390, height: 844 } });
  for (const theme of ['light', 'dark']) {
    test(`C5 phone ${theme}`, async ({ page }) => {
      const b = await open(page, [A, B], theme);
      await page.getByRole('button', { name: 'Open navigation' }).click();
      await chat(page, 'Alpha');
      await box(page).fill('first queued');
      await box(page).press('ControlOrMeta+Enter');
      await expect(page.getByText(/1 queued/)).toBeVisible();
      b.emit({ type: 'error', appSessionId: 'a', message: 'It broke' });
      await expect(page.getByRole('button', { name: 'Send now' })).toBeVisible();
      await shot(page, `c5-phone-${theme}`);
    });
  }
});
