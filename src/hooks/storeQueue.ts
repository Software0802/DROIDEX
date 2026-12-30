import { promptInterrupted } from './promptPreparations';
import { withoutKey } from '../lib/records';
import { sessionIsLive } from '../lib/sessions';
import type { QueuedPrompt } from '../lib/promptQueue';
import type { Action, AppState } from './useStore';

export type QueueAction =
  | { type: 'QUEUE_PROMPT'; appSessionId: string; prompt: QueuedPrompt }
  | { type: 'REMOVE_QUEUED_PROMPT'; appSessionId: string; id: string }
  | { type: 'REORDER_QUEUE'; appSessionId: string; from: number; to: number }
  | { type: 'MOVE_QUEUE'; fromAppSessionId: string; toAppSessionId: string }
  | { type: 'HOLD_QUEUE'; appSessionId: string }
  | { type: 'RELEASE_QUEUE'; appSessionId: string };

function heldQueue(state: AppState, appSessionId: string): AppState {
  if (!state.promptQueue[appSessionId]?.length) return state;
  if (state.heldQueues[appSessionId] === 'held') return state;
  return { ...state, heldQueues: { ...state.heldQueues, [appSessionId]: 'held' } };
}

export function holdInterruptedQueues(
  state: AppState,
  previous: AppState,
  action: Action,
): AppState {
  const before: Partial<AppState['sessions']> = previous.sessions;
  switch (action.type) {
    case 'SESSION_ERROR': {
      if (!action.appSessionId) return state;
      const session = before[action.appSessionId];
      // A running retry can still carry the previous refusal's limit.
      return session?.phase === 'failed' && session.usageLimit
        ? state
        : heldQueue(state, action.appSessionId);
    }
    case 'SESSION_CLOSED': {
      const session = before[action.appSessionId];
      return session && sessionIsLive(session) ? heldQueue(state, action.appSessionId) : state;
    }
    case 'SESSION_CREATED':
    case 'SESSION_FORKED':
    case 'SESSION_UPDATED': {
      const id = action.session.appSessionId;
      return promptInterrupted(before[id], action.session, action) ? heldQueue(state, id) : state;
    }
    case 'SESSION_LIST': {
      const sessions: Partial<AppState['sessions']> = state.sessions;
      let next = state;
      for (const id of Object.keys(state.promptQueue)) {
        const session = sessions[id];
        if (!session || promptInterrupted(before[id], session, action)) next = heldQueue(next, id);
      }
      return next;
    }
    default:
      return state;
  }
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

export function reduceQueue(state: AppState, action: QueueAction): AppState {
  switch (action.type) {
    case 'QUEUE_PROMPT': {
      const prev = state.promptQueue[action.appSessionId] ?? [];
      const sessions: Partial<AppState['sessions']> = state.sessions;
      const session = sessions[action.appSessionId];
      const next = {
        ...state,
        promptQueue: { ...state.promptQueue, [action.appSessionId]: [...prev, action.prompt] },
      };
      return session?.phase === 'failed' && !session.usageLimit
        ? heldQueue(next, action.appSessionId)
        : next;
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
      if (moved.length === 0 || action.fromAppSessionId === action.toAppSessionId) return state;
      const heldQueues = withoutKey(state.heldQueues, action.fromAppSessionId);
      const waiting = state.promptQueue[action.toAppSessionId] ?? [];
      return {
        ...state,
        promptQueue: {
          ...state.promptQueue,
          [action.fromAppSessionId]: [],
          [action.toAppSessionId]: [...moved, ...waiting],
        },
        heldQueues: state.heldQueues[action.fromAppSessionId]
          ? { ...heldQueues, [action.toAppSessionId]: 'held' }
          : heldQueues,
      };
    }

    case 'HOLD_QUEUE':
      return heldQueue(state, action.appSessionId);

    case 'RELEASE_QUEUE':
      if (!state.heldQueues[action.appSessionId]) return state;
      return {
        ...state,
        heldQueues: withoutKey(state.heldQueues, action.appSessionId),
      };
  }
}
