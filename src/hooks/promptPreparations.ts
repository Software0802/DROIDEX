import type { SessionSummary } from '@droidex/protocol';
import type { Action, AppState } from './useStore';

// Invalidate before React batches the action. Attachment promises can settle
// in the same tick, while getState() still shows the previous turn.
export function createPromptPreparations() {
  const pending = new Set<{ session: SessionSummary; controller: AbortController }>();

  function start(session: SessionSummary) {
    const entry = { session, controller: new AbortController() };
    pending.add(entry);
    return { signal: entry.controller.signal, finish: () => pending.delete(entry) };
  }

  function cancel(appSessionId?: string) {
    for (const entry of pending) {
      if (appSessionId !== undefined && entry.session.appSessionId !== appSessionId) continue;
      pending.delete(entry);
      entry.controller.abort();
    }
  }

  function observe(action: Action, state: Pick<AppState, 'listConfirmedSessionIds'>) {
    if (!pending.size) return;
    switch (action.type) {
      case 'BATCH':
        for (const item of action.actions) observe(item, state);
        break;
      case 'SESSION_ERROR':
      case 'SESSION_CLOSED':
        if (action.appSessionId) cancel(action.appSessionId);
        break;
      case 'MOVE_QUEUE':
        cancel(action.fromAppSessionId);
        break;
      case 'SESSION_CREATED':
      case 'SESSION_FORKED':
        cancel(action.session.appSessionId);
        break;
      case 'SESSION_UPDATED':
      case 'SESSION_LIST':
        for (const { session } of pending) {
          const { appSessionId } = session;
          const next =
            action.type === 'SESSION_UPDATED'
              ? action.session
              : action.sessions.find((s) => s.appSessionId === appSessionId);
          if (next?.appSessionId === appSessionId) {
            if (
              next.createdAt !== session.createdAt ||
              (next.phase === 'failed' && !next.usageLimit && session.phase !== 'failed')
            )
              cancel(appSessionId);
          } else if (
            action.type === 'SESSION_LIST' &&
            state.listConfirmedSessionIds?.includes(appSessionId)
          )
            cancel(appSessionId);
        }
        break;
    }
  }

  return { start, cancel, observe };
}
