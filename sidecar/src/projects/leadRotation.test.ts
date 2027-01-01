import assert from 'node:assert/strict';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { deferred } from '../testing/deferred.js';
import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { projectRuntime } from '../testing/projectRuntimeFixture.js';
import { LEAD_SEGMENT_AGE, currentLeadSegment, leadSegmentDue } from './leadSegment.js';
import { ProjectStore } from './projectStore.js';

async function startLead(t: TestContext) {
  const fixture = await projectRuntime();
  const { h, runtime, id, historyLoaded } = fixture;
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const old = new FakeFactorySession('old-lead', {}, h.calls);
  h.runtime.createQueue.push(old);
  historyLoaded.resolve();
  await runtime.start();
  const receipt = await runtime.deliver(id, 'Start the test', () => true);
  assert.equal(receipt.status, 'accepted');
  await receipt.settled;
  const summary = h.manager.registry.getCanonicalSummary('old-lead');
  assert.ok(summary);
  return { ...fixture, old, summary };
}

test('the fifteenth proven completion waits until the current turn settles and keeps the chat key', async (t) => {
  const { h, runtime, projects, id, old, summary } = await startLead(t);
  const { appSessionId } = summary;
  for (let count = 1; count < 15; count++)
    await runtime.notifyCompaction(appSessionId, `completion-${String(count)}`);
  await runtime.notifyCompaction(appSessionId, 'completion-14');
  assert.equal(projects.find(id)?.leadSegment?.completions.length, 14);

  const turn = old.deferNextStream();
  const busy = h.handle({ type: 'session.send', appSessionId, text: 'Finish first' });
  await old.waitForPrompts(2);
  await runtime.notifyCompaction(appSessionId, 'completion-15');
  await runtime.notifyCompaction(appSessionId, 'completion-15');

  const open = deferred();
  const opening = deferred();
  const next = new FakeFactorySession('new-lead', {}, h.calls);
  h.runtime.createQueue.push(next);
  const create = h.runtime.createSession.bind(h.runtime);
  t.mock.method(h.runtime, 'createSession', async (...args: Parameters<typeof create>) => {
    opening.resolve();
    await open.promise;
    return create(...args);
  });
  assert.equal(h.manager.registry.getCanonicalSummary(appSessionId)?.providerSessionId, 'old-lead');
  assert.equal(next.prompts.length, 0);
  turn.resolve();
  await busy;
  await h.waitForIdle();
  assert.equal(next.prompts.length, 0);
  const handoff = h.handle({
    type: 'session.send',
    appSessionId,
    text: 'Continue on the same page',
  });
  await opening.promise;
  await h.handle({ type: 'session.send', appSessionId, text: 'First queued message' });
  await projects.queueWake(id, { kind: 'report', text: 'A member finished a check' });
  await h.handle({ type: 'session.send', appSessionId, text: 'Second queued message' });
  open.resolve();
  await handoff;
  await next.waitForPrompts(4);
  await h.waitForIdle();
  const changed = h.manager.registry.getCanonicalSummary(appSessionId);
  assert.equal(changed?.providerSessionId, 'new-lead');
  assert.equal(changed?.appSessionId, appSessionId);
  assert.equal(changed?.title, summary.title);
  assert.deepEqual(changed?.compactedFromProviderSessionIds, ['old-lead']);
  assert.match(next.prompts[0], /Continue on the same page/);
  assert.match(next.prompts[1], /First queued message/);
  assert.match(next.prompts[2], /A member finished a check/);
  assert.match(next.prompts[3], /Second queued message/);
  assert.equal(old.prompts.length, 2);

  const [saved] = await new ProjectStore(join(h.home, 'projects', 'records.json')).load();
  assert.equal(saved.lead.appSessionId, appSessionId);
  assert.equal(saved.leadSegment?.completions.length, 0);
});

test('the time boundary survives disk readback and a failed open returns to the old binding', async (t) => {
  const { h, projects, id, old, summary } = await startLead(t);
  const { appSessionId } = summary;
  const now = Date.now();
  await projects.leadSessions.editLeadSegment(
    id,
    summary,
    () => true,
    (segment) => ({
      ...segment,
      startedAt: now - LEAD_SEGMENT_AGE,
    }),
  );
  const [saved] = await new ProjectStore(join(h.home, 'projects', 'records.json')).load();
  const segment = currentLeadSegment(saved.leadSegment, summary, now);
  assert.equal(leadSegmentDue(segment, now - 1000), false);
  assert.equal(leadSegmentDue(segment, now), true);
  const create = h.runtime.createSession.bind(h.runtime);
  const attempts = t.mock.method(h.runtime, 'createSession', () =>
    Promise.reject(new Error('Injected launch failure')),
  );
  await h.handle({ type: 'session.send', appSessionId, text: 'First fallback' });
  assert.equal(attempts.mock.callCount(), 1);
  assert.match(old.prompts.at(-1) ?? '', /First fallback/);
  assert.equal(h.manager.registry.getCanonicalSummary(appSessionId)?.providerSessionId, 'old-lead');

  attempts.mock.mockImplementation(create);
  const next = new FakeFactorySession('new-after-failure', {}, h.calls);
  h.runtime.createQueue.push(next);
  await h.handle({ type: 'session.send', appSessionId, text: 'Second attempt' });
  await next.waitForPrompts(1);
  assert.match(next.prompts[0], /Second attempt/);
  assert.equal(attempts.mock.callCount(), 2);
});

