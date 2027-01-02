import { Monitor } from '@droidex/icons';
import { useStoreSelector } from '../../hooks/useStore';
import { remoteLinkState } from './remoteSessions';

/** Names the other computer a chat runs on, in the chat's header. */
export default function RemoteHostLabel({ appSessionId }: { appSessionId: string }) {
  const remote = useStoreSelector((current) => current.remoteSessions[appSessionId]);
  const online = useStoreSelector(
    (current) =>
      remote !== undefined && remoteLinkState(current.remoteHosts[remote.hostPin]) === 'online',
  );
  if (!remote) return null;
  return (
    <span
      data-testid="remote-session-host"
      title="Agent, files and history are on that computer"
      className="ml-auto flex min-w-0 items-center gap-2 text-label text-secondary"
    >
      <Monitor className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
      <span className="truncate">
        {online ? 'Running on' : 'Runs on'} {remote.hostName}
      </span>
    </span>
  );
}
