import { useCallback, useEffect, useRef } from 'react';
import {
  isRemoteSessionId,
  makeRemoteSessionId,
  parseRemoteSessionId,
  type ComputerRemoteSessionEventEnvelope,
  type ComputerRemoteSessionResyncEvent,
  type ComputerSessionEvent,
  type SharedSessionSummary,
} from '../../../packages/remote/src/computer';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import type { DroidexApi } from '../../lib/desktopContract';
import { chatsOnScreen, sameEntries } from '../tabs/tabStrip';
import { loadRemoteSessionHistoryPage, rewriteRemoteTranscriptEvent } from './remoteHistory';
import type { RemoteUnconfirmedMessage } from './remoteSessions';

const SNAPSHOT_HISTORY_LIMIT = 1_600;

interface SessionCursor {
  generation: string;
  seq: number;
  subscribing: boolean;
  resyncing: boolean;
  buffered: ComputerSessionEvent[];
}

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
 * Syncs shared remote sessions, host connection status, replay cursors,
 * snapshot resyncs, and unconfirmed message status checks into the renderer
 * store. Loaded lazily so the initial shell bundle stays lean.
 */
export default function ComputerRemoteSessionsBridge() {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const subscribedRef = useRef<Set<string>>(new Set());
  const cursorsRef = useRef<Map<string, SessionCursor>>(new Map());
  const resyncTokensRef = useRef<Map<string, number>>(new Map());
  const hostStatusRef = useRef<Map<string, string>>(new Map());

  const getHostName = useCallback(
    (scopedId: string) => store.getState().remoteSessions[scopedId]?.hostName ?? 'Remote computer',
    [store],
  );

  const performSnapshotResync = useCallback(
    (scopedId: string, generation: string, seq: number) => {
      const parsed = parseRemoteSessionId(scopedId);
      if (!parsed) return;
      const nextToken = (resyncTokensRef.current.get(scopedId) ?? 0) + 1;
      resyncTokensRef.current.set(scopedId, nextToken);
      const existing = cursorsRef.current.get(scopedId);
      const carried = existing
        ? existing.buffered.filter((entry) => entry.generation === generation && entry.seq > seq)
        : [];
      const cursor: SessionCursor = {
        generation,
        seq,
        subscribing: false,
        resyncing: true,
        buffered: carried,
      };
      cursorsRef.current.set(scopedId, cursor);

      void loadRemoteSessionHistoryPage(dispatch, scopedId, {
        mode: 'replace',
        limit: SNAPSHOT_HISTORY_LIMIT,
        isCurrent: () =>
          resyncTokensRef.current.get(scopedId) === nextToken &&
          Object.hasOwn(store.getState().remoteSessions, scopedId),
      }).then(() => {
        if (resyncTokensRef.current.get(scopedId) !== nextToken) return;
        const currentCursor = cursorsRef.current.get(scopedId);
        if (!currentCursor || currentCursor !== cursor) return;
        const buffered = [...currentCursor.buffered].sort((a, b) => a.seq - b.seq);
        currentCursor.buffered = [];
        currentCursor.resyncing = false;
        for (const entry of buffered) {
          if (entry.generation !== currentCursor.generation) continue;
          if (entry.seq <= currentCursor.seq) continue;
          currentCursor.seq = entry.seq;
          applyRemoteEventPayload(
            dispatch,
            getHostName,
            parsed.hostPin,
            parsed.appSessionId,
            entry.event,
          );
        }
        const api = window.droidex;
        if (hasRemoteSessionApi(api)) {
          void api
            .listComputerRemoteSessions()
            .then((hostSessions) => {
              dispatch({ type: 'REMOTE_HOSTS_SESSIONS_SYNC', hostSessions });
            })
            .catch(() => undefined);
        }
      });
    },
    [dispatch, getHostName, store],
  );

  const subscribeAndCatchUp = useCallback(
    (scopedId: string) => {
      const api = window.droidex;
      if (!hasRemoteSessionApi(api)) return;
      const parsed = parseRemoteSessionId(scopedId);
      if (!parsed) return;
      const previous = cursorsRef.current.get(scopedId);
      if (previous?.subscribing) return;
      const cursorArg = previous
        ? { afterSeq: previous.seq, generation: previous.generation }
        : undefined;
      if (previous) {
        previous.subscribing = true;
      } else {
        cursorsRef.current.set(scopedId, {
          generation: '',
          seq: 0,
          subscribing: true,
          resyncing: false,
          buffered: [],
        });
      }

      void api
        .subscribeComputerRemoteSession(parsed.hostPin, parsed.appSessionId, cursorArg)
        .then((subscribed) => {
          if (!subscribedRef.current.has(scopedId)) return;
          if (subscribed.awaitingHostApproval !== undefined) {
            dispatch({
              type: 'REMOTE_SESSION_APPROVAL',
              scopedId,
              awaitingHostApproval: subscribed.awaitingHostApproval,
            });
          }
          const restoreStatus = store.getState().sessionRestore[scopedId]?.status;
          if (subscribed.needsSnapshot || restoreStatus === 'failed') {
            performSnapshotResync(scopedId, subscribed.generation, subscribed.seq);
            return;
          }
          const appliedFloor =
            previous && previous.generation === subscribed.generation ? previous.seq : 0;
          const ordered = [...subscribed.replayed].sort((a, b) => a.seq - b.seq);
          let highestSeq = Math.max(appliedFloor, subscribed.seq);
          for (const entry of ordered) {
            if (entry.generation !== subscribed.generation) continue;
            if (entry.seq <= appliedFloor) continue;
            if (entry.seq > highestSeq) highestSeq = entry.seq;
            applyRemoteEventPayload(
              dispatch,
              getHostName,
              parsed.hostPin,
              parsed.appSessionId,
              entry.event,
            );
          }
          const pendingLive = (cursorsRef.current.get(scopedId)?.buffered ?? [])
            .filter((entry) => entry.generation === subscribed.generation && entry.seq > highestSeq)
            .sort((a, b) => a.seq - b.seq);
          for (const entry of pendingLive) {
            if (entry.seq <= highestSeq) continue;
            highestSeq = entry.seq;
            applyRemoteEventPayload(
              dispatch,
              getHostName,
              parsed.hostPin,
              parsed.appSessionId,
              entry.event,
            );
          }
          cursorsRef.current.set(scopedId, {
            generation: subscribed.generation,
            seq: highestSeq,
            subscribing: false,
            resyncing: false,
            buffered: [],
          });
        })
        .catch(() => {
          const activeCursor = cursorsRef.current.get(scopedId);
          if (activeCursor) {
            activeCursor.subscribing = false;
            if (activeCursor.generation === '') {
              cursorsRef.current.delete(scopedId);
            }
          }
        });
    },
    [dispatch, getHostName, performSnapshotResync, store],
  );

  const reconcileUnconfirmedForHost = useCallback(
    (hostPin: string) => {
      const api = window.droidex;
      if (typeof api?.queryComputerRemoteMessageStatus !== 'function') return;
      const unconfirmedBySession = store.getState().remoteUnconfirmed;
      for (const [scopedId, items] of Object.entries(unconfirmedBySession)) {
        if (!items?.length) continue;
        const parsed = parseRemoteSessionId(scopedId);
        if (!parsed || parsed.hostPin !== hostPin) continue;
        for (const item of items) {
          if (item.reason === 'conflict') continue;
          void reconcileSingleUnconfirmed(
            api,
            dispatch,
            scopedId,
            parsed.hostPin,
            parsed.appSessionId,
            item,
          );
        }
      }
    },
    [dispatch, store],
  );

  useEffect(() => {
    const api = window.droidex;
    if (!hasRemoteSessionApi(api)) return;
    let active = true;

    const handleHostStateList = (hosts: { hostPin: string; status: string }[]) => {
      const reconnectedPins: string[] = [];
      const seenPins = new Set<string>();
      for (const host of hosts) {
        seenPins.add(host.hostPin);
        const previous = hostStatusRef.current.get(host.hostPin);
        hostStatusRef.current.set(host.hostPin, host.status);
        if (previous !== undefined && previous !== 'connected' && host.status === 'connected') {
          reconnectedPins.push(host.hostPin);
        }
      }
      for (const pin of [...hostStatusRef.current.keys()]) {
        if (!seenPins.has(pin)) hostStatusRef.current.delete(pin);
      }
      for (const hostPin of reconnectedPins) {
        for (const scopedId of subscribedRef.current) {
          if (parseRemoteSessionId(scopedId)?.hostPin === hostPin) {
            subscribeAndCatchUp(scopedId);
          }
        }
        reconcileUnconfirmedForHost(hostPin);
      }
    };

    const unsubSessions = api.onComputerRemoteSessions((hostSessions) => {
      if (!active) return;
      dispatch({ type: 'REMOTE_HOSTS_SESSIONS_SYNC', hostSessions });
    });

    const unsubEvents = api.onComputerRemoteSessionEvent(
      (envelope: ComputerRemoteSessionEventEnvelope) => {
        if (!active) return;
        let scopedId: string;
        try {
          scopedId = makeRemoteSessionId(envelope.hostPin, envelope.appSessionId);
        } catch {
          return;
        }
        const cursor = cursorsRef.current.get(scopedId);
        if (cursor) {
          if (cursor.subscribing || cursor.resyncing) {
            if (cursor.subscribing || envelope.generation === cursor.generation) {
              cursor.buffered.push({
                seq: envelope.seq,
                generation: envelope.generation,
                event: envelope.event,
              });
            } else {
              performSnapshotResync(scopedId, envelope.generation, envelope.seq);
            }
            return;
          }
          if (envelope.generation !== cursor.generation) {
            performSnapshotResync(scopedId, envelope.generation, envelope.seq);
            return;
          }
          if (envelope.seq <= cursor.seq) {
            return;
          }
          if (envelope.seq > cursor.seq + 1) {
            subscribeAndCatchUp(scopedId);
            return;
          }
          cursor.seq = envelope.seq;
        } else {
          cursorsRef.current.set(scopedId, {
            generation: envelope.generation,
            seq: envelope.seq,
            subscribing: false,
            resyncing: false,
            buffered: [],
          });
        }
        applyRemoteEventPayload(
          dispatch,
          getHostName,
          envelope.hostPin,
          envelope.appSessionId,
          envelope.event,
        );
      },
    );

    const unsubResync =
      typeof api.onComputerRemoteSessionResync === 'function'
        ? api.onComputerRemoteSessionResync((resync: ComputerRemoteSessionResyncEvent) => {
            if (!active) return;
            let scopedId: string;
            try {
              scopedId = makeRemoteSessionId(resync.hostPin, resync.appSessionId);
            } catch {
              return;
            }
            if (!Object.hasOwn(store.getState().remoteSessions, scopedId)) return;
            performSnapshotResync(scopedId, resync.generation, resync.seq);
          })
        : () => undefined;

    const unsubRevoked = api.onComputerRemoteSessionRevoked((revoked) => {
      if (!active) return;
      if (revoked.reason === 'remote_disabled') {
        for (const scopedId of [...cursorsRef.current.keys()]) {
          if (parseRemoteSessionId(scopedId)?.hostPin === revoked.hostPin) {
            cursorsRef.current.delete(scopedId);
            subscribedRef.current.delete(scopedId);
          }
        }
      } else {
        try {
          const scopedId = makeRemoteSessionId(revoked.hostPin, revoked.appSessionId);
          cursorsRef.current.delete(scopedId);
          subscribedRef.current.delete(scopedId);
        } catch {
          // Ignore invalid revoked ids.
        }
      }
      dispatch({
        type: 'REMOTE_SESSION_REVOKED',
        hostPin: revoked.hostPin,
        appSessionId: revoked.appSessionId,
        reason: revoked.reason,
      });
    });

    const unsubState =
      typeof api.onComputerRemoteState === 'function'
        ? api.onComputerRemoteState((nextState) => {
            if (!active) return;
            dispatch({ type: 'REMOTE_HOSTS_STATE_SYNC', hosts: nextState.pairedHosts });
            handleHostStateList(nextState.pairedHosts);
          })
        : () => undefined;

    const unsubPolicy =
      typeof api.onRemoteSessionPolicy === 'function'
        ? api.onRemoteSessionPolicy((policy) => {
            if (!active) return;
            dispatch({ type: 'REMOTE_POLICY_SYNC', policy });
          })
        : () => undefined;

    void api
      .listComputerRemoteSessions()
      .then((hostSessions) => {
        if (!active) return;
        dispatch({ type: 'REMOTE_HOSTS_SESSIONS_SYNC', hostSessions });
      })
      .catch(() => undefined);

    if (typeof api.getComputerRemoteState === 'function') {
      void api
        .getComputerRemoteState()
        .then((nextState) => {
          if (!active) return;
          dispatch({ type: 'REMOTE_HOSTS_STATE_SYNC', hosts: nextState.pairedHosts });
          handleHostStateList(nextState.pairedHosts);
        })
        .catch(() => undefined);
    }

    if (typeof api.getRemoteSessionPolicy === 'function') {
      void api
        .getRemoteSessionPolicy()
        .then((policy) => {
          if (!active) return;
          dispatch({ type: 'REMOTE_POLICY_SYNC', policy });
        })
        .catch(() => undefined);
    }

    return () => {
      active = false;
      unsubSessions();
      unsubEvents();
      unsubResync();
      unsubRevoked();
      unsubState();
      unsubPolicy();
    };
  }, [
    dispatch,
    getHostName,
    performSnapshotResync,
    reconcileUnconfirmedForHost,
    store,
    subscribeAndCatchUp,
  ]);

  const visibleRemoteIds = useStoreSelector(
    (state) =>
      chatsOnScreen(state)
        .filter((id) => isRemoteSessionId(id) && Object.hasOwn(state.remoteSessions, id))
        .sort(),
    sameEntries,
  );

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
      current.add(scopedId);
      subscribeAndCatchUp(scopedId);
    }
  }, [subscribeAndCatchUp, visibleRemoteIds]);

  useEffect(() => {
    const api = window.droidex;
    const subscribed = subscribedRef.current;
    return () => {
      if (!hasRemoteSessionApi(api)) return;
      for (const scopedId of [...subscribed]) {
        const parsed = parseRemoteSessionId(scopedId);
        if (parsed) {
          void api
            .unsubscribeComputerRemoteSession(parsed.hostPin, parsed.appSessionId)
            .catch(() => undefined);
        }
      }
      subscribed.clear();
    };
  }, []);

  return null;
}

