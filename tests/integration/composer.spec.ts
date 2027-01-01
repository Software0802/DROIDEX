import { expect, test, type Locator, type Page } from '@playwright/test';
import { sessionSummary } from '../../src/test/sessionSummary';
import { textEvent } from '../../src/test/textEvent';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { pasteAttachment } from './pasteAttachment';

const appUrl = process.env.DROIDEX_TEST_URL || '/';

// The draft is a CodeMirror editor: its content element is the textbox the
// user types into.
function composerOf(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Prompt' });
}

async function sendFirstPrompt(page: Page) {
  const submissions: ClientCommand[] = [];
  let openChat: (() => void) | undefined;
  let send: ((event: ServerEvent) => void) | undefined;
  let finishFirstTurn: (() => void) | undefined;
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        if (command.type === 'session.send' || command.type === 'question.respond')
          submissions.push(command);
        if (command.type !== 'session.create') return;
        submissions.push(command);
        if (submissions.length > 1) return;
        const event: ServerEvent = {
          type: 'session.created',
          clientRef: command.clientRef,
          session: sessionSummary('composer-test-chat', {
            goal: command.goal,
            title: command.title,
            phase: 'running',
            streaming: true,
          }),
        };
        let seq = 0;
        const emit = (event: ServerEvent) => {
          seq += 1;
          socket.send(
            JSON.stringify({
              type: 'events.batch',
              generation: 'composer-test',
              firstSeq: seq,
              lastSeq: seq,
              events: [{ seq, event }],
            }),
          );
        };
        send = emit;
        finishFirstTurn = () => {
          emit({ type: 'session.updated', session: { ...event.session, streaming: false } });
        };
        openChat = () => emit(event);
      });
    },
  );
  await page.goto(appUrl);
  const composer = composerOf(page);

  await composer.fill('ship **now**');
  await composer.press('Enter');
  await expect
    .poll(() => submissions)
    .toMatchObject([{ type: 'session.create', goal: 'ship **now**' }]);
  await expect(composer).not.toContainText('ship now');
  if (!openChat || !finishFirstTurn || !send) throw new Error('The test chat did not start a turn');
  return { composer, submissions, openChat, finishFirstTurn, send };
}

async function startComposerTurn(page: Page) {
  const turn = await sendFirstPrompt(page);
  turn.openChat();
  await expect(page.getByRole('button', { name: 'Stop turn' })).toBeVisible();
  return turn;
}

test('typing through an incoming question cannot answer it, but its own field works immediately', async ({
  page,
}) => {
  const { composer, submissions, send } = await startComposerTurn(page);
  await composer.fill('Please ');
  send({
    type: 'question.requested',
    question: {
      appSessionId: 'composer-test-chat',
      requestId: 'database',
      questions: [{ index: 0, question: 'Which database?', options: [{ label: 'Alpha' }] }],
    },
  });
  const answer = page.getByRole('textbox', { name: 'Your own answer' });
  await expect(answer).toBeVisible();
  await page.keyboard.type('be careful 1');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeDisabled();

  await answer.click();
  await page.keyboard.type('beta1');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => submissions.slice(1))
    .toMatchObject([
      { type: 'question.respond', cancelled: false, answers: [{ selected: [], custom: 'beta1' }] },
    ]);
});

