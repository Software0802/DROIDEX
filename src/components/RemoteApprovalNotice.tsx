import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { ComputerRemoteHostLinkView } from '../../packages/remote/src/computer';
import type { RemoteUnconfirmedMessage } from '../features/remote/remoteSessions';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { desktopApi } from '../lib/desktop';
import { DockedCard } from './DockedCard';
import { Button } from './ui/Button';
import { StatusText } from './ui/StatusText';

function offlineTitle(hostName: string, link: ComputerRemoteHostLinkView): string {
  if (link.offlineReason === 'sleeping') return `${hostName} is sleeping`;
  if (link.offlineReason === 'signed_out') return `${hostName} is signed out`;
  if (link.offlineReason === 'app_exited') return `${hostName} closed DROIDEX`;
  if (link.status === 'connecting' || link.reconnecting) return `Reconnecting to ${hostName}`;
  return `${hostName} is offline`;
}

function offlineBody(hostName: string, link: ComputerRemoteHostLinkView): string {
  if (link.offlineReason === 'sleeping') {
    return 'Sending is disabled while the host computer is asleep. Your draft is preserved.';
  }
  if (link.offlineReason === 'signed_out') {
    return 'Sending is disabled while the host account is signed out. Your draft is preserved.';
  }
  if (link.offlineReason === 'app_exited') {
    return `Sending is disabled until DROIDEX opens on ${hostName}. Your draft is preserved.`;
  }
  return 'Sending is disabled while disconnected. Your draft is preserved and will not send automatically.';
}

function unconfirmedDetail(item: RemoteUnconfirmedMessage): string {
  if (item.state === 'checking') return 'Checking status on host…';
  if (item.reason === 'unknown') return 'Host has no record of this message';
  if (item.reason === 'host_unconfirmed') return 'Host restarted before confirming execution';
  if (item.reason === 'conflict') return 'Rejected by host: message ID conflict';
  if (item.reason === 'check_failed') return item.message ?? 'Could not verify status with host';
  return 'Waiting to verify with host';
}

/**
 * Shown above the composer for a remote session: host-side approval notice,
 * offline/reconnecting status (with preserved draft notice), and unconfirmed
 * message reconciliation cards. Lazy-loaded so the initial shell stays lean.
 */
