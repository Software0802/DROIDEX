import test from 'node:test';
import assert from 'node:assert/strict';
import { collect, fixture } from '../../testing/devinProviderFixture.js';
import { projectRuntime } from '../../testing/projectRuntimeFixture.js';
import { sessionSummary } from '../../testing/sessionSummaryFixture.js';
import { ProviderTranscriptFile } from '../ProviderTranscriptFile.js';
import { DevinProvider } from './DevinProvider.js';

for (const revoke of [false, true]) {
  test(
    revoke
      ? 'Devin honors Off selected during Auto-fix repair'
      : 'Devin repairs a failed Auto-fix restore before the next ordinary prompt',
    async (t) => {
      const h = await fixture(t);
      const session = await h.create();
      await session.setAutonomy('high');
      const configure = session['configure'].bind(session);
      let allowed = true;
      session['configure'] = async (id, value) => {
        if (value === 'bypass') throw new Error('restore failed');
        await configure(id, value);
        if (value === 'accept-edits') allowed = false;
      };
      assert.deepEqual(await collect(session.stream('unsent', undefined, true, () => allowed)), []);
      let revocation: Promise<void> | undefined;
      session['configure'] = async (id, value) => {
        if (revoke && value === 'bypass') revocation = session.setAutonomy('off');
        await configure(id, value);
      };
      await collect(session.stream('empty'));
      await revocation;
      const modes = [];
      let mode;
      for (const request of await h.requests()) {
        if (request.method === 'session/set_config_option') mode = request.params?.value;
        if (request.method === 'session/prompt') modes.push(mode);
      }
      assert.deepEqual(modes, [revoke ? 'accept-edits' : 'bypass']);
    },
  );
}

test('Devin refuses reopening a done Project worker for Auto-fix because it cannot reliably guard subsessions', async (t) => {
  const appSessionId = 'finished';
  const { h, runtime, id } = await projectRuntime([
    {
      id: 'T1',
      title: 'Build the release',
      state: 'working',
      workers: [{ id: 'W1', state: 'done', harness: 'devin', label: 'builder', appSessionId }],
    },
  ]);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const devin = await fixture(t);
  const original = await devin.create();
  await original.close();
  const summary = sessionSummary({
    appSessionId,
    provider: 'devin',
    providerSessionId: original.providerSessionId,
    cwd: devin.cwd,
    projectTools: 'worker-5',
    autonomy: 'high',
  });
  const transcript = new ProviderTranscriptFile(appSessionId, () => summary);
  await transcript.appendPrompt('Original assignment');
  await transcript.flush();
  h.fixture.seedHistorySummaries([summary]);
  await h.whenSessionHistoryReady();

  const receipt = await runtime.autoFix(appSessionId, 'Fix CI', () => true);
  assert.notEqual(receipt.status, 'accepted');
  assert.ok(id);
  assert.deepEqual(
    (await devin.requests()).filter((r) => r.method === 'session/prompt'),
    [],
  );
  assert.equal(h.manager.isSessionLive(appSessionId), false);
});

test('Devin Full access sends Auto-fix through approval and restores bypass after refusal', async (t) => {
  const h = await fixture(t);
  const session = await h.create();
  await session.setAutonomy('high');
  const turn = session.stream('empty', undefined, true);
  assert.deepEqual((await turn.next()).value, { done: true });
  assert.equal(session.autonomy, 'high');
  await turn.return();
  await assert.rejects(collect(session.stream('refuse', undefined, true)), /Devin refused/);
  let mode;
  const promptModes = [];
  for (const request of await h.requests()) {
    if (request.method === 'session/set_config_option') mode = request.params?.value;
    if (request.method === 'session/prompt') promptModes.push(mode);
  }
  assert.deepEqual(promptModes, ['accept-edits', 'accept-edits']);
  assert.equal(mode, 'bypass');
});

test('Auto-fix clamps bypass before a queued Devin downgrade can take effect', async (t) => {
  const h = await fixture(t);
  const session = await h.create();
  await session.setAutonomy('high');
  const turn = collect(session.stream('empty', undefined, true));
  // Let the turn enqueue its clamp, but not yet dispatch the native mode change.
  await Promise.resolve();
  await Promise.all([turn, session.setAutonomy('low')]);
  let mode;
  const promptModes = [];
  for (const request of await h.requests()) {
    if (request.method === 'session/set_config_option') mode = request.params?.value;
    if (request.method === 'session/prompt') promptModes.push(mode);
  }
  assert.deepEqual(promptModes, ['accept-edits']);
  assert.equal(session.autonomy, 'low');
});

test('Devin refuses resuming a Project worker session with an explicit reason', async (t) => {
  const h = await fixture(t);
  const session = await h.create();
  await session.close();
  const provider = new DevinProvider();
  await assert.rejects(
    provider.resume(session.providerSessionId, {
      ...h.input,
      appSessionId: 'worker-devin',
      projectRole: 'worker',
    }),
    /Devin cannot run guarded subsessions/,
  );
});
