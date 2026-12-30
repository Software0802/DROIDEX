import { useEffect } from 'react';
import type { ProjectView } from '@droidex/protocol';
import { useProjects } from '../../features/projects/client';
import { sameEntries } from '../../features/tabs/tabStrip';
import { useSessionWorkingDirectory } from '../../hooks/useSessionWorkingDirectory';
import { useStoreDispatch, useStoreSelector, type AppState } from '../../hooks/useStore';
import { useAppUpdateInstalling } from '../../lib/appUpdate';
import { sessionIsLive } from '../../lib/sessions';
import { useActiveUsageLimit } from './useActiveUsageLimit';
import { useQueuedPromptDelivery } from './useQueuedPromptDelivery';

/** Sends each chat's queued prompts as its turns end, whether or not that chat is on screen. */
export default function QueuedPromptDeliveries() {
  const chats = useStoreSelector(
    (state) => Object.keys(state.promptQueue).filter((id) => state.promptQueue[id].length > 0),
    sameEntries,
  );
  const { projects } = useProjects();
  return chats.map((appSessionId) => {
    const nextLead = leadAfter(projects, appSessionId);
    return nextLead ? (
      <QueueMove key={appSessionId} from={appSessionId} to={nextLead} />
    ) : (
      <QueuedPromptDelivery key={appSessionId} appSessionId={appSessionId} />
    );
  });
}

function QueuedPromptDelivery({ appSessionId }: { appSessionId: string }) {
  const session = useStoreSelector((state) => {
    const sessions: Partial<AppState['sessions']> = state.sessions;
    return sessions[appSessionId] ?? null;
  });
  const isLive = session !== null && sessionIsLive(session);
  useQueuedPromptDelivery({
    appSessionId,
    cwd: useSessionWorkingDirectory(session),
    isLive,
    held: useStoreSelector((state) => state.heldQueues[appSessionId] !== undefined),
    usageLimited: useActiveUsageLimit(session?.usageLimit, isLive) !== undefined,
    appUpdateInstalling: useAppUpdateInstalling(),
  });
  return null;
}

// What was queued for a lead that has been replaced goes to the lead after it,
// ahead of what waits there, once that one's chat is open.
function QueueMove({ from, to }: { from: string; to: string }) {
  const dispatch = useStoreDispatch();
  const isOpen = useStoreSelector((state) => to in state.sessions);
  useEffect(() => {
    if (isOpen) dispatch({ type: 'MOVE_QUEUE', fromAppSessionId: from, toAppSessionId: to });
  }, [dispatch, from, isOpen, to]);
  return null;
}

/** The chat of the lead that took over from this one, if a Project has replaced it. */
function leadAfter(projects: readonly ProjectView[], appSessionId: string): string | undefined {
  for (const { earlierLeads = [], lead } of projects) {
    const leads = [...earlierLeads, lead];
    const at = leads.findIndex((entry) => entry.appSessionId === appSessionId);
    if (at >= 0) return leads.slice(at + 1).find((entry) => entry.appSessionId)?.appSessionId;
  }
  return undefined;
}
