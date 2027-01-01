import assert from 'node:assert/strict';
import test from 'node:test';

import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';

test("words the user types in the lead's chat can be forwarded whole as the user's", async (t) => {
  const { h, runtime, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  const worker = new FakeFactorySession('worker', {}, h.calls);
  h.runtime.createQueue.push(new FakeFactorySession('lead', {}, h.calls), worker);
  historyLoaded.resolve();
  await runtime.start();
  await runtime.deliver(id, 'Ship it', () => true);
  const lead = served.get('lead')?.server;
  assert.ok(lead);
  const call = toolCaller(lead);
  await call('update_plan', {
    ...plan,
    tasks: plan.tasks.slice(0, 2),
  });
  await call('start_agent', start);
  // The silent first turn prompts the worker for its missing report.
  await worker.waitForPrompts(2);
  await h.manager.registry.getLive(worker.sessionId)?.turn.turnPromise;

  const words = { task: 'T1', sender: 'user', text: 'Keep the old flag name.' };
  await call('message_agent', words, /copied whole/);
  await h.handle({ type: 'session.send', appSessionId: 'lead', text: words.text });
  await call('message_agent', words);
  await worker.waitForPrompts(3);
  assert.match(
    worker.prompts[2] ?? '',
    /^Forwarded from project chat .+\n\nKeep the old flag name\.$/,
  );
});