test('composer drafts stay with their chats across switching and reload', async ({ page }) => {
  const sessions = [
    sessionSummary('draft-chat-a', { title: 'Draft chat A', cwd: '/repo' }),
    sessionSummary('draft-chat-b', { title: 'Draft chat B', cwd: '/repo' }),
  ];
  let send: (event: ServerEvent) => void = () => undefined;
  let withdrawal: ClientCommand | undefined;
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let sequence = 0;
      const emit = (send = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'composer-draft-test',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      });
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions });
        }
        if (command.type === 'session.withdrawSteer') withdrawal = command;
      });
    },
  );
  await page.goto(appUrl);

  const rowA = page.locator('[data-testid="session-row"][data-app-session-id="draft-chat-a"]');
  const rowB = page.locator('[data-testid="session-row"][data-app-session-id="draft-chat-b"]');
  const composer = composerOf(page);
  const visualizeChip = page.getByRole('button', { name: 'Remove Visualize' });
  await expect(rowA).toBeVisible();
  await expect(rowB).toBeVisible();

  await rowA.click();
  // Picked first, Visualize leads the draft; the words follow it.
  await page.getByRole('button', { name: 'Add files or a plugin' }).click();
  await page
    .getByRole('dialog', { name: 'Add to this prompt' })
    .getByText('Visualize', { exact: true })
    .click();
  await composer.fill('alpha draft');

  await rowB.click();
  await expect(composer).not.toContainText('alpha draft');
  await expect(visualizeChip).toHaveCount(0);
  await composer.fill('beta draft');

  await rowA.click();
  await expect(composer).toHaveText('alpha draft');
  await expect(visualizeChip).toBeVisible();

  await page.reload();
  await expect(rowA).toBeVisible();
  await rowA.click();
  await expect(composer).toHaveText('alpha draft');
  await expect(visualizeChip).toBeVisible();

  await rowB.click();
  await expect(composer).toHaveText('beta draft');
  await expect(visualizeChip).toHaveCount(0);

  // A steer taken back in B while A shows an old prompt joins B's draft, and
  // neither draft replaces the other.
  for (const appSessionId of ['draft-chat-a', 'draft-chat-b']) {
    send({
      type: 'event.appended',
      event: textEvent(`${appSessionId}-prompt`, {
        appSessionId,
        sourceSessionId: 'user',
        author: 'user',
        text: 'already sent',
      }),
    });
  }
  send({
    type: 'session.updated',
    session: {
      ...sessions[1],
      phase: 'running',
      streaming: true,
      pendingSteers: [{ id: 'steer-b', text: 'beta steer', sentAt: 1, canWithdraw: true }],
    },
  });
  await page.getByText('beta steer').hover();
  await page.getByRole('button', { name: 'Take back to edit' }).click();
  await rowA.click();
  await expect(composer).toHaveText('alpha draft');
  await expect(page.getByTestId('chat-view')).toContainText('already sent');
  await composer.press('ControlOrMeta+Home');
  await composer.press('ArrowUp');
  await expect(composer).toHaveText('already sent');
  if (withdrawal?.type !== 'session.withdrawSteer') throw new Error('The steer was not withdrawn');
  send({
    type: 'session.steerWithdrawn',
    appSessionId: 'draft-chat-b',
    steerId: 'steer-b',
    requestId: withdrawal.requestId,
    withdrawn: true,
    text: 'beta steer',
  });
  await rowB.click();
  await expect(composer).toHaveText(/^beta draft\s*beta steer$/);
  await composer.press('ControlOrMeta+End');
  await composer.pressSequentially('!');
  await rowA.click();
  await composer.press('ArrowDown');
  await expect(composer).toHaveText('alpha draft');
});

test('the first prompt opens a chat and a queued follow-up waits for its turn', async ({
  page,
}) => {
  const { composer, submissions, finishFirstTurn } = await startComposerTurn(page);
  await composer.fill('Keep going');
  await composer.press('ControlOrMeta+Enter');
  const queue = page.getByText('Queued · sends after the current turn');
  await expect(queue).toBeVisible();
  await expect(composer).not.toContainText('Keep going');
  expect(submissions).toHaveLength(1);

  finishFirstTurn();
  await expect
    .poll(() => submissions.at(1))
    .toEqual({
      type: 'session.send',
      appSessionId: 'composer-test-chat',
      requestId: expect.stringMatching(/^local-q-/),
      text: 'Keep going',
      typed: true,
    });
  await expect(queue).not.toBeVisible();
});

test('pressing Enter twice sends one draft and retyping the same words sends another', async ({
  page,
}) => {
  const { composer, submissions, finishFirstTurn } = await startComposerTurn(page);
  finishFirstTurn();
  await expect(page.getByRole('button', { name: 'Stop turn' })).toHaveCount(0);

  await composer.fill('Keep going');
  await composer.evaluate(async (editor) => {
    const sent = Promise.withResolvers<void>();
    const send = WebSocket.prototype.send;
    const enter = () =>
      editor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    try {
      WebSocket.prototype.send = function (data) {
        send.call(this, data);
        if (typeof data === 'string' && JSON.parse(data).type === 'session.send') sent.resolve();
      };
      enter();
      await sent.promise;
    } finally {
      WebSocket.prototype.send = send;
    }
    // Let the send promises settle without yielding to the render that clears the draft.
    for (let i = 0; i < 8; i++) await Promise.resolve();
    enter();
  });
  await expect(composer).not.toContainText('Keep going');
  const message = { type: 'session.send', appSessionId: 'composer-test-chat', text: 'Keep going' };
  await expect.poll(() => submissions.slice(1)).toMatchObject([message]);

  await composer.fill('Keep going');
  await composer.press('Enter');
  await expect(composer).not.toContainText('Keep going');
  await expect.poll(() => submissions.slice(1)).toMatchObject([message, message]);
});

