import { useEffect, useRef } from 'react';
import type { SessionSummary } from '@droidex/protocol';
import {
  ackNotificationActivate,
  isDesktop,
  isRemoteClient,
  notify,
  onNotificationActivate,
  readPendingNotificationSession,
} from '../lib/desktop';
import { isDocumentVisible, subscribeVisibilityChange } from './useDocumentVisible';
import {
  collectFinishedSessions,
  decideFinishNotification,
  latestAssistantSnippet,
  loadFinishNotificationSettings,
  noticePlace,
  type FinishNotifyDecision,
  type WorkingTurn,
} from '../lib/finishNotifications';
import { isAppInForeground } from '../lib/appFocus';
import { dismissChatCards, pushChatCard } from '../lib/toast';
import { useStoreApi, useStoreDispatch, type Action, type AppState } from './useStore';
import { isChatInView } from '../features/tabs/tabStrip';
import { isListedChat, isProjectLead, isProjectWorker } from '../lib/listedChats';
import { waitingRequests, type WaitingRequest } from '../lib/waitingRequests';
import { OUTSIDE_SECRETS_NOTIFICATION } from '../lib/secrets';
import { knownProjects, readProjects, subscribeProjects } from '../features/projects/client';
import { projectChatIds } from '../features/projects/projectActivity';
import { projectNewsReader, projectNotifyOf } from '../features/projects/projectNotify';
import {
  closeBotChat,
  isBotChat,
  isBotChatOpen,
  onBotChatOpen,
  openBotChat,
  shownBotChat,
} from '../components/bots/botChatOpen';

// A chat that finishes, fails or starts to wait on the user raises a card in the
// window, or an OS banner while the window is in the background. A banner's click
// opens that chat via a main-process pending queue (push + focus pull); a click
// for a chat the store has not loaded yet waits for that chat. A click on a banner
// from an agent outside DROIDEX opens the oldest card waiting outside DROIDEX.

function isProjectChat(session: SessionSummary): boolean {
  return isProjectLead(session) || isProjectWorker(session);
}

// A Project chat's banner opens its Project, which needs the Projects list.
function canOpen(state: AppState, appSessionId: string): boolean {
  if (isBotChat(appSessionId)) return true;
  if (!Object.hasOwn(state.sessions, appSessionId)) return false;
  return !isProjectChat(state.sessions[appSessionId]) || readProjects().loaded;
}

// Settings and the Bot's chat cover the chat without changing which one is open.
export function isChatSeen(state: AppState, appSessionId: string): boolean {
  if (state.settingsOpen) return false;
  if (isBotChat(appSessionId)) return isBotChatOpen() && appSessionId === shownBotChat();
  return !isBotChatOpen() && isChatInView(state, appSessionId);
}

export function openChat(
  state: AppState,
  dispatch: (action: Action) => void,
  appSessionId: string,
): void {
  // It covers whatever is open behind it, even the very chat this opens.
  const isBot = isBotChat(appSessionId);
  if (!isBot) closeBotChat();
  if (isBot) {
    openBotChat(appSessionId);
  } else if (isProjectChat(state.sessions[appSessionId])) {
    // A chat replaced or deleted since has no Project to open.
    const project = readProjects().projects.find((entry) =>
      projectChatIds(entry).includes(appSessionId),
    );
    if (project) dispatch({ type: 'OPEN_PROJECT', projectId: project.id });
  } else {
    dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
  }
  if (state.settingsOpen) dispatch({ type: 'TOGGLE_SETTINGS' });
}

