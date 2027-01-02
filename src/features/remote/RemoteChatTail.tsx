import { useEffect, useRef, useState } from 'react';
import { Clock, ShieldAlert, X } from '@droidex/icons';
import type { TranscriptEvent } from '@droidex/protocol';
import { CopyButton } from '../../components/transcript/ResponseActions';
import { UserBubble } from '../../components/transcript/UserBubble';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { StatusText } from '../../components/ui/StatusText';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import type { RemoteSend } from '../composer-drafts/composerDrafts';
import type { RemoteSessionMeta } from './remoteSessions';
import { checkRemoteDelivery, dismissRemoteSend } from './submitRemotePrompt';

function lastUserText(transcript: readonly TranscriptEvent[] | undefined): string | undefined {
  return transcript?.findLast((event) => event.kind === 'text' && event.author === 'user')?.text;
}

/** What a chat on another computer is waiting for, after its last message. */
export default function RemoteChatTail({ appSessionId }: { appSessionId: string }) {
  const remote = useStoreSelector((current) => current.remoteSessions[appSessionId]);
  const sends = useStoreSelector(
    (current) => current.composerDrafts[`chat:${appSessionId}`]?.remoteSends,
  );
  if (!remote) return null;
  return (
    <>
      {remote.awaitingHostApproval && (
        <div
          role="status"
          data-testid="remote-host-approval-notice"
          className="mx-auto my-2 flex min-w-0 max-w-transcript gap-3 rounded-lg bg-surface p-3"
        >
          <ShieldAlert className="mt-0.5 size-icon-md shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-body-strong text-warning">Waiting for approval on Windows</p>
            <p className="mt-1 text-body text-secondary">
              Open this chat in DROIDEX on {remote.hostName} to continue.
            </p>
          </div>
        </div>
      )}
      {sends?.map((send) => (
        <Delivery
          key={send.clientMessageId}
          appSessionId={appSessionId}
          remote={remote}
          send={send}
        />
      ))}
    </>
  );
}

function Delivery({
  appSessionId,
  remote,
  send,
}: {
  appSessionId: string;
  remote: RemoteSessionMeta;
  send: RemoteSend;
}) {
  const dispatch = useStoreDispatch();
  const { clientMessageId, state } = send;
  const { hostPin, hostName, remoteAppSessionId } = remote;
  const connected = useStoreSelector(
    (current) => current.remoteHosts[hostPin]?.status === 'connected',
  );
  // The chat moves when the other computer takes a message, so each move asks again.
  const updatedAt = useStoreSelector((current) => current.sessions[appSessionId]?.updatedAt);
  const inTranscript = useStoreSelector(
    (current) => lastUserText(current.transcripts[appSessionId]) === send.text,
  );
  const [checking, setChecking] = useState(false);
  const waiting = state === 'queued' || state === 'dropped';
  const unconfirmed = state === 'unconfirmed';

  const askedLast = useRef(false);

  useEffect(() => {
    // An older DROIDEX drops the link at this question, so an unconfirmed message
    // asks once each time the chat opens, not on every reconnect.
    if (!connected || !(waiting || (unconfirmed && !askedLast.current))) return;
    askedLast.current = unconfirmed;
    void checkRemoteDelivery(dispatch, appSessionId, {
      hostPin,
      hostName,
      remoteAppSessionId,
      clientMessageId,
    });
  }, [
    appSessionId,
    clientMessageId,
    connected,
    dispatch,
    hostName,
    hostPin,
    remoteAppSessionId,
    unconfirmed,
    updatedAt,
    waiting,
  ]);

  // The chat already shows the message while its receipt is on the way.
  if (inTranscript && (state === 'sending' || state === 'queued')) return null;

  const check = async () => {
    setChecking(true);
    await checkRemoteDelivery(dispatch, appSessionId, {
      hostPin,
      hostName,
      remoteAppSessionId,
      clientMessageId,
    });
    setChecking(false);
  };
  return (
    <div
      data-testid="remote-delivery"
      data-delivery-state={state}
      className="prompt-enter mx-auto flex min-w-0 max-w-transcript flex-col gap-2 py-2"
    >
      <UserBubble event={{ text: send.text }} />
      {unconfirmed ? (
        <div role="status" className="max-w-sm self-end text-right">
          <StatusText tone="warning" icon={Clock}>
            Delivery unconfirmed
          </StatusText>
          <p className="mt-1 text-caption text-muted">
            {hostName} couldn’t confirm receipt. Check the chat there before sending again.
          </p>
          <div className="mt-1 flex justify-end">
            <CopyButton text={send.text} label="Copy message" />
            <Tooltip label="Dismiss">
              <Button
                variant="ghost"
                size="sm"
                icon={X}
                aria-label="Dismiss unconfirmed message"
                className="touch-target"
                onClick={() => {
                  dismissRemoteSend(dispatch, appSessionId, clientMessageId);
                }}
              />
            </Tooltip>
          </div>
        </div>
      ) : (
        <div
          role="status"
          className={`flex max-w-sm flex-col items-end self-end text-right${
            state === 'sending' ? ' skeleton-delayed' : ''
          }`}
        >
          <p className="flex items-center gap-2 text-caption text-muted">
            <Spinner className="size-icon-sm motion-safe:animate-spin-slow" /> Waiting for
            confirmation
          </p>
          <p className="mt-1 text-caption text-muted">
            {state === 'dropped'
              ? `The connection dropped before ${hostName} confirmed receipt.`
              : `Waiting for ${hostName} to confirm receipt.`}
          </p>
          {state !== 'sending' && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-1"
              disabled={!connected}
              busy={checking}
              onClick={() => void check()}
            >
              Check status
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
