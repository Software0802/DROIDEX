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

export function holdQueue(state: AppState, appSessionId: string): AppState {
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
      const { appSessionId } = action;
      if (!appSessionId) return state;
      const session = before[appSessionId];
      // A running retry can still carry the previous refusal's limit.
      return session?.phase === 'failed' && session.usageLimit
        ? state
        : holdQueue(state, appSessionId);
    }
    case 'SESSION_CLOSED': {
      const { appSessionId } = action;
      const session = before[appSessionId];
      return session && sessionIsLive(session) ? holdQueue(state, appSessionId) : state;
    }
    case 'SESSION_CREATED':
    case 'SESSION_FORKED':
    case 'SESSION_UPDATED': {
      const id = action.session.appSessionId;
      return promptInterrupted(before[id], action.session, action) ? holdQueue(state, id) : state;
    }
    case 'SESSION_LIST': {
      const sessions: Partial<AppState['sessions']> = state.sessions;
      let next = state;
      for (const id of Object.keys(state.promptQueue)) {
        const session = sessions[id];
        if (!session || promptInterrupted(before[id], session, action)) next = holdQueue(next, id);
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
  if (gone.length) {
    promptQueue = { ...promptQueue };
    heldQueues = { ...heldQueues };
    for (const id of gone) {
      Reflect.deleteProperty(promptQueue, id);
      Reflect.deleteProperty(heldQueues, id);
    }
  }
  return { promptQueue, heldQueues };
}

export function reduceQueue(state: AppState, action: Action): AppState | undefined {
  const { promptQueue, heldQueues } = state;

  function replaceQueue(id: string, queue: QueuedPrompt[]): AppState {
    return {
      ...state,
      promptQueue: { ...promptQueue, [id]: queue },
      heldQueues: queue.length ? heldQueues : withoutKey(heldQueues, id),
    };
  }

  switch (action.type) {
    case 'HOLD_QUEUE':
      return holdQueue(state, action.appSessionId);

    case 'RELEASE_QUEUE': {
      const { appSessionId } = action;
      return heldQueues[appSessionId]
        ? { ...state, heldQueues: withoutKey(heldQueues, appSessionId) }
        : state;
    }

    case 'MOVE_QUEUE': {
      const { fromAppSessionId: from, toAppSessionId: to } = action;
      const moved = promptQueue[from] ?? [];
      if (!moved.length || from === to) return state;
      const next = {
        ...state,
        promptQueue: { ...promptQueue, [from]: [], [to]: [...moved, ...(promptQueue[to] ?? [])] },
        heldQueues: withoutKey(heldQueues, from),
      };
      return heldQueues[from] ? holdQueue(next, to) : next;
    }

    case 'QUEUE_PROMPT': {
      const { appSessionId, prompt } = action;
      const sessions: Partial<AppState['sessions']> = state.sessions;
      const session = sessions[appSessionId];
      const next = replaceQueue(appSessionId, [...(promptQueue[appSessionId] ?? []), prompt]);
      return session?.phase === 'failed' && !session.usageLimit
        ? holdQueue(next, appSessionId)
        : next;
    }

    case 'REMOVE_QUEUED_PROMPT': {
      const { appSessionId, id } = action;
      return replaceQueue(
        appSessionId,
        (promptQueue[appSessionId] ?? []).filter((prompt) => prompt.id !== id),
      );
    }

    case 'REORDER_QUEUE': {
      const { appSessionId, from, to } = action;
      const queue = promptQueue[appSessionId] ?? [];
      if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length)
        return state;
      const next = [...queue];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return replaceQueue(appSessionId, next);
    }
    default:
      return undefined;
  }
}
