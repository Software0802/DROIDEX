import assert from 'node:assert/strict';
import test from 'node:test';
import type { QueuedPrompt } from '../lib/promptQueue';
import { sessionSummary } from '../test/sessionSummary';
import { withLocalStorageMap } from '../test/localStorage';
import { loadPromptQueue, savePromptQueue } from './promptQueueStorage';
import { initialState, reducer, type Action } from './useStore';

const prompt = (id: string): QueuedPrompt => ({ id, text: id, skills: [], files: [] });

test('queued prompts append, reorder, and remove only in their target chat', () => {
  const other = [prompt('other')];
  const start = { ...initialState, promptQueue: { other } };
  const first = prompt('first');
  const second = prompt('second');
  const queued = reducer(
    reducer(start, { type: 'QUEUE_PROMPT', appSessionId: 'chat', prompt: first }),
    {
      type: 'QUEUE_PROMPT',
      appSessionId: 'chat',
      prompt: second,
    },
  );
  assert.deepEqual(queued.promptQueue.chat, [first, second]);

  const reordered = reducer(queued, {
    type: 'REORDER_QUEUE',
    appSessionId: 'chat',
    from: 0,
    to: 1,
  });
  assert.deepEqual(reordered.promptQueue.chat, [second, first]);
  assert.deepEqual(queued.promptQueue.chat, [first, second]);

  const removed = reducer(reordered, {
    type: 'REMOVE_QUEUED_PROMPT',
    appSessionId: 'chat',
    id: 'second',
  });
  assert.deepEqual(removed.promptQueue.chat, [first]);
  const unchanged = reducer(removed, {
    type: 'REMOVE_QUEUED_PROMPT',
    appSessionId: 'chat',
    id: 'missing',
  });
  assert.deepEqual(unchanged.promptQueue.chat, [first]);
  assert.deepEqual(reordered.promptQueue.chat, [second, first]);
  assert.deepEqual(removed.promptQueue.other, [
    { id: 'other', text: 'other', skills: [], files: [] },
  ]);
  assert.deepEqual(start.promptQueue, {
    other: [{ id: 'other', text: 'other', skills: [], files: [] }],
  });
});

test('a moved queue goes ahead of what waits in its new chat, and only once', () => {
  const state = {
    ...initialState,
    promptQueue: { old: [prompt('first'), prompt('second')], chat: [prompt('third')] },
  };
  const move = { type: 'MOVE_QUEUE', fromAppSessionId: 'old', toAppSessionId: 'chat' } as const;
  const moved = reducer(state, move);
  assert.deepEqual(moved.promptQueue, {
    old: [],
    chat: [prompt('first'), prompt('second'), prompt('third')],
  });
  assert.equal(reducer(moved, move), moved);
});

test('a stop or failure holds the queue across lead changes until explicitly released', () => {
  const live = {
    ...initialState,
    sessions: { old: sessionSummary('old', { phase: 'running', streaming: true }) },
    promptQueue: { old: [prompt('first')], chat: [prompt('second')] },
  };
  const move = { type: 'MOVE_QUEUE', fromAppSessionId: 'old', toAppSessionId: 'chat' } as const;
  const failed = { type: 'SESSION_ERROR', appSessionId: 'old', message: 'failed' } as const;
  const stopped = reducer(live, { type: 'HOLD_QUEUE', appSessionId: 'old' });
  const moved = reducer(stopped, move);
  assert.deepEqual(moved.heldQueues, { chat: 'held' });
  assert.deepEqual(moved.promptQueue.chat, [prompt('first'), prompt('second')]);
  assert.deepEqual(reducer(reducer(live, failed), move).heldQueues, { chat: 'held' });
  assert.deepEqual(
    reducer(reducer(live, { type: 'HOLD_QUEUE', appSessionId: 'chat' }), move).heldQueues,
    { chat: 'held' },
  );
  const running = reducer(moved, {
    type: 'SESSION_UPDATED',
    session: sessionSummary('chat', { phase: 'running', streaming: true }),
  });
  const idle = reducer(running, { type: 'SESSION_UPDATED', session: sessionSummary('chat') });
  assert.deepEqual(idle.heldQueues, { chat: 'held' });
  assert.deepEqual(reducer(idle, { type: 'RELEASE_QUEUE', appSessionId: 'chat' }).heldQueues, {});
  const removed = reducer(stopped, {
    type: 'REMOVE_QUEUED_PROMPT',
    appSessionId: 'old',
    id: 'first',
  });
  assert.deepEqual(removed.heldQueues, {});
});

test('a refusal waits for reset without releasing a manual hold or excusing a later failure', () => {
  const session = sessionSummary('chat', { phase: 'running', streaming: true });
  const state = {
    ...initialState,
    sessions: { chat: session },
    promptQueue: { chat: [prompt('wait')] },
  };
  const usageLimit = { resetsAt: 100 };
  const refusal = {
    type: 'SESSION_UPDATED',
    session: { ...session, phase: 'failed', usageLimit },
  } as const;
  const error = { type: 'SESSION_ERROR', appSessionId: 'chat', message: 'error' } as const;
  const limited = reducer(reducer(state, refusal), error);
  assert.deepEqual(limited.heldQueues, {});
  const held = reducer(state, { type: 'HOLD_QUEUE', appSessionId: 'chat' });
  assert.deepEqual(reducer(reducer(held, refusal), error).heldQueues, { chat: 'held' });
  const retry = reducer(limited, { type: 'SESSION_UPDATED', session: { ...session, usageLimit } });
  assert.deepEqual(reducer(retry, error).heldQueues, { chat: 'held' });
});

