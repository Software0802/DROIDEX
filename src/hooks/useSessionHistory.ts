import { useLayoutEffect } from 'react';
import { isRemoteSessionId } from '../../packages/remote/src/computer';
import { shallowEqual, useStoreApi, useStoreDispatch, useStoreSelector } from './useStore';
import { loadSessionHistory } from '../lib/commands';
import { transcriptRehydrationLimit } from '../lib/transcriptStoreMemory';

// Initial history responses have no request id, so the in-flight send is the
// only safe dedupe boundary. This set bridges one commit's layout effects; the
// microtask then yields dedupe to the store's loading status.
const pendingInitialHistory = new Set<string>();

// Loads a shown session's stored transcript once, and again after memory
// pressure released it. Null shows nothing and loads nothing. A layout effect
// starts the fetch before paint instead of giving a cold session one skeleton
// frame first.
export function useSessionHistory(appSessionId: string | null): void {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const { loaded, restore } = useStoreSelector(
    (state) => ({
      loaded: appSessionId ? state.historyLoaded[appSessionId] : false,
      restore: appSessionId ? state.sessionRestore[appSessionId] : undefined,
    }),
    shallowEqual,
  );

  useLayoutEffect(() => {
    if (!appSessionId || loaded || restore?.status === 'failed' || restore?.status === 'loading') {
      return;
    }
    if (pendingInitialHistory.has(appSessionId)) return;
    pendingInitialHistory.add(appSessionId);
    queueMicrotask(() => pendingInitialHistory.delete(appSessionId));
    dispatch({ type: 'SESSION_RESTORE_START', appSessionId });
    const limit = transcriptRehydrationLimit(restore);
    if (isRemoteSessionId(appSessionId)) {
      void import('../features/remote/remoteHistory').then(({ loadRemoteSessionHistoryPage }) =>
        loadRemoteSessionHistoryPage(dispatch, appSessionId, {
          ...(limit !== undefined ? { limit } : {}),
          mode: 'replace',
          isCurrent: () => Object.hasOwn(store.getState().remoteSessions, appSessionId),
        }),
      );
      return;
    }
    loadSessionHistory(appSessionId, undefined, limit);
  }, [appSessionId, loaded, restore, dispatch, store]);
}
