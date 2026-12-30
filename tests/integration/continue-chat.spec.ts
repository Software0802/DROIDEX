import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { ClientCommand, ProviderStatus, ServerEvent } from '@droidex/protocol';
import { sessionSummary } from '../../src/test/sessionSummary';

const codex: ProviderStatus = {
  provider: 'codex',
  readiness: 'ready',
  accountLabel: 'Account A',
  defaultModelId: 'first',
  models: [
    { id: 'first', displayName: 'First model', isCustom: false },
    { id: 'second', displayName: 'Second model', isCustom: false },
  ],
};

async function limitedChat(page: Page, mode: 'auto' | 'spec' = 'auto') {
  const source = sessionSummary('limited', { cwd: '/repo', usageLimit: {}, interactionMode: mode });
  const forks: ClientCommand[] = [];
  const checks: string[] = [];
  let socket: WebSocketRoute;
  let generation = 0;
  let seq = 0;
  function emit(event: ServerEvent) {
    seq++;
    socket.send(
      JSON.stringify({
        type: 'events.batch',
        generation: String(generation),
        firstSeq: seq,
        lastSeq: seq,
        events: [{ seq, event }],
      }),
    );
  }
  await page.addInitScript(() =>
    localStorage.setItem('droid-workspaces', JSON.stringify(['/repo'])),
  );
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (route) => {
      socket = route;
      seq = 0;
      if (generation++) {
        socket.send(
          JSON.stringify({
            type: 'bridge.snapshot',
            generation: String(generation),
            lastSeq: 0,
            reason: 'generation_changed',
            snapshot: {
              runtime: { mode: 'cli_auth', droidPath: '/bin/droid', apiKeyConfigured: false },
              sessions: [source],
              children: [],
              processes: {},
              persistence: { durable: true, hadUnflushedWork: false },
              interrupted: [],
              approvals: [],
              questions: [],
              secrets: [],
            },
          }),
        );
      }
      route.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'sessions.list') {
          emit({ type: 'sessions.list', sessions: [source] });
          emit({ type: 'provider.status', statuses: [codex] });
        }
        if (command.type === 'provider.refresh' && command.requestId)
          checks.push(command.requestId);
        if (command.type === 'session.fork') forks.push(command);
      });
    },
  );
  await page.goto('/');
  await page.locator('[data-testid="session-row"][data-app-session-id="limited"]').click();
  const draft = page.getByRole('textbox', { name: 'Prompt' });
  await draft.fill('Keep my draft');
  const open = page.getByRole('button', { name: 'Continue with…' });
  await open.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Continue with another agent' });
  await expect(dialog).toBeVisible();
  return {
    emit,
    forks,
    checks,
    open,
    draft,
    dialog,
    restart: () => socket.close(),
    agent: dialog.getByRole('button', { name: 'Codex', exact: true }),
    send: dialog.getByRole('button', { name: /^Send/ }),
  };
}

test('a continuation waits for its own check after a reconnect and sends once', async ({
  page,
}) => {
  const h = await limitedChat(page);
  await expect(h.send).toBeDisabled();
  await expect.poll(() => h.checks.length).toBeGreaterThan(0);
  const old = h.checks.at(-1);
  h.emit({ type: 'provider.status', statuses: [codex], requestId: old });
  await h.agent.press('Enter');
  const model = h.dialog.getByRole('button', { name: 'First model' });
  await model.press('Enter');
  const search = page.getByPlaceholder('Search models');
  await expect(search).toBeVisible();
  await h.restart();
  await expect(search).toBeHidden();
  await expect.poll(() => h.checks.at(-1)).not.toEqual(old);
  h.emit({ type: 'provider.status', statuses: [codex], requestId: old });
  h.emit({ type: 'provider.status', statuses: [codex] });
  await expect(h.dialog.getByText('Checking agents…')).toBeVisible();
  await expect(h.send).toBeDisabled();
  const next = { ...codex, accountLabel: 'Account B' };
  h.emit({ type: 'provider.status', statuses: [next], requestId: h.checks.at(-1) });
  await expect(h.agent).toBeVisible();
  await expect(h.send).toBeDisabled();
  await h.agent.press('Enter');
  await expect(h.dialog.getByText(/Account B/)).toBeVisible();
  await expect(search).toBeHidden();
  await model.press('Enter');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(h.dialog.getByRole('button', { name: 'Second model' })).toBeVisible();
  await h.dialog.getByRole('textbox', { name: 'First message' }).fill('New request');
  await h.send.evaluate((button) => {
    if (button instanceof HTMLButtonElement) {
      button.click();
      button.click();
    }
  });
  await expect
    .poll(() => h.forks)
    .toMatchObject([
      {
        appSessionId: 'limited',
        provider: 'codex',
        modelId: 'second',
        expectedAccountLabel: 'Account B',
        prompt: 'New request',
      },
    ]);
  await expect(page.getByRole('button', { name: 'Starting chat…' })).toBeDisabled();
  await h.restart();
  await expect(h.open).toBeEnabled();
  await expect(h.draft).toHaveText('Keep my draft');
  expect(h.forks).toHaveLength(1);
});

test('stale checks, a changed account and a failed retry cannot authorize a send', async ({
  page,
}) => {
  const h = await limitedChat(page);
  await expect.poll(() => h.checks.length).toBeGreaterThan(0);
  const first = h.checks.at(-1);
  h.emit({ type: 'provider.status', statuses: [codex], requestId: first });
  await h.agent.press('Enter');
  await expect(h.send).toBeEnabled();
  h.emit({ type: 'provider.status', statuses: [{ ...codex, accountLabel: 'Account B' }] });
  await expect(h.send).toBeDisabled();
  const retry = h.dialog.getByRole('button', { name: 'Check again' });
  await retry.press('Enter');
  await expect.poll(() => h.checks.at(-1)).not.toEqual(first);
  h.emit({ type: 'provider.status', statuses: [codex], requestId: first });
  h.emit({
    type: 'provider.status',
    statuses: [{ ...codex, readiness: 'error' }],
    requestId: h.checks.at(-1),
  });
  await expect(retry).toBeVisible();
  await expect(h.agent).toHaveCount(0);
  await expect(h.send).toBeDisabled();
  expect(h.forks).toEqual([]);
});

test('Spec cannot silently become Auto', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('droid-theme', JSON.stringify({ mode: 'light' })),
  );
  const h = await limitedChat(page, 'spec');
  await expect.poll(() => h.checks.length).toBeGreaterThan(0);
  h.emit({ type: 'provider.status', statuses: [codex], requestId: h.checks.at(-1) });
  await h.agent.press('Enter');
  await expect(h.dialog.getByRole('alert')).toContainText('does not support Spec');
  await expect(h.send).toBeDisabled();
  expect(h.forks).toEqual([]);
});
