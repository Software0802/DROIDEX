import { expect, test, type WebSocketRoute } from '@playwright/test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { sessionSummary } from '../../src/test/sessionSummary';
import { pasteAttachment } from './pasteAttachment';

test('an offline quota reset keeps both prompts through reload until Send now', async ({
  page,
}) => {
  const now = Date.now();
  const resetsAt = now + 60_000;
  await page.clock.install({ time: now });
  const chat = sessionSummary('queued-chat', { cwd: '/repo' });
  const running = { ...chat, phase: 'running', streaming: true } as const;
  const sent: ClientCommand[] = [];
  let socket: WebSocketRoute | undefined;
  let seq = 0;
  const emit = (event: ServerEvent) => {
    seq += 1;
    socket?.send(
      JSON.stringify({
        type: 'events.batch',
        generation: 'queue',
        firstSeq: seq,
        lastSeq: seq,
        events: [{ seq, event }],
      }),
    );
  };
  await page.addInitScript(() =>
    localStorage.setItem('droid-workspaces', JSON.stringify(['/repo'])),
  );
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (route) => {
      socket = route;
      seq = 0;
      route.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command: ClientCommand = JSON.parse(message);
        if (command.type === 'sessions.list') emit({ type: 'sessions.list', sessions: [chat] });
        if (command.type === 'session.send') {
          sent.push(command);
          emit({ type: 'session.updated', session: running });
        }
      });
    },
  );
  await page.goto(process.env.DROIDEX_TEST_URL || '/');
  const row = page.locator('[data-testid="session-row"][data-app-session-id="queued-chat"]');
  await row.click();
  emit({ type: 'session.updated', session: running });
  await expect(page.getByRole('button', { name: 'Stop turn' })).toBeVisible();
  const composer = page.getByRole('textbox', { name: 'Prompt' });
  await pasteAttachment(page, async () => '/tmp/notes.txt');
  for (const text of ['first', 'second']) {
    await composer.fill(text);
    await composer.press('ControlOrMeta+Enter');
    await expect(composer).not.toContainText(text);
  }
  emit({
    type: 'session.updated',
    session: { ...chat, phase: 'failed', usageLimit: { resetsAt } },
  });
  await expect(page.getByText(/^Queued · sends when/)).toBeVisible();
  await page.clock.pauseAt(resetsAt - 100);
  if (!socket) throw new Error('Missing chat connection');
  await socket.close();
  // Cross the reset while the bridge is still backing off its first reconnect.
  await page.clock.runFor(200);
  await page.reload();
  await page.clock.resume();
  await row.click();
  await expect(page.getByRole('button', { name: 'Edit in composer' })).toHaveCount(2);
  expect(sent).toEqual([]);
  await page.getByRole('button', { name: 'Send now' }).dblclick();
  await expect
    .poll(() => sent)
    .toMatchObject([
      {
        type: 'session.send',
        text: 'first\n\n@/tmp/notes.txt',
        fileBlock: { paths: ['/tmp/notes.txt'], after: 0 },
      },
    ]);
  await expect(page.getByRole('button', { name: 'Edit in composer' })).toHaveCount(1);
});
