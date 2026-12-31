import type { SessionSummary } from '@droidex/protocol';
import { isChatHidden } from '../lib/chatMetadata';
import { localSessionsAwaitingCatalog } from '../lib/sessions';
import type { Action, AppState } from './useStore';

// Resume publishes a create for the same chat. Stop publishes a paused
// summary, whereas an ordinary turn can finish with phase still running.
export function promptInterrupted(
  previous: SessionSummary | undefined,
  next: SessionSummary,
  action: Action,
): boolean {
  if (previous && next.createdAt !== previous.createdAt) return true;
  if (action.type === 'SESSION_CREATED') {
    // A restarted runtime can reopen a refused chat before its list arrives.
    return (
      action.clientRef !== `resume:${next.appSessionId}` ||
      Boolean(previous?.usageLimit && !next.usageLimit)
    );
  }
  if (action.type === 'SESSION_FORKED') return true;
  const previousPhase = previous?.phase;
  return (
    ((previousPhase === 'running' || previousPhase === 'failed') && next.phase === 'paused') ||
    (next.phase === 'failed' && !next.usageLimit && previousPhase !== 'failed')
  );
}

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
      case 'chats.organization':
        if (action.imported) {
          for (const { session } of pending) {
            if (isChatHidden(action.chats[session.appSessionId])) cancel(session.appSessionId);
          }
        }
        break;
      case 'SESSION_CREATED':
      case 'SESSION_FORKED':
      case 'SESSION_UPDATED':
      case 'SESSION_LIST':
        for (const entry of pending) {
          const { appSessionId } = entry.session;
          const next =
            action.type === 'SESSION_LIST'
              ? action.sessions.find((s) => s.appSessionId === appSessionId)
              : action.session;
          if (next?.appSessionId === appSessionId) {
            if (promptInterrupted(entry.session, next, action)) cancel(appSessionId);
            // Several updates can arrive before React commits any of them.
            else entry.session = next;
          } else if (
            action.type === 'SESSION_LIST' &&
            (state.listConfirmedSessionIds?.includes(appSessionId) ||
              (action.catalogComplete && !localSessionsAwaitingCatalog.has(appSessionId)))
          )
            cancel(appSessionId);
        }
        break;
    }
  }

  return { start, cancel, observe };
}
