import { useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Clock, Spinner } from '@droidex/icons';
import { hashComputerMessageContent, type ComputerRemoteHostLinkView } from '../../packages/remote/src/computer';
import { checkRemoteDelivery, composeRemoteText } from '../features/remote/submitRemotePrompt';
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

export default function RemoteApprovalNotice({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  const remote = useStoreSelector((current) => current.remoteSessions[appSessionId]);
  const hostLink = useStoreSelector((current) =>
    remote ? current.remoteHosts[remote.hostPin] : undefined,
  );
  const unconfirmed = useStoreSelector((current) => current.remoteUnconfirmed[appSessionId]);
  const draft = useStoreSelector((current) => current.composerDrafts[`chat:${appSessionId}`]);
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

  useEffect(() => {
    if (!remote || !draft?.remoteSend || unconfirmed?.length) return;
    const receipt = draft.remoteSend;
    const text = composeRemoteText(draft.text, draft.pastedTexts);
    let active = true;
    void hashComputerMessageContent(text).then((hash) => {
      if (!active || hash !== receipt.contentHash) return;
      const item = {
        ...receipt,
        text,
        sentAt: Date.now(),
        state: 'unconfirmed' as const,
        reason: 'disconnected' as const,
      };
      dispatch({ type: 'REMOTE_UNCONFIRMED_ADD', scopedId: appSessionId, item });
      if (connected) void checkRemoteDelivery(dispatch, appSessionId, remote, item);
    });
    return () => { active = false; };
  }, [appSessionId, connected, dispatch, draft, remote, unconfirmed]);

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

      {unconfirmedItems.map((item) => {
        const pending = item.state === 'checking' || item.reason === 'queued' ||
          item.reason === 'disconnected' || item.reason === 'timeout';
        const Icon = pending ? Spinner : Clock;
        return (
          <DockedCard key={item.clientMessageId}>
            <div
              role="status"
              data-testid="remote-unconfirmed-notice"
              className="flex flex-col items-end gap-2"
            >
              <p className="max-w-full whitespace-pre-wrap break-words rounded-xl bg-active px-4 py-3 text-prose">
                {item.text}
              </p>
              <StatusText tone={pending ? 'neutral' : 'warning'}>
                <Icon aria-hidden="true" className={pending ? 'size-icon-sm animate-spin' : 'size-icon-sm'} />
                {pending ? 'Waiting for confirmation' : 'Delivery unconfirmed'}
              </StatusText>
              <p className="max-w-full text-right text-caption text-muted">
                {pending
                  ? item.reason === 'queued'
                    ? `Waiting for ${hostName} to confirm receipt.`
                    : `The connection dropped before ${hostName} confirmed receipt.`
                  : `${hostName} couldn’t confirm receipt. Check the chat there before sending again.`}
              </p>
              {remote && pending && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!connected || item.state === 'checking'}
                  onClick={() => void checkRemoteDelivery(dispatch, appSessionId, remote, item)}
                >
                  Check status
                </Button>
              )}
            </div>
          </DockedCard>
        );
      })}
    </AnimatePresence>
  );
}
