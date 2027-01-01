import assert from 'node:assert/strict';
import test from 'node:test';
import { PROJECT_PROTOCOL_VERSION, type ServerEvent } from '@droidex/protocol';
import { isServerEvent } from '@droidex/protocol/wire';

import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { plan, start, toolCaller } from '../testing/leadToolFixture.js';
import { initWorktreeRepo, projectRuntime } from '../testing/projectRuntimeFixture.js';
import { createProjectCommandHandler } from './bridge.js';
import { createTeller, type TellRuntime } from './tellWorkers.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectRecord, ProjectWorker } from './types.js';

function worker(id: string, state: ProjectWorker['state']): ProjectWorker {
  return {
    id,
    title: id,
    harness: 'claude',
    state,
    appSessionId: `session-${id}`,
    assignmentId: `assignment-${id}`,
  } as ProjectWorker;
}

function record(...workers: ProjectWorker[]): ProjectRecord {
  return { tasks: [{ id: 'T1', title: 'Task', workers }] } as ProjectRecord;
}

test('words for every worker reach only their Project, unconfirmed lead or not', async (t) => {
  const { h, runtime, projects, id, historyLoaded, served } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  await initWorktreeRepo(h.home);
  historyLoaded.resolve();
  await runtime.start();
  async function startWorker(projectId: string, name: string) {
    const session = new FakeFactorySession(`${name}-worker`, {}, h.calls);
    h.runtime.createQueue.push(new FakeFactorySession(`${name}-lead`, {}, h.calls), session);
    await runtime.deliver(projectId, 'Start work', () => true);
    const lead = served.get('lead')?.server;
    assert.ok(lead);
    const call = toolCaller(lead);
    await call('update_plan', { ...plan, tasks: [{ ...plan.tasks[0], depends_on: [] }] });
    await call('start_agent', start);
    await session.waitForPrompts(1);
    await h.waitForIdle();
    return session;
  }
  const mine = await startWorker(id, 'mine');
  const other = await projects.create({
    name: 'Other',
    goal: 'Something else',
    cwd: h.home,
    lead: { provider: 'droid' },
  });
  const theirs = await startWorker(other.id, 'theirs');
  await h.manager.lifecycle.settleAfterCompaction('mine-lead');
  assert.equal(projects.isLeadStateConfirmed(id).confirmed, false);

  const events: ServerEvent[] = [];
  const handle = createProjectCommandHandler(
    () => Promise.resolve({ projects, runtime }),
    (event) => events.push(event),
  );
  await handle({
    type: 'project.tell',
    requestId: 'tell-1',
    projectId: id,
    messageId: 'message-1',
    text: 'Main is frozen.',
    clientProtocolVersion: PROJECT_PROTOCOL_VERSION,
  });
  const reply = events.at(-1);
  assert.ok(reply && isServerEvent(reply));
  assert.ok(reply.type === 'project.result' && reply.ok);
  assert.deepEqual(
    reply.told?.map(({ outcome }) => outcome),
    ['sent'],
  );
  const forwarded = /user message message-1\):\n\nMain is frozen\./;
  await t.waitFor(() => assert.ok(mine.prompts.some((prompt) => forwarded.test(prompt))));
  await h.waitForIdle();
  assert.ok(theirs.prompts.every((prompt) => !prompt.includes('Main is frozen.')));
  assert.ok(
    h.events.some(
      (event) =>
        event.type === 'event.appended' &&
        event.event.appSessionId === 'mine-lead' &&
        event.event.text === 'Told every worker: Sent to 1 worker\nMain is frozen.',
    ),
  );
});

test('a worker that could not be reached is retried, and no other is told twice', async () => {
  const records: Record<string, ProjectRecord> = {
    one: record(
      worker('busy', 'working'),
      worker('flaky', 'working'),
      worker('queued', 'queued'),
      worker('paused', 'paused'),
      worker('done', 'done'),
    ),
  };
  const projects = { find: (id: string) => records[id] } as unknown as ProjectService;
  const reached: string[] = [];
  let flakyFails = true;
  const runtime: TellRuntime = {
    currentAssignment: () => true,
    keepInLeadChat: () => undefined,
    messageWorker: async (appSessionId) => {
      if (appSessionId === 'session-flaky' && flakyFails) throw new Error('offline');
      reached.push(appSessionId);
      return 'now';
    },
  };
  const tell = createTeller();
  const message = { projectId: 'one', messageId: 'message-1', text: 'Main is frozen.' };
  const send = (retry = false) => tell(projects, runtime, { ...message, retry });

  const [first, repeated] = await Promise.all([send(), send()]);
  assert.deepEqual(
    first.map(({ workerId, outcome }) => [workerId, outcome]),
    [
      ['busy', 'sent'],
      ['flaky', 'failed'],
    ],
  );
  assert.deepEqual(repeated, first);
  assert.deepEqual(reached, ['session-busy']);

  flakyFails = false;
  const retried = await send(true);
  assert.deepEqual(
    retried.map(({ outcome }) => outcome),
    ['sent', 'sent'],
  );
  assert.deepEqual(reached, ['session-busy', 'session-flaky']);

  // After a restart nothing says who has it, so a retry sends nothing.
  await assert.rejects(createTeller()(projects, runtime, { ...message, retry: true }), /restarted/);
  assert.equal(reached.length, 2);
});
