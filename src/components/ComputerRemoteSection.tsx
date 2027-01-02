import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Laptop, Plus, RefreshCw } from '@droidex/icons';
import { useComputerRemote } from '../features/remote/useComputerRemote';
import type { ComputerRemoteTailscale, DesktopComputerRemoteState } from '../lib/desktopContract';
import { hostNoun, hostPlatform } from '../lib/hostComputer';
import type { ComputerRemoteDialogTarget } from './ComputerRemoteDialogs';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { PageHeader } from './ui/Page';
import { SectionHeader } from './ui/SectionHeader';
import { StatusText } from './ui/StatusText';
import { WindowsAvailabilitySection } from './WindowsAvailabilitySection';

const ComputerRemoteDialogs = lazy(() => import('./ComputerRemoteDialogs'));

const TAILSCALE_LABEL = {
  missing: 'Not installed',
  signed_out: 'Not signed in',
  unavailable: 'Disconnected',
  connected: 'Connected',
} as const;

const ROUTE_LABEL = {
  off: 'Off',
  ready: 'Ready',
  missing: 'Not configured',
  wrong_target: 'Wrong target',
  funnel: 'Funnel is on',
  ambiguous: 'Could not verify',
} as const;

const HOST_STATUS = {
  connected: 'Paired',
  connecting: 'Connecting…',
  pending_approval: 'Waiting for approval',
  disconnected: 'Disconnected',
  revoked: 'Access revoked',
  error: 'Could not connect',
} as const;

const HOST_OFFLINE_REASON = {
  sleeping: 'Host is sleeping',
  signed_out: 'Host is signed out',
  app_exited: 'Host closed DROIDEX',
} as const;

function TailnetIcon() {
  return (
    <svg className="size-icon-md shrink-0 text-muted" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M3 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4Zm9 0a2 2 0 1 0 0 4 2 2 0 1 0 0-4Zm9 0a2 2 0 1 0 0 4 2 2 0 1 0 0-4Zm-9 8a2 2 0 1 0 0 4 2 2 0 1 0 0-4Z"
      />
      <path
        fill="none"
        stroke="currentColor"
        d="M3 2a2 2 0 1 0 0 4 2 2 0 1 0 0-4Zm9 0a2 2 0 1 0 0 4 2 2 0 1 0 0-4Zm9 0a2 2 0 1 0 0 4 2 2 0 1 0 0-4ZM3 18a2 2 0 1 0 0 4 2 2 0 1 0 0-4Zm18 0a2 2 0 1 0 0 4 2 2 0 1 0 0-4Z"
      />
    </svg>
  );
}

function ServeIcon() {
  return (
    <svg
      className="size-icon-md shrink-0 text-muted"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path
        d="M5 2v3m4-3v3M4 5h6v2a3 3 0 0 1-6 0V5Zm3 5v7a4 4 0 0 0 8 0V6a4 4 0 0 1 8 0v8m-3 8v-3m4 3v-3m-5 0h6v-2a3 3 0 0 0-6 0v2Z"
        transform="translate(-2 0)"
      />
    </svg>
  );
}

function lastConnected(lastSeenAt: number, pairedAt: number) {
  const seen = new Date(lastSeenAt === 0 ? pairedAt : lastSeenAt);
  const time = seen.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day =
    seen.toDateString() === new Date().toDateString()
      ? 'today'
      : seen.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `Last connected ${day} at ${time}`;
}

function privateConnection(
  state: DesktopComputerRemoteState,
  tailscale: ComputerRemoteTailscale | null,
) {
  if (state.status === 'error') {
    return {
      label: state.portInUse ? 'Port in use' : 'Listener unavailable',
      description: state.error,
      ready: false,
    };
  }
  if (tailscale?.status !== 'connected') return null;
  const { route } = tailscale;
  return {
    label: ROUTE_LABEL[route.status],
    description:
      route.status === 'ready'
        ? `Tailscale Serve · TCP ${String(route.port)} → ${route.target}`
        : route.status === 'off'
          ? 'Turn on Remote access to see which local port to forward.'
          : route.message,
    ready: route.status === 'ready',
  };
}

