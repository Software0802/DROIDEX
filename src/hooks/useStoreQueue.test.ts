import assert from 'node:assert/strict';
import test from 'node:test';
import type { QueuedPrompt } from '../lib/promptQueue';
import type { SessionSummary } from '@droidex/protocol';
import { withLocalStorageMap } from '../test/localStorage';
import { loadPromptQueue, savePromptQueue } from './promptQueueStorage';
import { initialState, reducer } from './useStore';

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

test('stopping or failing a turn holds what was queued, a usage limit does not', () => {
  const session = (patch: object) =>
    ({ appSessionId: 'chat', phase: 'running', streaming: true, ...patch }) as SessionSummary;
  const live = {
    ...initialState,
    sessions: { chat: session({}) },
    promptQueue: { chat: [prompt('first')] },
  };
  const hold = { type: 'HOLD_QUEUE', appSessionId: 'chat' } as const;
  const failed = { type: 'SESSION_ERROR', appSessionId: 'chat', message: 'It broke' } as const;
  const limited = {
    ...live,
    sessions: { chat: session({ usageLimit: { message: 'Limit reached' } }) },
  };

  assert.deepEqual(reducer(live, hold).heldQueues, { chat: 'held' });
  assert.deepEqual(reducer(live, failed).heldQueues, { chat: 'held' });
  assert.deepEqual(reducer(limited, failed).heldQueues, {});
  assert.deepEqual(reducer({ ...live, promptQueue: {} }, hold).heldQueues, {});
  const removed = reducer(reducer(live, hold), {
    type: 'REMOVE_QUEUED_PROMPT',
    appSessionId: 'chat',
    id: 'first',
  });
  assert.deepEqual(removed.heldQueues, {}, 'a prompt queued later is not held by an old Stop');

  // The user's own next message lets the queue follow it, once its turn has begun.
  const idle = { ...reducer(live, hold), sessions: { chat: session({ streaming: false }) } };
  const sent = reducer(idle, { type: 'RELEASE_QUEUE', appSessionId: 'chat', after: 'next-turn' });
  assert.deepEqual(sent.heldQueues, { chat: 'next-turn' });
  const begun = reducer(sent, { type: 'SESSION_UPDATED', session: session({}) });
  assert.deepEqual(begun.heldQueues, {});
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

test('queued prompts come back held after a restart, until their chat is deleted', (t) => {
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  withLocalStorageMap(new Map(), () => {
    // A top window of its own: an embedded one neither saves nor restores a queue.
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: globalThis.localStorage },
    });
    savePromptQueue({ chat: [prompt('first')], empty: [] });
    const restored = { ...initialState, ...loadPromptQueue() };
    assert.deepEqual(restored.promptQueue, { chat: [prompt('first')] });
    assert.deepEqual(restored.heldQueues, { chat: 'held' });

    const partial = reducer(restored, { type: 'SESSION_LIST', sessions: [] });
    assert.deepEqual(partial.promptQueue, restored.promptQueue);
    const complete = reducer(restored, {
      type: 'SESSION_LIST',
      sessions: [],
      catalogComplete: true,
    });
    assert.deepEqual(complete.promptQueue, {});
    assert.deepEqual(complete.heldQueues, {});
  });
});
