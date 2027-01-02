import { useEffect, useState, type ReactNode } from 'react';
import type {
  ComputerRemoteHostLinkView,
  ComputerRemoteState,
} from '../../packages/remote/src/desktop';
import { useComputerRemote } from '../features/remote/useComputerRemote';
import { ipcErrorMessage } from '../lib/ipcError';
import { CopyButton } from './RemotePairing';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Field, Input } from './ui/Field';
import { SectionHeader } from './ui/SectionHeader';
import { StatusText } from './ui/StatusText';

const HOST_STATUS: Record<ComputerRemoteState['status'], { tone?: 'danger'; label: string }> = {
  listening: { label: 'On' },
  off: { label: 'Off' },
  error: { tone: 'danger', label: 'Error' },
};

const LINK_STATUS: Record<
  ComputerRemoteHostLinkView['status'],
  { tone?: 'danger' | 'warning'; label: string }
> = {
  connected: { label: 'Connected' },
  connecting: { label: 'Connecting' },
  pending_approval: { tone: 'warning', label: 'Waiting' },
  disconnected: { label: 'Disconnected' },
  revoked: { tone: 'danger', label: 'Revoked' },
  error: { tone: 'danger', label: 'Error' },
};

function hostLinkSubtitle(host: ComputerRemoteHostLinkView): string {
  if (host.offlineReason === 'sleeping') return `${host.endpoint} · Host is sleeping`;
  if (host.offlineReason === 'signed_out') return `${host.endpoint} · Host is signed out`;
  if (host.offlineReason === 'app_exited') return `${host.endpoint} · Host closed DROIDEX`;
  if (host.error) return `${host.endpoint} · ${host.error}`;
  return host.endpoint;
}

function hostLinkStatus(host: ComputerRemoteHostLinkView): {
  tone?: 'danger' | 'warning';
  label: string;
} {
  if (host.status !== 'connected' && host.reconnecting) {
    return { tone: 'warning', label: 'Reconnecting' };
  }
  return LINK_STATUS[host.status];
}

function hostDescription(state: ComputerRemoteState): string {
  if (state.status === 'error' && state.error) return state.error;
  if (!state.enabled) {
    return 'Off. Paired computers cannot reach this computer, and session Remote switches stay off.';
  }
  const addr =
    state.listenPort !== null
      ? `${state.listenHost === '::1' ? '[::1]' : state.listenHost}:${String(state.listenPort)}`
      : state.listenHost;
  return `Listening on ${addr} (loopback only). Forward with Tailscale Serve. New sessions default on; earlier sessions stay off.`;
}

function deviceSubtitle(pairedAt: number, lastSeenAt: number, connected: boolean): string {
  const seen = new Date(lastSeenAt || pairedAt);
  const when = seen.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return connected ? `Connected · paired ${when}` : `Last seen ${when}`;
}

function expiryMinutes(expiresAt: number): string {
  const minutes = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60_000));
  return minutes === 1 ? 'Expires in 1 min' : `Expires in ${String(minutes)} min`;
}

