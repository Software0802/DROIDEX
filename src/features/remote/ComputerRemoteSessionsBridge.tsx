import { useEffect, useRef } from 'react';
import {
  isRemoteSessionId,
  makeRemoteSessionId,
  parseRemoteSessionId,
  type ComputerRemoteSessionEventEnvelope,
  type SharedSessionSummary,
} from '../../../packages/remote/src/computer';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import type { DroidexApi } from '../../lib/desktopContract';
import { chatsOnScreen, sameEntries } from '../tabs/tabStrip';
import { rewriteRemoteTranscriptEvent } from './remoteHistory';

function hasRemoteSessionApi(api: Partial<DroidexApi> | undefined): api is DroidexApi {
  return (
    typeof api?.listComputerRemoteSessions === 'function' &&
    typeof api.onComputerRemoteSessions === 'function' &&
    typeof api.onComputerRemoteSessionEvent === 'function' &&
    typeof api.onComputerRemoteSessionRevoked === 'function' &&
    typeof api.subscribeComputerRemoteSession === 'function' &&
    typeof api.unsubscribeComputerRemoteSession === 'function'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function applyRemoteEventPayload(
  dispatch: ReturnType<typeof useStoreDispatch>,
  getHostName: (scopedId: string) => string,
  hostPin: string,
  remoteAppSessionId: string,
  payload: unknown,
): void {
  let scopedId: string;
  try {
    scopedId = makeRemoteSessionId(hostPin, remoteAppSessionId);
  } catch {
    return;
  }
  if (!isRecord(payload)) return;

  if (payload.type === 'host.approval') {
    const count = typeof payload.pendingCount === 'number' ? payload.pendingCount : 0;
    dispatch({
      type: 'REMOTE_SESSION_APPROVAL',
      scopedId,
      awaitingHostApproval: count > 0,
    });
    return;
  }

  if (payload.type === 'event.appended' && isRecord(payload.event)) {
    const event = rewriteRemoteTranscriptEvent(scopedId, remoteAppSessionId, payload.event);
    if (event) dispatch({ type: 'SESSION_TRANSCRIPT', event });
    return;
  }

  if (payload.type === 'session.updated' && isRecord(payload.session)) {
    const summary = payload.session as unknown as SharedSessionSummary;
    if (typeof summary.appSessionId === 'string' && summary.appSessionId) {
      dispatch({
        type: 'REMOTE_SESSION_UPDATED',
        hostPin,
        hostName: getHostName(scopedId),
        summary,
      });
    }
    return;
  }

  // Fallback for direct transcript events emitted without an event.appended envelope.
  if (typeof payload.kind === 'string' && typeof payload.id === 'string') {
    const event = rewriteRemoteTranscriptEvent(scopedId, remoteAppSessionId, payload);
    if (event) dispatch({ type: 'SESSION_TRANSCRIPT', event });
  }
}

/**
 * Syncs shared remote sessions from paired host computers into the renderer
 * store and manages live subscriptions for whichever remote sessions are
 * currently on screen. Loaded lazily so the initial shell bundle stays lean.
 */
export default function ComputerRemoteSessionsBridge() {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();

  useEffect(() => {
    const api = window.droidex;
    if (!hasRemoteSessionApi(api)) return;
    let active = true;
    const getHostName = (scopedId: string) =>
      store.getState().remoteSessions[scopedId]?.hostName ?? 'Remote computer';

    const unsubSessions = api.onComputerRemoteSessions((hostSessions) => {
      if (!active) return;
      dispatch({ type: 'REMOTE_HOSTS_SESSIONS_SYNC', hostSessions });
    });

    const unsubEvents = api.onComputerRemoteSessionEvent(
      (envelope: ComputerRemoteSessionEventEnvelope) => {
        if (!active) return;
        applyRemoteEventPayload(
          dispatch,
          getHostName,
          envelope.hostPin,
          envelope.appSessionId,
          envelope.event,
        );
      },
    );

    const unsubRevoked = api.onComputerRemoteSessionRevoked((revoked) => {
      if (!active) return;
      dispatch({
        type: 'REMOTE_SESSION_REVOKED',
        hostPin: revoked.hostPin,
        appSessionId: revoked.appSessionId,
        reason: revoked.reason,
      });
    });

    void api
      .listComputerRemoteSessions()
      .then((hostSessions) => {
        if (!active) return;
        dispatch({ type: 'REMOTE_HOSTS_SESSIONS_SYNC', hostSessions });
      })
      .catch(() => undefined);

    return () => {
      active = false;
      unsubSessions();
      unsubEvents();
      unsubRevoked();
    };
  }, [dispatch, store]);

  const visibleRemoteIds = useStoreSelector(
    (state) =>
      chatsOnScreen(state)
        .filter((id) => isRemoteSessionId(id) && Object.hasOwn(state.remoteSessions, id))
        .sort(),
    sameEntries,
  );

  const subscribedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const api = window.droidex;
    if (!hasRemoteSessionApi(api)) return;
    const next = new Set(visibleRemoteIds);
    const current = subscribedRef.current;

    for (const scopedId of [...current]) {
      if (next.has(scopedId)) continue;
      current.delete(scopedId);
      const parsed = parseRemoteSessionId(scopedId);
      if (parsed) {
        void api
          .unsubscribeComputerRemoteSession(parsed.hostPin, parsed.appSessionId)
          .catch(() => undefined);
      }
    }

    for (const scopedId of next) {
      if (current.has(scopedId)) continue;
      const parsed = parseRemoteSessionId(scopedId);
      if (!parsed) continue;
      current.add(scopedId);
      const getHostName = (id: string) =>
        store.getState().remoteSessions[id]?.hostName ?? 'Remote computer';
      void api
        .subscribeComputerRemoteSession(parsed.hostPin, parsed.appSessionId)
        .then((subscribed) => {
          if (!subscribedRef.current.has(scopedId)) return;
          if (subscribed.awaitingHostApproval !== undefined) {
            dispatch({
              type: 'REMOTE_SESSION_APPROVAL',
              scopedId,
              awaitingHostApproval: subscribed.awaitingHostApproval,
            });
          }
          for (const entry of subscribed.replayed) {
            applyRemoteEventPayload(
              dispatch,
              getHostName,
              parsed.hostPin,
              parsed.appSessionId,
              entry.event,
            );
          }
        })
        .catch(() => {
          // If subscription failed (e.g. host disconnected or unshared), drop tracking
          // so a later re-appearance can subscribe cleanly.
          if (subscribedRef.current.has(scopedId)) {
            subscribedRef.current.delete(scopedId);
          }
        });
    }
  }, [dispatch, store, visibleRemoteIds]);

  useEffect(() => {
    const api = window.droidex;
    return () => {
      if (!hasRemoteSessionApi(api)) return;
      for (const scopedId of [...subscribedRef.current]) {
        const parsed = parseRemoteSessionId(scopedId);
        if (parsed) {
          void api
            .unsubscribeComputerRemoteSession(parsed.hostPin, parsed.appSessionId)
            .catch(() => undefined);
        }
      }
      subscribedRef.current.clear();
    };
  }, []);

  return null;
}
