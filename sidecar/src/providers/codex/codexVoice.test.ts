import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderVoiceEvent } from '../session.js';
import type { AppServerClient } from './appServer.js';
import { CodexVoice } from './codexVoice.js';

function voiceClient(version: string, handlers: Record<string, () => unknown> = {}) {
  const requests: { method: string; params: unknown }[] = [];
  const notifications = new Map<string, (params: unknown) => void>();
  const client = {
    version,
    request: async (method: string, params: unknown) => {
      requests.push({ method, params });
      return handlers[method]?.();
    },
    onNotification: (method: string, listener: (params: unknown) => void) => {
      notifications.set(method, listener);
    },
  } as unknown as AppServerClient;
  const voice = new CodexVoice(
    client,
    () => 'thread',
    async () => {},
  );
  return { voice, requests, notifications };
}

test('sends a saved voice only to Codex app servers that accept it', async () => {
  for (const [version, canChoose] of [
    ['0.173.0', true],
    ['0.174.0', false],
    ['0.180.0', false],
  ] as const) {
    const { voice, requests } = voiceClient(version, {
      'thread/realtime/listVoices': () => ({ voices: { v3: ['alloy'] } }),
    });
    assert.deepEqual((await voice.listVoices()).voices, canChoose ? ['alloy'] : []);
    await voice.start({ sdp: 'offer', attempt: 'one', voice: 'alloy' });
    const start = requests.find(({ method }) => method === 'thread/realtime/start');
    assert.ok(start);
    assert.equal(Object.hasOwn(start.params as object, 'voice'), canChoose);
    assert.equal(
      requests.some(({ method }) => method === 'thread/realtime/listVoices'),
      canChoose,
    );
  }
});

test('redial waits for a cancelled handshake and takes only its own answer', async () => {
  const first = Promise.withResolvers<void>();
  const offered = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const stopping = Promise.withResolvers<void>();
  let offers = 0;
  const { voice, requests, notifications } = voiceClient('0.174.0', {
    'thread/realtime/start': () => {
      if (++offers !== 1) return;
      offered.resolve();
      return first.promise;
    },
    'thread/realtime/stop': () => {
      stopping.resolve();
      return closed.promise;
    },
  });
  const events: ProviderVoiceEvent[] = [];
  voice.onEvent((event) => events.push(event));
  const original = voice.start({ sdp: 'first offer', attempt: 'one' });
  await offered.promise;
  await voice.stop();
  const retry = voice.start({ sdp: 'second offer', attempt: 'two' });
  notifications.get('thread/realtime/sdp')?.({ sdp: 'old answer' });
  first.resolve();
  await stopping.promise;
  assert.equal(offers, 1);
  closed.resolve();
  await Promise.all([original, retry]);
  notifications.get('thread/realtime/closed')?.({});
  notifications.get('thread/realtime/sdp')?.({ sdp: 'new answer' });
  assert.deepEqual(
    requests.map(({ method }) => method),
    ['thread/realtime/start', 'thread/realtime/stop', 'thread/realtime/start'],
  );
  assert.deepEqual(events, [
    { kind: 'closed' },
    { kind: 'answer', sdp: 'new answer', attempt: 'two' },
  ]);
  assert.equal(voice.isLive(), true);
});
