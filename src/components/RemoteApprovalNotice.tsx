import { AnimatePresence } from 'framer-motion';
import { useStoreSelector } from '../hooks/useStore';
import { DockedCard } from './DockedCard';
import { StatusText } from './ui/StatusText';

/**
 * Shown above the composer when a remote session on a paired host computer
 * needs approval. Approval happens only on the host computer; no raw command
 * arguments or approval payloads are ever transmitted or rendered here.
 */
export default function RemoteApprovalNotice({ appSessionId }: { appSessionId: string }) {
  const remote = useStoreSelector((current) => current.remoteSessions[appSessionId]);
  const waiting = remote?.awaitingHostApproval === true;
  const hostName = remote?.hostName ?? 'Windows';

  return (
    <AnimatePresence mode="wait">
      {waiting && (
        <DockedCard key={`remote-approval:${appSessionId}`}>
          <div
            role="status"
            data-testid="remote-host-approval-notice"
            className="flex flex-col gap-1 rounded-lg bg-surface p-4 shadow-sm"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-body-strong text-primary">
                Waiting for approval on {hostName}
              </span>
              <StatusText tone="warning">Pending on host</StatusText>
            </div>
            <p className="text-body text-muted">
              Approve or decline this action on {hostName}. Command details stay on the host
              computer.
            </p>
          </div>
        </DockedCard>
      )}
    </AnimatePresence>
  );
}
