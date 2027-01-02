import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { RefreshCw, WifiOff } from '@droidex/icons';
import type { ComputerRemoteHostLinkView } from '../../../packages/remote/src/computer';
import { DockedCard } from '../../components/DockedCard';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { useStoreSelector } from '../../hooks/useStore';
import { desktopApi } from '../../lib/desktop';
import { remoteLinkState } from './remoteSessions';

function offlineCopy(link: ComputerRemoteHostLinkView): {
  title: string;
  detail: string;
  retry: string;
} {
  const host = link.hostName;
  switch (link.offlineReason) {
    case 'sleeping':
      return {
        title: 'Windows is asleep',
        detail: `Wake ${host} to reconnect.`,
        retry: 'Check again',
      };
    case 'signed_out':
      return {
        title: 'Windows is signed out',
        detail: `Sign in on ${host} and open DROIDEX to reconnect.`,
        retry: 'Check again',
      };
    case 'app_exited':
      return {
        title: 'DROIDEX has quit on Windows',
        detail: `Reopen DROIDEX on ${host} to reconnect.`,
        retry: 'Check again',
      };
    default:
      return {
        title: `${host} is offline`,
        detail: 'Check that Windows is awake and signed in, and that DROIDEX is open.',
        retry: 'Reconnect',
      };
  }
}

/** Says why a chat on another computer cannot be sent to, above its composer. */
export default function RemoteConnectionBand({ appSessionId }: { appSessionId: string }) {
  const link = useStoreSelector((current) => {
    const remote = current.remoteSessions[appSessionId];
    return remote ? current.remoteHosts[remote.hostPin] : undefined;
  });
  const [retrying, setRetrying] = useState(false);

  const retry = (hostPin: string) => {
    const api = desktopApi();
    if (!api || retrying) return;
    setRetrying(true);
    // The link state that follows says whether it worked.
    void api
      .connectComputerRemoteHost(hostPin)
      .catch(() => undefined)
      .finally(() => {
        setRetrying(false);
      });
  };

  const linkState = remoteLinkState(link);
  const offline = linkState === 'online' ? undefined : link;
  const reconnecting = retrying || linkState === 'reconnecting';
  const copy = offline && offlineCopy(offline);
  return (
    <AnimatePresence>
      {offline && copy && (
        <DockedCard key={appSessionId}>
          <div
            role="status"
            data-testid="remote-connection-band"
            className="flex flex-wrap items-center gap-3 px-4 py-3"
          >
            {reconnecting ? (
              <Spinner className="size-icon-md text-muted motion-safe:animate-spin-slow" />
            ) : (
              <WifiOff className="size-icon-md shrink-0 text-warning" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1 basis-48">
              <p className={`text-body-strong ${reconnecting ? 'text-primary' : 'text-warning'}`}>
                {reconnecting ? `Reconnecting to ${offline.hostName}…` : copy.title}
              </p>
              <p className="mt-0.5 text-caption text-muted">
                {reconnecting
                  ? 'Checking access and syncing chat history. You can send again when it’s ready.'
                  : copy.detail}
              </p>
            </div>
            {!reconnecting && (
              <Button
                size="sm"
                icon={RefreshCw}
                onClick={() => {
                  retry(offline.hostPin);
                }}
              >
                {copy.retry}
              </Button>
            )}
          </div>
        </DockedCard>
      )}
    </AnimatePresence>
  );
}
