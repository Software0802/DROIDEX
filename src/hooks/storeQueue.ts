import { withoutKey } from '../lib/records';
import { sessionIsLive } from '../lib/sessions';
import type { QueuedPrompt } from '../lib/promptQueue';
import type { AppState } from './useStore';

export type QueueAction =
  | { type: 'QUEUE_PROMPT'; appSessionId: string; prompt: QueuedPrompt }
  | { type: 'REMOVE_QUEUED_PROMPT'; appSessionId: string; id: string }
  | { type: 'REORDER_QUEUE'; appSessionId: string; from: number; to: number }
  | { type: 'MOVE_QUEUE'; fromAppSessionId: string; toAppSessionId: string }
  | { type: 'HOLD_QUEUE'; appSessionId: string }
  // Sends the held queue now, or once the turn the user is starting has run.
  | { type: 'RELEASE_QUEUE'; appSessionId: string; after?: 'next-turn' };

function heldQueue(state: AppState, appSessionId: string): AppState {
  if (!state.promptQueue[appSessionId]?.length) return state;
  if (state.heldQueues[appSessionId] === 'held') return state;
  return { ...state, heldQueues: { ...state.heldQueues, [appSessionId]: 'held' } };
}

/** The queues left once the chats `isGone` names are dropped. */
export function withoutQueues(
  { promptQueue, heldQueues }: Pick<AppState, 'promptQueue' | 'heldQueues'>,
  isGone: (appSessionId: string) => boolean,
): Pick<AppState, 'promptQueue' | 'heldQueues'> {
  const gone = Object.keys(promptQueue).filter(isGone);
  if (gone.length === 0) return { promptQueue, heldQueues };
  const left = { promptQueue: { ...promptQueue }, heldQueues: { ...heldQueues } };
  for (const appSessionId of gone) {
    Reflect.deleteProperty(left.promptQueue, appSessionId);
    Reflect.deleteProperty(left.heldQueues, appSessionId);
  }
  return left;
}

/**
 * Holds the queue of each chat whose turn just failed, and lets one go on with
 * the turn it waited for. A chat refused on a usage limit waits for that instead.
 */
export function withQueuesFollowingTurns(state: AppState, previous: AppState): AppState {
  if (state.sessions === previous.sessions) return state;
  const sessions: Partial<AppState['sessions']> = state.sessions;
  const before: Partial<AppState['sessions']> = previous.sessions;
  const heldQueues = { ...state.heldQueues };
  let changed = false;
  for (const [appSessionId, prompts] of Object.entries(state.promptQueue)) {
    const session = sessions[appSessionId];
    const was = before[appSessionId];
    if (!session) continue;
    if (sessionIsLive(session)) {
      if (heldQueues[appSessionId] !== 'next-turn') continue;
      Reflect.deleteProperty(heldQueues, appSessionId);
      changed = true;
    } else if (session.phase === 'failed' && !session.usageLimit && was && sessionIsLive(was)) {
      if (prompts.length === 0) continue;
      heldQueues[appSessionId] = 'held';
      changed = true;
    }
  }
  return changed ? { ...state, heldQueues } : state;
}

export function reduceQueue(state: AppState, action: QueueAction): AppState {
  switch (action.type) {
    case 'QUEUE_PROMPT': {
      const prev = state.promptQueue[action.appSessionId] ?? [];
      return {
        ...state,
        promptQueue: { ...state.promptQueue, [action.appSessionId]: [...prev, action.prompt] },
      };
    }

    case 'REMOVE_QUEUED_PROMPT': {
      const prev = state.promptQueue[action.appSessionId] ?? [];
      const left = prev.filter((p) => p.id !== action.id);
      return {
        ...state,
        promptQueue: { ...state.promptQueue, [action.appSessionId]: left },
        heldQueues:
          left.length > 0 ? state.heldQueues : withoutKey(state.heldQueues, action.appSessionId),
      };
    }

    case 'REORDER_QUEUE': {
      const prev = state.promptQueue[action.appSessionId] ?? [];
      if (
        action.from === action.to ||
        action.from < 0 ||
        action.to < 0 ||
        action.from >= prev.length ||
        action.to >= prev.length
      ) {
        return state;
      }
      const next = [...prev];
      const [moved] = next.splice(action.from, 1);
      next.splice(action.to, 0, moved);
      return { ...state, promptQueue: { ...state.promptQueue, [action.appSessionId]: next } };
    }

    case 'MOVE_QUEUE': {
      const moved = state.promptQueue[action.fromAppSessionId] ?? [];
      if (moved.length === 0) return state;
      const waiting = state.promptQueue[action.toAppSessionId] ?? [];
      return {
        ...state,
        promptQueue: {
          ...state.promptQueue,
          [action.fromAppSessionId]: [],
          [action.toAppSessionId]: [...moved, ...waiting],
        },
        heldQueues: withoutKey(state.heldQueues, action.fromAppSessionId),
      };
    }

    case 'HOLD_QUEUE':
      return heldQueue(state, action.appSessionId);

    case 'RELEASE_QUEUE':
      if (!state.heldQueues[action.appSessionId]) return state;
      return {
        ...state,
        heldQueues:
          action.after === 'next-turn'
            ? { ...state.heldQueues, [action.appSessionId]: 'next-turn' }
            : withoutKey(state.heldQueues, action.appSessionId),
      };
  }
}
