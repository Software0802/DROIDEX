import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderStatus } from '@droidex/protocol';
import { deferred } from './testing/deferred.js';
import { createSessionManagerTestContext } from './testing/sessionManagerTestContext.js';

test('only completed checks confirm a continuation account, including checks queued behind another refresh', async (t) => {
  const first = deferred<ProviderStatus>();
  const second = deferred<ProviderStatus>();
  const answers = [first, second];
  const h = createSessionManagerTestContext({
    providerProbes: new Map([
      ['codex', () => answers.shift()?.promise ?? Promise.reject(new Error('failed probe'))],
    ]),
  });
  t.after(() => h.dispose());
  const confirmations = () =>
    h.events.flatMap((event) => {
      if (event.type !== 'provider.status' || !event.requestId) return [];
      const status = event.statuses.find((entry) => entry.provider === 'codex');
      return [[event.requestId, status?.readiness, status?.accountLabel]];
    });

  const previous = h.handle({ type: 'provider.refresh' });
  await h.waitForIdle();
  const one = h.handle({ type: 'provider.refresh', requestId: 'one' });
  const two = h.handle({ type: 'provider.refresh', requestId: 'two' });
  first.resolve({ provider: 'codex', readiness: 'ready', models: [], accountLabel: 'old' });
  await previous;
  await h.waitForIdle();
  assert.deepEqual(confirmations(), []);
  second.resolve({ provider: 'codex', readiness: 'ready', models: [], accountLabel: 'new' });
  await Promise.all([one, two]);
  assert.deepEqual(confirmations(), [
    ['one', 'ready', 'new'],
    ['two', 'ready', 'new'],
  ]);

  await h.handle({ type: 'provider.refresh', requestId: 'retry' });
  assert.deepEqual(confirmations().at(-1), ['retry', 'error', undefined]);
});
