import { useCallback } from 'react';
import { useStoreApi, useStoreDispatch, useStoreSelector } from './useStore';
import { forkSession, newClientRef } from '../lib/commands';
import { toast } from '../lib/toast';
import type { SideChatHarness } from '../lib/sideChats';

type ForkTarget = string | (SideChatHarness & { prompt: string });

// Copies a settled chat through a fork point, in full, or with a first
// message on another harness. Failures come back as
// `session.create_failed` and are toasted there.
export function useForkChat() {
  const dispatch = useStoreDispatch();
  return useCallback(
    (appSessionId: string, title: string, target?: ForkTarget) => {
      const clientRef = newClientRef();
      try {
        forkSession({
          clientRef,
          appSessionId,
          lineage: 'fork',
          title,
          ...(typeof target === 'string' ? { forkPointId: target } : target),
        });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not fork this chat.');
        return false;
      }
      dispatch({
        type: 'FORK_REQUESTED',
        clientRef,
        fork: { kind: 'fork', sourceAppSessionId: appSessionId },
      });
      return true;
    },
    [dispatch],
  );
}

// Opens the chat a fork was copied from. A fork of a side chat opens that side
// chat beside its own source, since side chats never take over the chat.
export function useOpenForkSource(): (sourceAppSessionId: string) => void {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  return useCallback(
    (sourceAppSessionId: string) => {
      const { sessions } = store.getState();
      const source = Object.hasOwn(sessions, sourceAppSessionId)
        ? sessions[sourceAppSessionId]
        : undefined;
      if (!source) {
        toast.error('The chat this was forked from no longer exists.');
        return;
      }
      if (source.lineage?.kind !== 'side') {
        dispatch({ type: 'SET_ACTIVE_SESSION', id: sourceAppSessionId });
        return;
      }
      const mainAppSessionId = source.lineage.sourceAppSessionId;
      dispatch({ type: 'SET_ACTIVE_SESSION', id: mainAppSessionId });
      dispatch({
        type: 'SHOW_SIDE_CHAT',
        sourceAppSessionId: mainAppSessionId,
        view: { kind: 'chat', appSessionId: sourceAppSessionId },
      });
    },
    [dispatch, store],
  );
}

export function useForkPending(appSessionId: string | undefined): boolean {
  return useStoreSelector((state) =>
    Object.values(state.pendingForks).some(
      (fork) => fork?.kind === 'fork' && fork.sourceAppSessionId === appSessionId,
    ),
  );
}