export function ComputerRemoteSection({
  returnFocusTo,
  onWorkspaceAccess,
}: {
  /** The paired computer whose access page was just left. */
  returnFocusTo?: string | undefined;
  onWorkspaceAccess: (device: { id: string; name: string }) => void;
}) {
  const { state, busy, error, run, setError } = useComputerRemote();
  const [dialog, setDialog] = useState<ComputerRemoteDialogTarget | null>(null);
  const [tailscale, setTailscale] = useState<ComputerRemoteTailscale | null>(null);
  const [check, setCheck] = useState(0);
  const pairedSection = useRef<HTMLElement>(null);
  const api = window.droidex;
  const listenPort = state?.listenPort;
  const listenHost = state?.listenHost;
  const windows = hostPlatform() === 'win32';
  const sharing =
    state !== null && (state.enabled || state.pending.length > 0 || state.devices.length > 0);
  const hostView = sharing || (windows && !state?.pairedHosts.length);
  const checkAgain = useCallback(() => {
    setCheck((value) => value + 1);
  }, []);
  const closeDialog = useCallback(() => {
    setDialog(null);
    window.requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        (
          pairedSection.current?.querySelector<HTMLButtonElement>('button:enabled') ??
          pairedSection.current
        )?.focus();
      }
    });
  }, []);

  useEffect(() => {
    if (!api || !listenHost) return;
    let active = true;
    setTailscale(null);
    void api.checkComputerRemoteTailscale().then(
      (result) => {
        if (active) setTailscale(result);
      },
      () => {
        if (active)
          setTailscale({
            status: 'unavailable',
            message: 'DROIDEX could not check Tailscale. Check that it is running and try again.',
          });
      },
    );
    return () => {
      active = false;
    };
  }, [api, check, listenHost, listenPort]);

  function open(next: ComputerRemoteDialogTarget) {
    setError('');
    setDialog(next);
  }

  const header = (
    <PageHeader
      title="Remote"
      description={
        hostView
          ? `Share chats from this ${windows ? 'Windows ' : ''}computer over Tailscale.`
          : 'Connect to your Windows computer over Tailscale.'
      }
    />
  );
  if (!api || !state) {
    return (
      <>
        {header}
        <p className="text-body text-muted" role={error ? 'alert' : 'status'}>
          {error || 'Loading Computer Remote settings…'}
        </p>
      </>
    );
  }

  const connection = privateConnection(state, tailscale);
  const connected = tailscale?.status === 'connected';
  const activeBusy = busy || tailscale === null;
  const refresh = async () => {
    if (state.status === 'error' && state.enabled) {
      await run(() => api.setComputerRemoteEnabled({ enabled: true }));
    }
    checkAgain();
  };
  const action = (kind: 'invite' | 'pair', primary = true) => {
    const unavailable = kind === 'invite' && (!state.enabled || !connection?.ready);
    const disabled = busy || unavailable;
    return (
      <Button
        variant={primary ? 'primary' : 'ghost'}
        className={primary ? undefined : 'self-end'}
        icon={Plus}
        disabled={disabled}
        title={
          unavailable ? 'Turn on Remote access and verify the private connection first' : undefined
        }
        onClick={() => {
          open({ kind });
        }}
      >
        {primary ? 'Add computer' : kind === 'pair' ? 'Paste an invite' : 'Invite another computer'}
      </Button>
    );
  };

  const pendingIds = new Set(state.pending.map((request) => request.deviceId));
  const hasComputers = Boolean(
    state.pending.length || state.devices.length || state.pairedHosts.length,
  );
  const clientLinks = state.pairedHosts;
  const addKind = hostView ? 'invite' : 'pair';
  const addInHeader =
    hasComputers &&
    (hostView ||
      clientLinks.some(
        (host) =>
          host.status !== 'revoked' &&
          !(host.status === 'error' && host.errorCode === 'version_mismatch'),
      ));

  return (
    <>
      {header}
      <section className="flex flex-col" aria-label="This computer">
        <SectionHeader title="This computer" />
        <Card elevation="flat">
          <SettingRow
            switchControl
            label="Remote access"
            description={
              hostView
                ? 'Turning this off hides all chats from paired computers.'
                : 'Share eligible chats from this computer with paired computers.'
            }
          >
            <StatusText>{state.enabled ? 'On' : 'Off'}</StatusText>
            <Switch
              label="Remote access"
              description={!state.enabled && !connected ? 'Connect Tailscale first.' : undefined}
              checked={state.enabled}
              disabled={busy || (!state.enabled && !connected)}
              onChange={(enabled) => {
                void run(() => api.setComputerRemoteEnabled({ enabled }));
              }}
            />
          </SettingRow>
          <SettingRow
            label="Tailscale"
            icon={<TailnetIcon />}
            description={tailscale?.status === 'connected' ? tailscale.address : tailscale?.message}
          >
            <span role="status">
              <StatusText tone={tailscale && !connected ? 'warning' : 'neutral'}>
                {tailscale ? TAILSCALE_LABEL[tailscale.status] : 'Checking…'}
              </StatusText>
            </span>
            {!connected && tailscale && (
              <Button
                icon={RefreshCw}
                size="sm"
                disabled={activeBusy}
                onClick={() => {
                  void refresh();
                }}
              >
                Check again
              </Button>
            )}
          </SettingRow>
          {connection && (hostView || state.enabled) && (
            <SettingRow
              label="Private connection"
              icon={<ServeIcon />}
              description={connection.description}
            >
              <span role="status">
                <StatusText tone={connection.ready ? 'neutral' : 'warning'}>
                  {connection.label}
                </StatusText>
              </span>
              {!connection.ready && state.enabled && (
                <Button
                  icon={RefreshCw}
                  size="sm"
                  disabled={activeBusy}
                  onClick={() => {
                    void refresh();
                  }}
                >
                  Check again
                </Button>
              )}
            </SettingRow>
          )}
        </Card>
        {!windows && (
          <p className="mt-2 text-caption text-muted">
            Keep {state.hostName} awake, signed in, and DROIDEX open
            {hostView ? '.' : ' when sharing chats.'}
          </p>
        )}
      </section>

      <section
        ref={pairedSection}
        tabIndex={-1}
        className="flex flex-col"
        aria-label="Paired computers"
      >
        <SectionHeader
          title="Paired computers"
          action={addInHeader ? action(addKind) : undefined}
        />
        <Card elevation="flat">
          {state.pending.map((request) => (
            <SettingRow
              key={request.id}
              icon={<Laptop className="size-icon-md shrink-0 text-muted" aria-hidden="true" />}
              label={request.deviceName}
              description={<StatusText tone="warning">Waiting for approval</StatusText>}
            >
              <Button
                size="sm"
                onClick={() => {
                  open({ kind: 'approve', id: request.id });
                }}
              >
                Review
              </Button>
            </SettingRow>
          ))}
          {state.devices
            .filter((device) => !pendingIds.has(device.id))
            .map((device) => (
              <SettingRow
                key={device.id}
                icon={<Laptop className="size-icon-md shrink-0 text-muted" aria-hidden="true" />}
                label={device.name}
                description={lastConnected(device.lastSeenAt, device.pairedAt)}
              >
                {windows && (
                  <Button
                    size="sm"
                    autoFocus={returnFocusTo === device.id}
                    aria-label={`Workspace access for ${device.name}`}
                    onClick={() => {
                      onWorkspaceAccess(device);
                    }}
                  >
                    Workspace access
                  </Button>
                )}
                <Button
                  size="sm"
                  aria-label={`Revoke ${device.name}`}
                  onClick={() => {
                    open({ kind: 'revoke', device });
                  }}
                >
                  Revoke
                </Button>
              </SettingRow>
            ))}
          {clientLinks.map((host) => {
            const revoked = host.status === 'revoked';
            const incompatible = host.status === 'error' && host.errorCode === 'version_mismatch';
            const reconnecting = host.reconnecting && !incompatible;
            const canReconnect = host.status === 'disconnected' || host.status === 'error';
            const offline = host.offlineReason
              ? HOST_OFFLINE_REASON[host.offlineReason]
              : undefined;
            const status = incompatible ? 'Incompatible versions' : HOST_STATUS[host.status];
            const description = revoked
              ? `Get a new invite from ${host.hostName} to see its shared chats again.`
              : incompatible
                ? `Update DROIDEX on ${host.hostName}, then try again from this ${hostNoun()}.`
                : (offline ?? host.error ?? 'Shared chats appear under Workspaces.');
            return (
              <SettingRow
                key={host.hostPin}
                icon={<Laptop className="size-icon-md shrink-0 text-muted" aria-hidden="true" />}
                label={host.hostName}
                description={description}
              >
                <StatusText
                  tone={
                    revoked
                      ? 'danger'
                      : reconnecting || host.status === 'error'
                        ? 'warning'
                        : 'neutral'
                  }
                >
                  {reconnecting ? 'Reconnecting' : status}
                </StatusText>
                {canReconnect && (
                  <Button
                    icon={RefreshCw}
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      void run(() => api.connectComputerRemoteHost(host.hostPin));
                    }}
                  >
                    {incompatible ? 'Try again' : 'Reconnect'}
                  </Button>
                )}
                {host.status === 'connected' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    aria-label={`Disconnect ${host.hostName}`}
                    onClick={() => {
                      void run(() => api.disconnectComputerRemoteHost(host.hostPin));
                    }}
                  >
                    Disconnect
                  </Button>
                )}
                {!incompatible && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    aria-label={`Remove ${host.hostName}`}
                    onClick={() => {
                      void run(() => api.removeComputerRemoteHost(host.hostPin));
                    }}
                  >
                    Remove
                  </Button>
                )}
                {revoked && !addInHeader && action('pair')}
              </SettingRow>
            );
          })}
          {!hasComputers && (
            <SettingRow
              label="No paired computers"
              description={
                hostView
                  ? 'Create an invite to pair another computer.'
                  : 'Paste an invite from DROIDEX on your Windows computer.'
              }
            >
              {action(addKind)}
            </SettingRow>
          )}
        </Card>
        {hostView && action('pair', false)}
      </section>
      {windows && <WindowsAvailabilitySection remote={state} />}
      {error && (
        <p className="text-body text-danger" role="alert">
          {error}
        </p>
      )}
      {dialog && (
        <Suspense fallback={null}>
          <ComputerRemoteDialogs
            target={dialog}
            api={api}
            state={state}
            onClose={closeDialog}
            onInviteFailed={checkAgain}
          />
        </Suspense>
      )}
    </>
  );
}