function CompactRow({
  title,
  description,
  children,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-primary">{title}</div>
        <div className="mt-0.5 truncate text-caption text-muted">{description}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * Cross-computer Remote pairing and master switch in Settings → Remote.
 * Holds only the overall switch, one-time invite creation, paired devices,
 * and outbound host pairing; per-session switches live in each session's
 * Context panel.
 */
export function ComputerRemoteSection() {
  const { state, error, busy, run, setError, setState } = useComputerRemote();
  const [endpointDraft, setEndpointDraft] = useState('');
  const [endpointTouched, setEndpointTouched] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<{
    id: string;
    invite: string;
    expiresAt: number;
  } | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');

  useEffect(() => {
    if (state && !endpointTouched) {
      setEndpointDraft(state.endpointUrl);
    }
  }, [state, endpointTouched]);

  useEffect(() => {
    if (!state?.enabled || !state.activeInvite) {
      setCreatedInvite(null);
      return;
    }
    if (createdInvite && createdInvite.id !== state.activeInvite.id) {
      setCreatedInvite(null);
    }
  }, [state?.enabled, state?.activeInvite, createdInvite]);

  const api = window.droidex;
  if (!api) return null;

  if (!state) {
    return (
      <section className="flex flex-col gap-3" aria-label="Computer Remote">
        <SectionHeader title="Computers" />
        <Card>
          <p className="px-4 py-3.5 text-body text-muted">
            {error || 'Loading Computer Remote settings…'}
          </p>
        </Card>
      </section>
    );
  }

  const hostStatus = HOST_STATUS[state.status];
  const pending = state.pending.filter((item) => item.expiresAt > Date.now());
  const hasPendingApproval = pending.length > 0;
  const activeBusy = busy || inviteBusy;

  const createInvite = async () => {
    setInviteBusy(true);
    setError('');
    try {
      const trimmed = endpointDraft.trim();
      const created = await api.createComputerRemoteInvite(
        endpointTouched ? { endpointUrl: trimmed } : undefined,
      );
      setState(created.state);
      setEndpointTouched(false);
      if (created.state.activeInvite) {
        setCreatedInvite({
          id: created.state.activeInvite.id,
          invite: created.invite,
          expiresAt: created.state.activeInvite.expiresAt,
        });
      }
    } catch (cause) {
      setError(ipcErrorMessage(cause));
    } finally {
      setInviteBusy(false);
    }
  };

  const pairWithInvite = async () => {
    const raw = pasteDraft.trim();
    if (!raw) return;
    const ok = await run(() => api.pairComputerRemoteInvite(raw));
    if (ok) setPasteDraft('');
  };

  return (
    <div className="flex flex-col gap-6" data-testid="computer-remote-section">
      {error !== '' && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}

      <section className="flex flex-col gap-3">
        <SectionHeader title="This computer" />
        <Card>
          <SettingRow switchControl label="Computer Remote" description={hostDescription(state)}>
            <StatusText tone={hostStatus.tone}>{hostStatus.label}</StatusText>
            <Switch
              label="Computer Remote"
              checked={state.enabled}
              disabled={activeBusy}
              onChange={(enabled) => {
                void run(() => api.setComputerRemoteEnabled({ enabled }));
              }}
            />
          </SettingRow>

          {state.enabled && (
            <>
              <div className="px-4 py-3.5">
                <Field
                  label="Tailscale Serve address"
                  hint="Optional https://…ts.net URL from tailscale serve. Leave empty to use the loopback address."
                >
                  <Input
                    value={endpointDraft}
                    disabled={activeBusy}
                    placeholder="https://host.tailnet.ts.net"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setEndpointDraft(event.target.value);
                      setEndpointTouched(true);
                      if (error) setError('');
                    }}
                  />
                </Field>
              </div>

              <SettingRow
                label="One-time invite"
                description="Valid for 10 minutes and single-use. Paste it on the other computer, then confirm the matching code here."
              >
                <Button
                  variant={hasPendingApproval ? 'secondary' : 'primary'}
                  loading={inviteBusy}
                  disabled={activeBusy}
                  onClick={() => {
                    void createInvite();
                  }}
                >
                  Create invite
                </Button>
              </SettingRow>

              {createdInvite && (
                <div
                  data-testid="computer-remote-invite-box"
                  className="mx-4 mb-4 flex flex-col gap-3 rounded-lg bg-elevated p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-body-strong text-primary">One-time invite ready</span>
                    <span className="text-caption tabular-nums text-muted">
                      {expiryMinutes(createdInvite.expiresAt)} · single-use
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label="One-time invite code"
                      readOnly
                      value={createdInvite.invite}
                      spellCheck={false}
                      autoCapitalize="none"
                      autoCorrect="off"
                      className="min-w-0 flex-1"
                    />
                    <CopyButton
                      value={createdInvite.invite}
                      label="Copy invite"
                      showLabel
                      onError={setError}
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeader title="Paired computers" />
        <Card>
          {pending.map((item) => (
            <div
              key={item.id}
              data-testid="computer-remote-pending-row"
              className="flex flex-col gap-3 px-4 py-3.5"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body-strong text-primary">{item.deviceName}</div>
                  <div className="mt-0.5 text-caption text-warning">
                    Confirm the verification code matches on the other computer
                  </div>
                </div>
                <span
                  data-testid="computer-remote-host-code"
                  className="shrink-0 rounded-md bg-elevated px-3 py-1.5 text-body-strong tabular-nums text-primary"
                >
                  {item.verificationCode}
                </span>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  variant="ghost"
                  disabled={activeBusy}
                  onClick={() => {
                    void run(() => api.decideComputerRemotePairing(item.id, false));
                  }}
                >
                  Deny
                </Button>
                <Button
                  variant="primary"
                  disabled={activeBusy}
                  onClick={() => {
                    void run(() => api.decideComputerRemotePairing(item.id, true));
                  }}
                >
                  Approve
                </Button>
              </div>
            </div>
          ))}

          {state.devices.map((device) => (
            <CompactRow
              key={device.id}
              title={device.name}
              description={
                <span className="tabular-nums">
                  {deviceSubtitle(device.pairedAt, device.lastSeenAt, device.connected)}
                </span>
              }
            >
              <Button
                variant="ghost"
                disabled={activeBusy}
                aria-label={`Revoke ${device.name}`}
                onClick={() => {
                  void run(() => api.revokeComputerRemoteDevice(device.id));
                }}
              >
                Revoke
              </Button>
            </CompactRow>
          ))}

          {pending.length === 0 && state.devices.length === 0 && (
            <p className="px-4 py-3.5 text-body text-muted">
              No paired computers yet. Turn on Computer Remote and create an invite to pair one.
            </p>
          )}
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeader title="Connect to a host computer" />
        <Card>
          <form
            className="flex flex-col gap-3 px-4 py-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void pairWithInvite();
            }}
          >
            <Field
              label="Host invite"
              hint="Paste the 10-minute invite from the host computer. Connects only over Tailscale Serve or loopback."
            >
              <div className="flex items-center gap-2">
                <Input
                  value={pasteDraft}
                  disabled={activeBusy}
                  placeholder="droidex-pair:v1:…"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="min-w-0 flex-1"
                  onChange={(event) => {
                    setPasteDraft(event.target.value);
                    if (error) setError('');
                  }}
                />
                <Button
                  type="submit"
                  variant="secondary"
                  loading={busy && pasteDraft.trim() !== ''}
                  disabled={activeBusy || pasteDraft.trim() === ''}
                >
                  Pair
                </Button>
              </div>
            </Field>
          </form>

          {state.outgoingPairing && (
            <div
              data-testid="computer-remote-outgoing-pairing"
              className="mx-4 mb-4 flex flex-col gap-2 rounded-lg bg-elevated p-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body-strong text-primary">
                    {state.outgoingPairing.hostName}
                  </div>
                  <div className="truncate text-caption text-muted">
                    {state.outgoingPairing.endpoint}
                  </div>
                </div>
                {state.outgoingPairing.verificationCode !== '' && (
                  <span
                    data-testid="computer-remote-client-code"
                    className="shrink-0 rounded-md bg-surface px-3 py-1.5 text-body-strong tabular-nums text-primary"
                  >
                    {state.outgoingPairing.verificationCode}
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span
                  className={
                    state.outgoingPairing.status === 'error' ||
                    state.outgoingPairing.status === 'denied'
                      ? 'text-caption text-danger'
                      : 'text-caption text-secondary'
                  }
                >
                  {state.outgoingPairing.error ??
                    'Confirm this code matches on the host computer and approve it there.'}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={activeBusy}
                  onClick={() => {
                    void run(() => api.cancelComputerRemotePairing());
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {state.pairedHosts.map((host) => {
            const link = hostLinkStatus(host);
            return (
              <CompactRow
                key={host.hostPin}
                title={host.hostName}
                description={hostLinkSubtitle(host)}
              >
                <StatusText tone={link.tone}>{link.label}</StatusText>
                {host.status === 'connected' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={activeBusy}
                    aria-label={`Disconnect ${host.hostName}`}
                    onClick={() => {
                      void run(() => api.disconnectComputerRemoteHost(host.hostPin));
                    }}
                  >
                    Disconnect
                  </Button>
                )}
                {(host.status === 'disconnected' || host.status === 'error') && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={activeBusy}
                    onClick={() => {
                      void run(() => api.connectComputerRemoteHost(host.hostPin));
                    }}
                  >
                    Reconnect
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={activeBusy}
                  aria-label={`Remove ${host.hostName}`}
                  onClick={() => {
                    void run(() => api.removeComputerRemoteHost(host.hostPin));
                  }}
                >
                  Remove
                </Button>
              </CompactRow>
            );
          })}
        </Card>
      </section>
    </div>
  );
}