export function useFinishNotifications(enabled: boolean): void {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const previouslyWorking = useRef(new Map<string, WorkingTurn>());
  const lastOpenedRef = useRef<{ id: string; at: number } | null>(null);

  useEffect(() => {
    if (!enabled || !isDesktop()) return;
    // Main owns the pending click, so a push only prompts a read; push and
    // read replies travel separately, and only the latest read may act.
    let generation = 0;
    let readInFlight = false;
    let heldAppSessionId: string | null = null;

    const openSession = (appSessionId: string) => {
      if (appSessionId === OUTSIDE_SECRETS_NOTIFICATION) {
        dispatch({ type: 'SHOW_OUTSIDE_SECRETS', shown: true });
        void ackNotificationActivate(appSessionId);
        return;
      }
      const state = store.getState();
      if (!canOpen(state, appSessionId)) {
        // A reloaded renderer starts from a partial snapshot. Leave the click
        // unacked so main keeps it until the chat loads or the click expires.
        heldAppSessionId = appSessionId;
        return;
      }
      heldAppSessionId = null;
      const now = Date.now();
      if (lastOpenedRef.current?.id === appSessionId && now - lastOpenedRef.current.at < 1500) {
        void ackNotificationActivate(appSessionId);
        return;
      }
      lastOpenedRef.current = { id: appSessionId, at: now };
      openChat(state, dispatch, appSessionId);
      void ackNotificationActivate(appSessionId);
    };

    const readPending = () => {
      const readGeneration = ++generation;
      readInFlight = true;
      void readPendingNotificationSession().then(
        (pending) => {
          if (readGeneration !== generation) return;
          readInFlight = false;
          if (pending) openSession(pending.appSessionId);
          else heldAppSessionId = null;
        },
        () => {
          // Keep any held click; the next push, focus or loaded chat asks again.
          if (readGeneration === generation) readInFlight = false;
        },
      );
    };

    const onVisibility = () => {
      if (isDocumentVisible()) readPending();
    };

    const retryHeld = () => {
      if (readInFlight || heldAppSessionId === null) return;
      if (canOpen(store.getState(), heldAppSessionId)) readPending();
    };
    const unsubActivate = onNotificationActivate(readPending);
    const unsubStore = store.subscribe(retryHeld);
    const unsubProjects = subscribeProjects(retryHeld);
    // The laptop owns one pending click per window, so its renderer may ask
    // again on focus and mount. A remote browser shares the laptop's target
    // with every other paired browser, so it may only read on an explicit
    // notification click (remoteDesktopApi's activation marker); anything
    // passive would consume a click meant for another device.
    const passive = !isRemoteClient();
    let unsubVisibility: (() => void) | undefined;
    if (passive) {
      window.addEventListener('focus', readPending);
      unsubVisibility = subscribeVisibilityChange(onVisibility);
      readPending();
    }

    return () => {
      generation += 1;
      unsubActivate();
      unsubStore();
      unsubProjects();
      window.removeEventListener('focus', readPending);
      unsubVisibility?.();
    };
  }, [enabled, dispatch, store]);

  useEffect(() => {
    if (!enabled || !isDesktop()) return;

    function announce(
      session: SessionSummary,
      { kind, title, body, silent }: Exclude<FinishNotifyDecision, { kind: 'skip' }>,
      status?: WaitingRequest['status'] | 'failed',
    ) {
      const { appSessionId, provider } = session;
      if (kind === 'card') {
        pushChatCard(title, {
          appSessionId,
          from: { provider },
          body,
          ...(status && { status }),
          open: () => {
            openChat(store.getState(), dispatch, appSessionId);
          },
        });
      } else {
        void notify(title, body, { silent, appSessionId }).catch(() => {
          /* permission denied or non-desktop — stay quiet */
        });
      }
    }

    const review = (state: AppState) => {
      const { finished, stillWorking } = collectFinishedSessions({
        sessions: state.sessions,
        previouslyWorking: previouslyWorking.current,
      });

      previouslyWorking.current = stillWorking;
      if (finished.length === 0) return;

      const settings = loadFinishNotificationSettings();
      const appInForeground = isAppInForeground();

      for (const session of finished) {
        const { appSessionId } = session;
        // A Project can keep quiet about replies; a failed turn still needs the user.
        const only = projectNotifyOf(appSessionId);
        if (only === 'off' || (only && session.phase !== 'failed')) continue;
        const decision = decideFinishNotification({
          settings,
          session,
          isActiveSession: isChatSeen(state, appSessionId),
          assistantSnippet: latestAssistantSnippet(
            state.transcripts[appSessionId],
            undefined,
            session.permissionReview,
          ),
          appInForeground,
        });
        if (decision.kind === 'skip') continue;
        // A usage limit is a wait for its reset, not something that broke.
        const failed = session.phase === 'failed' && !session.usageLimit;
        announce(session, decision, failed ? 'failed' : undefined);
      }
    };

    // The ones already waiting when the window opens show in the sidebar.
    let seen = store.getState();
    review(seen);
    let waiting = waitingRequests(seen);

    const readNews = projectNewsReader();
    readNews(knownProjects());
    const stopNews = subscribeProjects(() => {
      for (const { leadId, title, body } of readNews(knownProjects())) {
        const state = store.getState();
        if (!Object.hasOwn(state.sessions, leadId)) continue;
        const settings = loadFinishNotificationSettings();
        const place = noticePlace(settings, isChatSeen(state, leadId), isAppInForeground());
        if (place) {
          const silent = !settings.playSound;
          announce(state.sessions[leadId], { kind: place, title, body, silent });
        }
      }
    });

    const stopBot = onBotChatOpen(() => {
      dismissChatCards(({ appSessionId }) => isChatSeen(store.getState(), appSessionId));
    });
    const stopStore = store.subscribe(() => {
      const state = store.getState();
      if (state.sessions !== seen.sessions) review(state);
      let arrived: WaitingRequest[] = [];
      if (
        state.pendingPermissions !== seen.pendingPermissions ||
        state.pendingQuestions !== seen.pendingQuestions ||
        state.pendingSecrets !== seen.pendingSecrets
      ) {
        const known = new Set(waiting.map((request) => request.requestId));
        waiting = waitingRequests(state);
        // Until the page has connected, they are ones a reload brought back.
        if (seen.connection !== 'idle')
          arrived = waiting.filter((request) => !known.has(request.requestId));
      }
      seen = state;
      dismissChatCards(
        ({ appSessionId, status }) =>
          isChatSeen(state, appSessionId) ||
          (!isBotChat(appSessionId) &&
            (!Object.hasOwn(state.sessions, appSessionId) ||
              (status === 'failed'
                ? state.sessions[appSessionId].phase !== 'failed'
                : status !== undefined &&
                  !waiting.some((request) => request.appSessionId === appSessionId)))),
      );

      for (const { appSessionId, requestId, status, body } of arrived) {
        if (!Object.hasOwn(state.sessions, appSessionId)) continue;
        const session = state.sessions[appSessionId];
        if (!isListedChat(session) && !isProjectChat(session)) continue;
        if (projectNotifyOf(appSessionId) === 'off') continue;
        // A worker's question goes to its lead, who answers it.
        const asked = state.pendingQuestions[appSessionId]?.some((q) => q.requestId === requestId);
        if (asked && isProjectWorker(session)) continue;
        const settings = loadFinishNotificationSettings();
        const place = noticePlace(settings, isChatSeen(state, appSessionId), isAppInForeground());
        if (!place) continue;
        const title = session.title.trim() || 'Chat';
        announce(session, { kind: place, title, body, silent: !settings.playSound }, status);
      }
    });
    return () => {
      stopNews();
      stopBot();
      stopStore();
    };
  }, [enabled, dispatch, store]);
}