test('opening the first chat and remounting its pane cannot resend a pending draft', async ({
  page,
}) => {
  const saved = Promise.withResolvers<string>();
  const { composer, submissions, openChat, finishFirstTurn } = await sendFirstPrompt(page);
  await composer.fill('Read my notes');
  await pasteAttachment(page, () => saved.promise);
  await composer.press('Enter');

  openChat();
  const working = page.getByTestId('chat-view').getByText('Working', { exact: true });
  await expect(working).toBeVisible();
  finishFirstTurn();
  await expect(working).toHaveCount(0);
  await expect(composer).toHaveText('Read my notes');
  await composer.press('Enter');

  // Switching tabs unmounts the split pane while its attachment is still saving.
  await page.keyboard.press('ControlOrMeta+d');
  await expect(composer).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+t');
  await expect(composer).toHaveCount(1);
  await page.getByRole('tab').first().click();
  await expect(composer).toHaveCount(2);
  const original = composer.first();
  await expect(original).toHaveText('Read my notes');
  await original.press('Enter');
  saved.resolve('/tmp/notes.txt');

  await expect(original).not.toContainText('Read my notes');
  await original.fill('Continue here');
  await original.press('Enter');
  await expect
    .poll(() => submissions.slice(1))
    .toMatchObject([
      { type: 'session.create', goal: 'Read my notes\n\n@/tmp/notes.txt' },
      { type: 'session.send', appSessionId: 'composer-test-chat', text: 'Continue here' },
    ]);
});

test('a queued follow-up sends when its attachment finishes after the current turn', async ({
  page,
}) => {
  const { composer, submissions, finishFirstTurn } = await startComposerTurn(page);
  const savedAttachment = Promise.withResolvers<string>();
  await pasteAttachment(page, () => savedAttachment.promise);

  await composer.fill('Read my notes');
  await composer.press('ControlOrMeta+Enter');
  const working = page.getByTestId('chat-view').getByText('Working', { exact: true });
  await expect(working).toBeVisible();
  finishFirstTurn();
  await expect(working).toHaveCount(0);
  expect(submissions).toHaveLength(1);

  savedAttachment.resolve('/tmp/notes.txt');
  await expect(composer).not.toContainText('Read my notes');
  await expect
    .poll(() => submissions.slice(1))
    .toEqual([
      {
        type: 'session.send',
        appSessionId: 'composer-test-chat',
        requestId: expect.stringMatching(/^local-q-/),
        text: 'Read my notes\n\n@/tmp/notes.txt',
        fileBlock: { paths: ['/tmp/notes.txt'], after: 0 },
      },
    ]);
  await expect(page.getByText('Queued · sends after the current turn')).not.toBeVisible();
});

test('a long paste becomes a chip that can be edited, queued, taken back and sent whole', async ({
  page,
}) => {
  const { composer, submissions, finishFirstTurn } = await startComposerTurn(page);
  const lines = Array.from({ length: 120 }, (_, index) => `line ${String(index + 1)}`);
  await composer.evaluate((editor, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    editor.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
    );
  }, lines.join('\n'));

  const chip = page.getByRole('button', { name: 'Open pasted text: line 1' });
  await expect(chip).toContainText('Pasted · 120 lines');
  await expect(composer).not.toContainText('line 1');

  await chip.click();
  const pasted = page.getByRole('textbox', { name: 'Pasted text' });
  await expect(pasted).toHaveValue(lines.join('\n'));
  await pasted.fill(['edited first line', ...lines.slice(1)].join('\n'));
  await page.keyboard.press('Escape');
  await expect(pasted).toHaveCount(0);

  const editedChip = page.getByRole('button', { name: 'Open pasted text: edited first line' });
  await expect(editedChip).toBeVisible();
  await composer.fill('Explain this log');
  await composer.press('ControlOrMeta+Enter');

  const waiting = page.getByText('Pasted · 120 lines');
  await expect(editedChip).toHaveCount(0);
  await expect(waiting).toBeVisible();
  await waiting.hover();
  await page.getByRole('button', { name: 'Edit in composer' }).click();
  await expect(editedChip).toBeVisible();
  await expect(composer).toHaveText('Explain this log');

  await composer.press('ControlOrMeta+Enter');
  await expect(editedChip).toHaveCount(0);
  finishFirstTurn();
  await expect
    .poll(() => submissions.at(1))
    .toEqual({
      type: 'session.send',
      appSessionId: 'composer-test-chat',
      requestId: expect.stringMatching(/^local-q-/),
      text: [
        'Explain this log',
        '',
        '<pasted-content>',
        'edited first line',
        ...lines.slice(1),
        '</pasted-content>',
      ].join('\n'),
    });
  // The sent message shows the same card, never the block it travelled in.
  await expect(editedChip).toBeVisible();
  await expect(page.getByTestId('chat-view')).not.toContainText('pasted-content');
});
