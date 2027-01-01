import { expect, test } from '@playwright/test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { sessionSummary } from '../../src/test/sessionSummary';

test('a late dictation result cannot enter the chat switched to', async ({ page }) => {
  const commands: ClientCommand[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
    const state: {
      pending?: (result: { text: string; tokens: string[]; timestamps: number[] }) => void;
      cancelled: boolean;
    } = { cancelled: false };
    Object.assign(window, { dictationTest: state });

    // A generated signal exercises the real capture and resampling path without
    // requesting a microphone or touching the user's recordings.
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        const audio = new AudioContext();
        const destination = audio.createMediaStreamDestination();
        const tone = audio.createOscillator();
        const gain = audio.createGain();
        gain.gain.value = 0.15;
        tone.connect(gain).connect(destination);
        tone.start();
        await audio.resume();
        return destination.stream;
      },
    });
    const dictation = {
      getSettings: async () => ({ enabled: true, key: 'AltRight' }),
      modelStatus: async () => ({
        installed: true,
        hasData: true,
        downloading: false,
        progress: null,
        error: null,
      }),
      onModelStatusChanged: () => () => {},
      transcribe: () =>
        new Promise<{ text: string; tokens: string[]; timestamps: number[] }>((resolve) => {
          state.pending = resolve;
        }),
      cancelTranscription: async () => {
        state.cancelled = true;
      },
    };
    const calls = {
      dictation,
      getAppUpdate: async () => null,
      setAppIcon: async () => {},
      setWindowAppearance: async () => {},
      bridgeInfo: async () => ({ port: 8765, token: '' }),
      sidecarStatus: async () => null,
      systemIdleTime: async () => 0,
      desktopPowerTier: async () => null,
      listEditors: async () => [],
      editorIcon: async () => null,
      getProfileImportResult: async () => null,
      repoStatus: async () => null,
      githubAvailable: () => new Promise(() => {}),
      getRemoteState: () => new Promise(() => {}),
      nativeBrowserSetShortcuts: async () => {},
    };
    Object.assign(window, {
      droidex: new Proxy(calls, {
        get: (target, name) =>
          String(name).startsWith('on') ? () => () => {} : Reflect.get(target, name),
      }),
    });
  });
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let sequence = 0;
      const emit = (event: ServerEvent) => {
        sequence += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'dictation-chat-switch',
            firstSeq: sequence,
            lastSeq: sequence,
            events: [{ seq: sequence, event }],
          }),
        );
      };
      socket.onMessage((message) => {
        if (typeof message !== 'string') return;
        const command = JSON.parse(message) as ClientCommand;
        commands.push(command);
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'sessions.list')
          emit({
            type: 'sessions.list',
            sessions: [
              sessionSummary('dictation-a', { title: 'Dictation A', cwd: '/repo' }),
              sessionSummary('dictation-b', { title: 'Dictation B', cwd: '/repo' }),
            ],
          });
        if (command.type === 'session.loadHistory')
          emit({ type: 'session.history', appSessionId: command.appSessionId, transcripts: [] });
      });
    },
  );
  await page.goto(process.env.DROIDEX_TEST_URL || '/');
  const row = (id: string) =>
    page.locator(`[data-testid="session-row"][data-app-session-id="${id}"]`);
  await row('dictation-a').click();
  const editor = page.getByRole('textbox', { name: 'Prompt' });
  await editor.fill('Draft A');
  await editor.press('End');
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltRight' }));
  });
  await expect(page.getByText('Listening… Press Esc to cancel.')).toBeVisible();
  // Headless Chromium may deliver audio slower than wall clock; allow the
  // captured clip to exceed the 0.4-second speech floor.
  await page.waitForTimeout(2500);
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', code: 'AltRight' }));
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(Reflect.get(window, 'dictationTest').pending)))
    .toBe(true);
  await row('dictation-b').click();
  await expect(page.locator('main').getByRole('button', { name: 'Dictation B' })).toBeVisible();
  await expect
    .poll(() =>
      commands.some(
        (command) =>
          command.type === 'session.loadHistory' && command.appSessionId === 'dictation-b',
      ),
    )
    .toBe(true);
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'dictationTest').cancelled))
    .toBe(true);
  await page.evaluate(async () => {
    Reflect.get(window, 'dictationTest').pending({ text: '你好', tokens: [], timestamps: [] });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  await expect(editor).not.toContainText('你好');
  await row('dictation-a').click();
  await expect(editor).toHaveText('Draft A');
  expect(commands.some((command) => command.type === 'session.send')).toBe(false);
});