export default function RemoteApprovalNotice({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  const remote = useStoreSelector((current) => current.remoteSessions[appSessionId]);
  const hostLink = useStoreSelector((current) =>
    remote ? current.remoteHosts[remote.hostPin] : undefined,
  );
  const unconfirmed = useStoreSelector((current) => current.remoteUnconfirmed[appSessionId]);
  const [reconnectingManual, setReconnectingManual] = useState(false);

  const waiting = remote?.awaitingHostApproval === true;
  const hostName = remote?.hostName ?? 'Windows';
  const offline = Boolean(hostLink && hostLink.status !== 'connected');
  const connected = !offline;
  const unconfirmedItems = unconfirmed ?? [];

  const handleManualReconnect = () => {
    const api = desktopApi();
    if (!api || !remote || reconnectingManual) return;
    setReconnectingManual(true);
    void api
      .connectComputerRemoteHost(remote.hostPin)
      .catch(() => undefined)
      .finally(() => {
        setReconnectingManual(false);
      });
  };

  const handleCheckStatus = (item: RemoteUnconfirmedMessage) => {
    const api = desktopApi();
    if (!api || !remote) return;
    dispatch({
      type: 'REMOTE_UNCONFIRMED_UPDATE',
      scopedId: appSessionId,
      clientMessageId: item.clientMessageId,
      patch: { state: 'checking' },
    });
    void api
      .queryComputerRemoteMessageStatus(
        remote.hostPin,
        remote.remoteAppSessionId,
        item.clientMessageId,
        item.contentHash,
      )
      .then((receipt) => {
        if (receipt.conflict) {
          dispatch({
            type: 'REMOTE_UNCONFIRMED_UPDATE',
            scopedId: appSessionId,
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
          dispatch({
            type: 'REMOTE_UNCONFIRMED_REMOVE',
            scopedId: appSessionId,
            clientMessageId: item.clientMessageId,
          });
          return;
        }
        dispatch({
          type: 'REMOTE_UNCONFIRMED_UPDATE',
          scopedId: appSessionId,
          clientMessageId: item.clientMessageId,
          patch: {
            state: 'unconfirmed',
            reason:
              receipt.status === 'unknown'
                ? 'unknown'
                : receipt.status === 'unconfirmed'
                  ? 'host_unconfirmed'
                  : 'check_failed',
            ...(receipt.error ? { message: receipt.error } : {}),
          },
        });
      })
      .catch(() => {
        dispatch({
          type: 'REMOTE_UNCONFIRMED_UPDATE',
          scopedId: appSessionId,
          clientMessageId: item.clientMessageId,
          patch: { state: 'unconfirmed', reason: 'check_failed' },
        });
      });
  };

  const handleCopyToDraft = (item: RemoteUnconfirmedMessage) => {
    dispatch({
      type: 'SEED_COMPOSER',
      appSessionId,
      text: item.text,
      focus: true,
    });
  };

  const handleDismiss = (item: RemoteUnconfirmedMessage) => {
    dispatch({
      type: 'REMOTE_UNCONFIRMED_REMOVE',
      scopedId: appSessionId,
      clientMessageId: item.clientMessageId,
    });
  };

  return (
    <AnimatePresence mode="sync">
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

      {offline && hostLink && (
        <DockedCard key={`remote-offline:${appSessionId}`}>
          <div
            role="status"
            data-testid="remote-host-offline-notice"
            data-offline-reason={hostLink.offlineReason ?? 'disconnected'}
            className="flex flex-col gap-2 rounded-lg bg-surface p-4 shadow-sm"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-body-strong text-primary">
                {offlineTitle(hostName, hostLink)}
              </span>
              <StatusText tone="warning">
                {hostLink.status === 'connecting' || hostLink.reconnecting
                  ? 'Reconnecting'
                  : 'Offline'}
              </StatusText>
            </div>
            <p className="text-body text-muted">{offlineBody(hostName, hostLink)}</p>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                loading={reconnectingManual || hostLink.status === 'connecting'}
                disabled={reconnectingManual || hostLink.status === 'connecting'}
                onClick={handleManualReconnect}
              >
                Reconnect now
              </Button>
            </div>
          </div>
        </DockedCard>
      )}

      {unconfirmedItems.length > 0 && (
        <DockedCard key={`remote-unconfirmed:${appSessionId}`}>
          <div
            role="status"
            data-testid="remote-unconfirmed-notice"
            className="flex flex-col gap-3 rounded-lg bg-surface p-4 shadow-sm"
          >
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-3">
                <span className="text-body-strong text-primary">
                  {unconfirmedItems.length === 1
                    ? 'Message delivery unconfirmed'
                    : `${String(unconfirmedItems.length)} messages unconfirmed`}
                </span>
                <StatusText tone="warning">Unconfirmed</StatusText>
              </div>
              <p className="text-body text-muted">
                Connection was interrupted before {hostName} confirmed delivery. Not resent
                automatically.
              </p>
            </div>
            <div className="flex flex-col gap-2">
              {unconfirmedItems.map((item) => (
                <div
                  key={item.clientMessageId}
                  data-testid="remote-unconfirmed-row"
                  data-client-message-id={item.clientMessageId}
                  data-unconfirmed-reason={item.reason}
                  className="flex items-center justify-between gap-3 rounded-md bg-elevated px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body text-primary">{item.text}</div>
                    <div className="truncate text-caption text-muted">
                      {unconfirmedDetail(item)}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {connected && item.reason !== 'conflict' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={item.state === 'checking'}
                        onClick={() => {
                          handleCheckStatus(item);
                        }}
                      >
                        Check status
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        handleCopyToDraft(item);
                      }}
                    >
                      Copy to draft
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        handleDismiss(item);
                      }}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </DockedCard>
      )}
    </AnimatePresence>
  );
}
