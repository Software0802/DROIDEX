import { useEffect } from 'react';
import { useProjects } from '../../features/projects/client';
import { sameEntries } from '../../features/tabs/tabStrip';
import { useRuntimeHealth } from '../../hooks/useRuntimeHealth';
import { useStoreDispatch, useStoreSelector } from '../../hooks/storeContext';
import { useSessionWorkingDirectory } from '../../hooks/useSessionWorkingDirectory';
import type { AppState } from '../../hooks/useStore';
import { useAppUpdateInstalling } from '../../lib/appUpdate';
import { isChatHidden } from '../../lib/chatMetadata';
import { sessionIsLive } from '../../lib/sessions';
import { useActiveUsageLimit } from './useActiveUsageLimit';
import { useQueuedPromptDelivery } from './useQueuedPromptDelivery';

// One owner for each queue, even when its composer is hidden or open twice.
export default function QueuedPromptDeliveries() {
  const chats = useStoreSelector(
    (state) =>
      Object.keys(state.promptQueue).filter(
        (id) => state.promptQueue[id].length > 0 && !isChatHidden(state.chatMetadata[id]),
      ),
    sameEntries,
  );
  const { projects, loaded } = useProjects();
  const moving = new Set<string>();
  const moves = [];
  for (const { earlierLeads, lead } of projects) {
    // Each move prepends. Move the newest first so the oldest ends up in front.
    for (const { appSessionId } of earlierLeads?.toReversed() ?? []) {
      if (!chats.includes(appSessionId)) continue;
      moving.add(appSessionId);
      if (!lead.appSessionId) continue;
      moving.add(lead.appSessionId);
      moves.push(<QueueMove key={appSessionId} from={appSessionId} to={lead.appSessionId} />);
    }
  }
  return [
    ...moves,
    ...chats
      .filter((id) => !moving.has(id))
      .map((id) => <QueuedPromptDelivery key={id} appSessionId={id} projectsLoaded={loaded} />),
  ];
}

function QueueMove({ from, to }: { from: string; to: string }) {
  const dispatch = useStoreDispatch();
  const isOpen = useStoreSelector(
    (state) => to in state.sessions && !isChatHidden(state.chatMetadata[to]),
  );
  useEffect(() => {
    if (isOpen) dispatch({ type: 'MOVE_QUEUE', fromAppSessionId: from, toAppSessionId: to });
  }, [dispatch, from, isOpen, to]);
  return null;
}

function QueuedPromptDelivery({
  appSessionId,
  projectsLoaded,
}: {
  appSessionId: string;
  projectsLoaded: boolean;
}) {
  const session = useStoreSelector((state) => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return sessions[appSessionId] ?? null;
  });
  const held = useStoreSelector((state) => Boolean(state.heldQueues[appSessionId]));
  const isLive = session !== null && sessionIsLive(session);
  const usageLimit = useActiveUsageLimit(session?.usageLimit, isLive);
  const installing = useAppUpdateInstalling();
  const dispatch = useStoreDispatch();
  const disconnected = useRuntimeHealth().transport === 'disconnected';
  // A reconnect opens the socket before it tells us which sessions survived.
  useEffect(() => {
    if (disconnected && !isLive && !held) dispatch({ type: 'HOLD_QUEUE', appSessionId });
  }, [appSessionId, disconnected, dispatch, held, isLive]);
  useQueuedPromptDelivery({
    appSessionId,
    cwd: useSessionWorkingDirectory(session),
    ready: Boolean(
      session &&
      (!session.projectTools || projectsLoaded) &&
      !disconnected &&
      !held &&
      !isLive &&
      !usageLimit &&
      !installing,
    ),
  });
  return null;
}