async function reconcileSingleUnconfirmed(
  api: DroidexApi,
  dispatch: ReturnType<typeof useStoreDispatch>,
  scopedId: string,
  hostPin: string,
  appSessionId: string,
  item: RemoteUnconfirmedMessage,
): Promise<void> {
  dispatch({
    type: 'REMOTE_UNCONFIRMED_UPDATE',
    scopedId,
    clientMessageId: item.clientMessageId,
    patch: { state: 'checking' },
  });
  try {
    const receipt = await api.queryComputerRemoteMessageStatus(
      hostPin,
      appSessionId,
      item.clientMessageId,
      item.contentHash,
    );
    if (receipt.conflict) {
      dispatch({
        type: 'REMOTE_UNCONFIRMED_UPDATE',
        scopedId,
        clientMessageId: item.clientMessageId,
        patch: {
          state: 'unconfirmed',
          reason: 'conflict',
          message: receipt.error ?? 'Message ID was already registered with different content.',
        },
      });
      return;
    }
    if (
      receipt.status === 'queued' ||
      receipt.status === 'running' ||
      receipt.status === 'completed'
    ) {
      // Host durably recorded/executed this exact message: claim receipt and never resend.
      dispatch({
        type: 'REMOTE_UNCONFIRMED_REMOVE',
        scopedId,
        clientMessageId: item.clientMessageId,
      });
      return;
    }
    if (receipt.status === 'unknown') {
      dispatch({
        type: 'REMOTE_UNCONFIRMED_UPDATE',
        scopedId,
        clientMessageId: item.clientMessageId,
        patch: {
          state: 'unconfirmed',
          reason: 'unknown',
          message: 'Host has no record of this message.',
        },
      });
      return;
    }
    if (receipt.status === 'unconfirmed') {
      dispatch({
        type: 'REMOTE_UNCONFIRMED_UPDATE',
        scopedId,
        clientMessageId: item.clientMessageId,
        patch: {
          state: 'unconfirmed',
          reason: 'host_unconfirmed',
          message: receipt.error ?? 'Host restarted before confirming execution.',
        },
      });
      return;
    }
    dispatch({
      type: 'REMOTE_UNCONFIRMED_UPDATE',
      scopedId,
      clientMessageId: item.clientMessageId,
      patch: {
        state: 'unconfirmed',
        reason: 'check_failed',
        message: receipt.error ?? 'Host could not execute this message.',
      },
    });
  } catch {
    dispatch({
      type: 'REMOTE_UNCONFIRMED_UPDATE',
      scopedId,
      clientMessageId: item.clientMessageId,
      patch: {
        state: 'unconfirmed',
        reason: 'check_failed',
      },
    });
  }
}