test('closing an idle runtime alone does not hold the queue', () => {
  for (const session of [
    sessionSummary('chat', { phase: 'running', streaming: false }),
    sessionSummary('chat', { phase: 'failed', usageLimit: { resetsAt: 100 } }),
  ]) {
    const state = {
      ...initialState,
      sessions: { chat: session },
      promptQueue: { chat: [prompt('second')] },
    };
    const closed = reducer(state, { type: 'SESSION_CLOSED', appSessionId: 'chat' });
    assert.deepEqual(closed.heldQueues, {});
    assert.deepEqual(closed.promptQueue, state.promptQueue);
  }
});

test('a paused quota wait holds the queue with or without the original limit', () => {
  const usageLimit = { resetsAt: 100 };
  const waiting = {
    ...initialState,
    sessions: { chat: sessionSummary('chat', { phase: 'failed', usageLimit }) },
    promptQueue: { chat: [prompt('wait')] },
  };
  const closed = reducer(waiting, { type: 'SESSION_CLOSED', appSessionId: 'chat' });
  const listed = reducer(closed, { type: 'SESSION_LIST', sessions: [sessionSummary('chat')] });
  const stopped = reducer(waiting, {
    type: 'SESSION_UPDATED',
    session: sessionSummary('chat', { usageLimit }),
  });
  const resume = {
    type: 'SESSION_CREATED',
    clientRef: 'resume:chat',
    session: sessionSummary('chat'),
  } as const;
  const reopened = reducer(closed, resume);
  const warm = reducer(closed, { ...resume, session: { ...resume.session, usageLimit } });
  assert.deepEqual(warm.heldQueues, {});
  for (const paused of [listed, stopped, reopened]) {
    assert.deepEqual(paused.heldQueues, { chat: 'held' });
    assert.deepEqual(paused.promptQueue, waiting.promptQueue);
  }
});

test('restored attachments stay held through a partial list and a move to the current lead', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  withLocalStorageMap({}, () => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: globalThis.localStorage },
    });
    const queued = { ...prompt('report'), files: ['/tmp/icon @2x.png', '/tmp/file name.txt'] };
    savePromptQueue({ old: [queued] });
    const restored = { ...initialState, ...loadPromptQueue() };
    const listed = reducer(restored, { type: 'SESSION_LIST', sessions: [sessionSummary('chat')] });
    const moved = reducer(listed, {
      type: 'MOVE_QUEUE',
      fromAppSessionId: 'old',
      toAppSessionId: 'chat',
    });
    assert.deepEqual(moved.heldQueues, { chat: 'held' });
    assert.deepEqual(moved.promptQueue.chat, [queued]);
    savePromptQueue(moved.promptQueue);
    assert.deepEqual(loadPromptQueue(), {
      promptQueue: { chat: [queued] },
      heldQueues: { chat: 'held' },
    });
    const deleted = reducer(moved, { type: 'SESSION_LIST', sessions: [], catalogComplete: true });
    assert.deepEqual(deleted.heldQueues, {});
    assert.equal(deleted.promptQueue.chat, undefined);
  });
});

test('only a warm resume or an ordinary finish may keep the queue running', () => {
  const session = sessionSummary('live', { phase: 'running', streaming: true });
  const state = {
    ...initialState,
    sessions: { live: session },
    promptQueue: { live: [prompt('wait')], other: [prompt('other')] },
  };
  const resumed = { type: 'SESSION_CREATED', clientRef: 'resume:live', session } as const;
  assert.deepEqual(reducer(state, resumed).heldQueues, {});
  assert.deepEqual(
    reducer(state, { type: 'SESSION_UPDATED', session: { ...session, streaming: false } })
      .heldQueues,
    {},
  );
  const paused = sessionSummary('live');
  for (const action of [
    { ...resumed, clientRef: 'new' },
    { ...resumed, session: { ...session, createdAt: 2 } },
    { type: 'SESSION_FORKED', clientRef: 'fork', session },
    { type: 'SESSION_UPDATED', session: paused },
    { type: 'SESSION_LIST', sessions: [paused, sessionSummary('other')] },
    { type: 'SESSION_CLOSED', appSessionId: 'live' },
  ] satisfies Action[]) {
    const stopped = reducer(state, action);
    assert.deepEqual(stopped.heldQueues, { live: 'held' });
    assert.deepEqual(stopped.promptQueue.live, [prompt('wait')]);
  }
});

test('archived prompts wait through restore and deleted chats lose their queue', () => {
  const state = {
    ...initialState,
    sessions: { chat: sessionSummary('chat') },
    promptQueue: { chat: [prompt('wait')] },
  };
  const organization = { type: 'chats.organization', imported: true } as const;
  const archived = reducer(state, { ...organization, chats: { chat: { archivedAt: 2 } } });
  const restored = reducer(archived, { ...organization, chats: {} });
  assert.deepEqual(restored.heldQueues, { chat: 'held' });
  assert.deepEqual(restored.promptQueue, state.promptQueue);
  const deleted = reducer(restored, { ...organization, chats: { chat: { deletedAt: 3 } } });
  assert.deepEqual(deleted.heldQueues, {});
  assert.deepEqual(deleted.promptQueue, {});
});