test('a context failure uses the replacement once and keeps an unfinished wake across restart', async (t) => {
  const { ContextWindowExceededError } = await import('../providers/contextWindowExceeded.js');
  const { h, projects, id, old, summary } = await startLead(t);
  const next = new FakeFactorySession('emergency-lead', {}, h.calls);
  old.nextStreamError = new ContextWindowExceededError('The test context filled.');
  next.nextStreamError = new ContextWindowExceededError('The new test context also filled.');
  h.runtime.createQueue.push(next);
  await projects.queueWake(id, { kind: 'report', text: 'A member has results to inspect' });
  await next.waitForPrompts(1);
  await h.manager.registry.getLive(summary.appSessionId)?.turn.turnPromise;
  assert.equal(next.prompts.length, 1);
  assert.match(next.prompts[0], /Continue the interrupted turn/);
  assert.equal(old.prompts.filter((prompt) => prompt.includes('results to inspect')).length, 1);

  const root = join(h.home, 'projects');
  const { ProjectService } = await import('./ProjectService.js');
  const reopened = await ProjectService.open(root, () => undefined);
  const record = reopened.find(id);
  assert.equal(record?.lead.appSessionId, summary.appSessionId);
  assert.equal(record?.leadSegment?.emergencyTried, true);
  assert.equal(record?.inbox[0]?.dispatch?.state, 'accepted');
  assert.deepEqual(await reopened.claimLeadWake(id), []);
});

test('a wake with no provider receipt stays on disk and does not run again', async (t) => {
  const { h, projects, id, old } = await startLead(t);
  old.queueStreamEvents([]);
  old.nextStreamError = new Error('The transport disconnected before acknowledging receipt.');
  await projects.queueWake(id, { kind: 'report', text: 'An ambiguous report' });
  await old.waitForPrompts(2);
  const { ProjectService } = await import('./ProjectService.js');
  const reopened = await ProjectService.open(join(h.home, 'projects'), () => undefined);
  assert.equal(reopened.find(id)?.inbox[0]?.dispatch?.state, 'started');
  assert.deepEqual(await reopened.claimLeadWake(id), []);
  assert.equal(old.prompts.length, 2);
});

test('automatic stow archives dated team facts and leaves protected entries available', async (t) => {
  const { project } = await import('../testing/leadToolFixture.js');
  const { makeMemory } = await import('./projectMemory.js');
  const { renderTeam } = await import('./formats.js');
  const { ProjectFolder } = await import('./projectFolder.js');
  const { ProjectService } = await import('./ProjectService.js');
  const fixture = await project(t);
  const { root, id } = fixture;
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const expired = makeMemory(
    'Build cache：The temporary cache lives here.',
    'Team',
    now - 31 * day,
    { lifetime: '30-days' },
  );
  const short = makeMemory('Test window：The test starts in the morning.', 'Team', now - 8 * day, {
    lifetime: '7-days',
  });
  const protectedEntry = makeMemory('User choice：Keep the files here.', 'User', now - 31 * day, {
    lifetime: '30-days',
    authorship: 'user',
  });
  const legacy = 'Legacy：Leave this unclassified.';
  const fresh = makeMemory('Fixture：Keep this for the next check.', 'Team', now - day, {
    lifetime: '7-days',
  });
  const folder = new ProjectFolder(root);
  await folder.put(
    id,
    'TEAM.md',
    renderTeam({
      rules: ['Safety：Keep production untouched.'],
      decisions: [expired.stored, short.stored, protectedEntry.stored, legacy, fresh.stored],
      routing: [],
    }),
  );
  await new ProjectStore(join(root, 'records.json')).save([
    {
      ...fixture.service.leadRecord(id),
      tidy: { team: [expired.text, short.text, protectedEntry.text, legacy, fresh.text] },
    },
  ]);
  const projects = await ProjectService.open(
    root,
    () => undefined,
    () => now,
  );
  await projects.memory.expireLeadMemory(id, () => undefined);
  const { content } = await folder.read(id, 'TEAM.md');
  assert.doesNotMatch(content, /Build cache|Test window/);
  assert.match(content, /Safety/);
  assert.match(content, /User choice/);
  assert.match(content, /Legacy/);
  assert.match(content, /Fixture/);
  const history = await projects.memory.readForAgent(id, 'lead', 'history', 'tidied');
  assert.match(history.content, /Build cache/);
  assert.match(history.content, /Test window/);
  await projects.memory.restoreTidy(id);
  assert.match((await folder.read(id, 'TEAM.md')).content, /Build cache/);
});

test('a prepared candidate is adopted on reload only when the binding committed', async (t) => {
  const { h, projects, summary, id } = await startLead(t);
  const time = Date.now();
  await projects.leadSessions.editLeadSegment(id, summary, () => true, (segment) => ({
    ...segment,
    attempts: 1,
    emergencyTried: true,
    completions: ['old-completion'],
    candidate: { providerSessionId: 'prepared-lead', startedAt: time },
  }));
  const [saved] = await new ProjectStore(join(h.home, 'projects', 'records.json')).load();
  const retry = currentLeadSegment(saved.leadSegment, summary, time + 1);
  assert.equal(retry.attempts, 1);
  assert.deepEqual(retry.completions, ['old-completion']);
  const committed = currentLeadSegment(
    saved.leadSegment, { ...summary, providerSessionId: 'prepared-lead' }, time + 2,
  );
  assert.equal(committed.attempts, 0);
  assert.deepEqual(committed.completions, []);
  assert.equal(committed.startedAt, time);
  assert.equal(committed.needsContinuity, true);
  assert.equal(committed.emergencyTried, true);
});
