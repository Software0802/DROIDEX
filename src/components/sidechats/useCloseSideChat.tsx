import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { bridge } from '../../lib/bridge';
import { closeSession, organizeChat } from '../../lib/commands';
import { shownSideChat, sideChatPanel } from '../../lib/sideChats';
import { toast } from '../../lib/toast';
import { utilityPanelForSession } from '../../lib/utilityPanel';
import { isBotChatOpen } from '../bots/botChatOpen';
import type { SideChatCloseDialog } from './SideChatCloseDialog';

/* Closing a side chat, from its own header or from its utility tab. A side
   chat on screen asks first and is hidden once its runtime closes, so a failed
   close stays available to retry. A chat still starting arrives after
   a close anyway, so its tab's Close only minimizes it to the composer pill;
   with nothing to lose, Close only takes the pane off screen. `onClosed` runs
   whenever the side chat leaves the pane. Render `dialog` anywhere: it portals
   to the body. */

interface ClosingSideChat {
  sourceAppSessionId: string;
  appSessionId: string;
  Dialog: typeof SideChatCloseDialog;
}

export function useCloseSideChat(onClosed?: () => void): {
  requestClose: (sourceAppSessionId: string) => void;
  dialog: ReactNode;
} {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const [confirming, setConfirming] = useState<ClosingSideChat | null>(null);
  const pendingClose = useRef<(() => void) | null>(null);
  useEffect(() => () => pendingClose.current?.(), []);

  const requestClose = (sourceAppSessionId: string) => {
    const state = store.getState();
    const { view } = sideChatPanel(state.sideChats, sourceAppSessionId);
    if (view.kind === 'starting') {
      const pane = utilityPanelForSession(state.utilityPanels, sourceAppSessionId);
      const sideTab = pane.tabs.find((tab) => tab.tool === 'side');
      if (sideTab) {
        dispatch({
          type: 'CLOSE_UTILITY_TAB',
          tabId: sideTab.id,
          appSessionId: sourceAppSessionId,
        });
        onClosed?.();
      }
      return;
    }
    const shown = shownSideChat(state.sessions, state.chatMetadata, sourceAppSessionId, view);
    if (!shown) {
      dispatch({ type: 'CLOSE_SIDE_CHAT', sourceAppSessionId });
      onClosed?.();
      return;
    }
    const { appSessionId } = shown;
    // The dialog is off the first paint, so the first close loads it. Only ask if
    // the same side chat is still on screen by then.
    import('./SideChatCloseDialog').then(
      (module) => {
        const now = store.getState();
        const { placement, view } = sideChatPanel(now.sideChats, sourceAppSessionId);
        const pane = utilityPanelForSession(now.utilityPanels, sourceAppSessionId);
        const onScreen =
          placement === 'floating' || (pane.open && pane.tabs.some((tab) => tab.tool === 'side'));
        const current = shownSideChat(now.sessions, now.chatMetadata, sourceAppSessionId, view);
        if (
          onScreen &&
          now.mainView === 'session' &&
          !now.settingsOpen &&
          !isBotChatOpen() &&
          now.activeAppSessionId === sourceAppSessionId &&
          current?.appSessionId === appSessionId
        ) {
          setConfirming({ sourceAppSessionId, appSessionId, Dialog: module.SideChatCloseDialog });
        }
      },
      () => {
        toast.error('The side chat could not be closed. Reload the window to retry.');
      },
    );
  };

  const dialog = confirming && (
    <confirming.Dialog
      onCancel={() => {
        setConfirming(null);
      }}
      onConfirm={() => {
        setConfirming(null);
        pendingClose.current?.();
        pendingClose.current = bridge.subscribe((event) => {
          if (
            event.type === 'error' &&
            event.code === 'session.close_failed' &&
            event.appSessionId === confirming.appSessionId
          ) {
            pendingClose.current?.();
            pendingClose.current = null;
          } else if (
            event.type === 'session.closed' &&
            event.appSessionId === confirming.appSessionId
          ) {
            pendingClose.current?.();
            pendingClose.current = null;
            dispatch({
              type: 'CLOSE_SIDE_CHAT',
              sourceAppSessionId: confirming.sourceAppSessionId,
            });
            organizeChat(confirming.appSessionId, { kind: 'delete' });
            onClosed?.();
          }
        });
        closeSession(confirming.appSessionId);
      }}
    />
  );

  return { requestClose, dialog };
}
