import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Check, CircleAlert, Copy, Laptop, Link, RefreshCw, Spinner } from '@droidex/icons';
import type { ComputerRemoteDeviceView } from '../../packages/remote/src/desktop';
import type { DesktopComputerRemoteState, DroidexApi } from '../lib/desktopContract';
import { hostNoun, hostPlatform } from '../lib/hostComputer';
import { ipcErrorMessage } from '../lib/ipcError';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from './ui/Dialog';
import { Field, Input } from './ui/Field';

export type ComputerRemoteDialogTarget =
  | { kind: 'invite' }
  | { kind: 'pair' }
  | { kind: 'approve'; id: string }
  | { kind: 'revoke'; device: ComputerRemoteDeviceView };

interface DialogProps {
  api: DroidexApi;
  state: DesktopComputerRemoteState;
  onClose: () => void;
}

function InviteComputer({
  api,
  state,
  onClose,
  onInviteFailed,
}: DialogProps & {
  onInviteFailed: () => void;
}) {
  const request = useRef<ReturnType<DroidexApi['createComputerRemoteInvite']> | null>(null);
  const [issued, setIssued] = useState<{ value: string; id: string; expiresAt: number } | null>(
    null,
  );
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const [copy, setCopy] = useState<'idle' | 'copied' | 'select'>('idle');
  const working = !issued && !error;
  const usable = issued && !expired && issued.id === state.activeInvite?.id ? issued : null;

  useEffect(() => {
    let active = true;
    request.current ??= api.createComputerRemoteInvite();
    void request.current.then(
      ({ invite, state: updated }) => {
        const current = updated.activeInvite;
        if (!active) return;
        if (current) {
          setIssued({ value: invite, id: current.id, expiresAt: current.expiresAt });
        } else {
          setError('This invite is no longer available. Create a new invite and try again.');
        }
      },
      (cause: unknown) => {
        if (active) setError(ipcErrorMessage(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [api]);

  useEffect(() => {
    if (error) onInviteFailed();
  }, [error, onInviteFailed]);

  useEffect(() => {
    if (!issued) return;
    const timeout = window.setTimeout(
      () => {
        setExpired(true);
      },
      Math.max(0, issued.expiresAt - Date.now()),
    );
    return () => {
      window.clearTimeout(timeout);
    };
  }, [issued]);

  async function copyInvite() {
    if (!usable) return;
    try {
      await navigator.clipboard.writeText(usable.value);
      setCopy('copied');
    } catch {
      setCopy('select');
    }
  }

  const windows = hostPlatform() === 'win32';
  return (
    <Dialog size="form" onClose={onClose} dismissible={!working}>
      <DialogTitle>Invite another computer</DialogTitle>
      <DialogBody className="flex flex-col gap-4">
        <div className="flex flex-col gap-1 text-body text-secondary">
          <p>
            On your {windows ? 'Mac' : 'other computer'}, paste the link in Settings → Remote → Add
            computer.
          </p>
          <p>
            Check the pairing code and approve the{' '}
            {windows ? 'Mac here on Windows' : 'computer here'}.
          </p>
        </div>
        {working && (
          <p role="status" className="text-body text-muted">
            Checking the private connection over Tailscale…
          </p>
        )}
        {error && (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        )}
        {issued && !usable && (
          <p role="status" className="text-body text-muted">
            This invite is no longer available. Create a new invite to pair another computer.
          </p>
        )}
        {usable && (
          <Field label="Invite link" hint="One use. Expires in 10 minutes.">
            <Input
              readOnly
              value={usable.value}
              onFocus={(event) => {
                event.currentTarget.select();
              }}
            />
          </Field>
        )}
        {copy === 'select' && (
          <p role="status" className="text-caption text-muted">
            Select the link to copy it.
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={working}>
          Done
        </Button>
        {usable && (
          <Button
            icon={copy === 'copied' ? Check : Copy}
            variant="primary"
            onClick={() => {
              void copyInvite();
            }}
          >
            {copy === 'copied' ? 'Copied' : 'Copy invite link'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function ConfirmComputer({
  title,
  approve,
  reject,
  danger,
  onClose,
  children,
}: {
  title: ReactNode;
  approve: { label: string; run: () => Promise<unknown> };
  reject?: { label: string; run: () => Promise<unknown> };
  danger?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function decide(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      onClose();
    } catch (cause) {
      setError(ipcErrorMessage(cause));
      setBusy(false);
    }
  }

  return (
    <Dialog role="alertdialog" onClose={onClose} dismissible={!busy}>
      <DialogTitle className="flex items-center gap-2">{title}</DialogTitle>
      <DialogBody className="flex flex-col gap-4">
        {children}
        {error && (
          <p className="text-body text-danger" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button
          disabled={busy}
          onClick={() => {
            if (reject) void decide(reject.run);
            else onClose();
          }}
        >
          {reject?.label ?? 'Cancel'}
        </Button>
        <Button
          disabled={busy}
          variant={danger ? 'danger' : 'primary'}
          onClick={() => {
            void decide(approve.run);
          }}
        >
          {approve.label}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function PairComputer({ api, state, onClose }: DialogProps) {
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const formId = useId();
  const input = useRef<HTMLInputElement>(null);
  const attempt = useRef(0);
  const started = useRef(false);
  const sawPairing = useRef(false);
  const pairing = state.outgoingPairing;

  useEffect(
    () => () => {
      attempt.current++;
      if (started.current) void api.cancelComputerRemotePairing().catch(() => undefined);
    },
    [api],
  );

  useEffect(() => {
    if (pairing) sawPairing.current = true;
    if (started.current && sawPairing.current && !pairing && !connecting && !error) {
      started.current = false;
      onClose();
    }
  }, [pairing, connecting, error, onClose]);

  async function connect() {
    const value = link.trim();
    if (!value || connecting) return;
    if (!value.startsWith('droidex-pair:v1:')) {
      setError('Paste a DROIDEX invite link from your Windows computer.');
      return;
    }
    const generation = ++attempt.current;
    started.current = true;
    setError('');
    setConnecting(true);
    try {
      const result = await api.pairComputerRemoteInvite(value);
      if (attempt.current === generation && !result.outgoingPairing) {
        started.current = false;
        onClose();
      }
    } catch (cause) {
      if (attempt.current === generation) setError(ipcErrorMessage(cause));
    } finally {
      if (attempt.current === generation) setConnecting(false);
    }
  }

  function clearPairing() {
    attempt.current++;
    started.current = false;
    sawPairing.current = false;
    setConnecting(false);
    void api.cancelComputerRemotePairing().catch(() => undefined);
  }

  const close = () => {
    if (started.current || pairing) clearPairing();
    onClose();
  };

  if (pairing?.status === 'connecting' || (connecting && pairing?.status !== 'pending_approval')) {
    return (
      <Dialog key="connecting" onClose={close}>
        <DialogTitle>{pairing ? `Connecting to ${pairing.hostName}…` : 'Connecting…'}</DialogTitle>
        <DialogBody>
          <p role="status" className="flex items-center gap-3 text-body text-secondary">
            <Spinner className="size-icon-md animate-spin text-muted" aria-hidden="true" />
            Checking the private connection over Tailscale.
          </p>
        </DialogBody>
        <DialogActions>
          <Button onClick={close}>Cancel</Button>
        </DialogActions>
      </Dialog>
    );
  }
  if (pairing?.status === 'pending_approval') {
    return (
      <Dialog key="approval" onClose={close}>
        <DialogTitle>Waiting for approval on {pairing.hostName}</DialogTitle>
        <DialogBody className="flex flex-col gap-4" data-testid="computer-remote-outgoing-pairing">
          <p className="text-body text-secondary">
            Open DROIDEX on {pairing.hostName} and allow {state.hostName}. Check that the codes
            match.
          </p>
          <dl className="flex items-center justify-between gap-3 rounded-lg bg-elevated p-4">
            <dt className="text-body text-muted">Pairing code</dt>
            <dd
              data-testid="computer-remote-client-code"
              className="text-heading tabular-nums text-primary"
            >
              {pairing.verificationCode}
            </dd>
          </dl>
          <p role="status" className="flex items-center gap-2 text-caption text-muted">
            <Spinner className="size-icon-sm animate-spin" aria-hidden="true" />
            This {hostNoun()} will connect once approved on {pairing.hostName}.
          </p>
        </DialogBody>
        <DialogActions>
          <Button onClick={close}>Cancel request</Button>
        </DialogActions>
      </Dialog>
    );
  }
  if (pairing?.status === 'error' || pairing?.status === 'denied') {
    const name = pairing.hostName;
    const port =
      new URL(pairing.endpoint).port || (pairing.endpoint.startsWith('https:') ? '443' : '80');
    const failure = {
      port_unreachable: {
        title: 'Can’t reach the Windows port',
        message: `This ${hostNoun()} couldn’t reach TCP port ${port} on ${name}. Check Tailscale here and the Serve route on Windows.`,
      },
      invite_expired: {
        title: 'This invite has expired',
        message: `Generate a new invite in Settings → Remote on ${name}, then paste it on this ${hostNoun()}.`,
      },
      identity_mismatch: {
        title: 'Computer identity doesn’t match',
        message:
          'The computer reached by this invite doesn’t match the expected computer. Check the device on Windows and get a new invite there.',
      },
      version_mismatch: {
        title: 'Incompatible versions',
        message: `Update DROIDEX on ${name}, then try again from this ${hostNoun()}.`,
      },
    };
    const known = Object.entries(failure).find(([code]) => code === pairing.errorCode)?.[1];
    const retry =
      pairing.errorCode === 'port_unreachable' || pairing.errorCode === 'version_mismatch';
    return (
      <Dialog key="pairing-error" onClose={close}>
        <DialogTitle className="flex items-center gap-2">
          {pairing.errorCode === 'identity_mismatch' ? (
            <svg
              className="size-icon-md shrink-0 text-warning"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 22s7-4 7-11V5l-7-3-7 3v6c0 7 7 11 7 11Z" />
              <path d="M12 8v4m0 4h.01" />
            </svg>
          ) : (
            <CircleAlert className="size-icon-md shrink-0 text-warning" aria-hidden="true" />
          )}
          {known?.title ?? 'Could not pair with this computer'}
        </DialogTitle>
        <DialogBody>
          <p role="status" className="text-body text-secondary">
            {known?.message ?? pairing.error}
          </p>
        </DialogBody>
        <DialogActions>
          <Button onClick={close}>Close</Button>
          <Button
            variant="primary"
            icon={retry ? RefreshCw : Link}
            onClick={() => {
              if (retry) {
                void connect();
              } else {
                clearPairing();
                setLink('');
                setError('');
              }
            }}
          >
            {retry ? 'Try again' : 'Paste a new invite'}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }
  return (
    <Dialog key="add" size="form" onClose={close} initialFocusRef={input}>
      <DialogTitle className="flex items-center gap-2">
        <Laptop className="size-icon-md text-muted" aria-hidden="true" /> Add computer
      </DialogTitle>
      <DialogBody>
        <p className="mb-4 text-body text-secondary">
          Paste the invite from your Windows computer. Both computers need to be on the same
          Tailscale network.
        </p>
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <Field label="Invite link" error={error || undefined}>
            <Input
              ref={input}
              value={link}
              placeholder="Paste an invite link"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => {
                setLink(event.target.value);
                setError('');
              }}
            />
          </Field>
        </form>
      </DialogBody>
      <DialogActions>
        <Button onClick={close}>Cancel</Button>
        <Button type="submit" form={formId} variant="primary" icon={Link} disabled={!link.trim()}>
          Connect
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default function ComputerRemoteDialogs({
  target,
  onInviteFailed,
  ...props
}: DialogProps & {
  target: ComputerRemoteDialogTarget;
  onInviteFailed: () => void;
}) {
  const { api, state, onClose } = props;
  if (target.kind === 'invite')
    return <InviteComputer {...props} onInviteFailed={onInviteFailed} />;
  if (target.kind === 'pair') return <PairComputer {...props} />;

  const windows = hostPlatform() === 'win32';
  if (target.kind === 'approve') {
    const pending = state.pending.find(({ id }) => id === target.id);
    if (!pending)
      return (
        <Dialog onClose={onClose}>
          <DialogTitle>Pairing request is no longer available</DialogTitle>
          <DialogActions>
            <Button onClick={onClose}>Done</Button>
          </DialogActions>
        </Dialog>
      );
    return (
      <ConfirmComputer
        title={
          <>
            <Laptop className="size-icon-md shrink-0 text-muted" aria-hidden="true" /> Allow this{' '}
            {windows ? 'Mac' : 'computer'}?
          </>
        }
        approve={{ label: 'Allow', run: () => api.decideComputerRemotePairing(pending.id, true) }}
        reject={{ label: 'Deny', run: () => api.decideComputerRemotePairing(pending.id, false) }}
        onClose={onClose}
      >
        <dl className="flex flex-col gap-2 rounded-lg bg-elevated p-4">
          <div className="flex gap-3 text-body">
            <dt className="w-24 shrink-0 text-muted">Computer</dt>
            <dd className="min-w-0 break-words text-primary">{pending.deviceName}</dd>
          </div>
          <div className="flex gap-3 text-body">
            <dt className="w-24 shrink-0 text-muted">Pairing code</dt>
            <dd data-testid="computer-remote-host-code" className="tabular-nums text-primary">
              {pending.verificationCode}
            </dd>
          </div>
        </dl>
        <p className="text-body text-secondary">
          Match the code on {pending.deviceName}. This {windows ? 'Mac' : 'computer'} can read and
          send text in shared {windows ? 'Windows ' : ''}chats.
        </p>
      </ConfirmComputer>
    );
  }
  return (
    <ConfirmComputer
      title={`Revoke access for ${target.device.name}?`}
      approve={{
        label: 'Revoke access',
        run: () => api.revokeComputerRemoteDevice(target.device.id),
      }}
      danger
      onClose={onClose}
    >
      <p className="text-body text-secondary">
        This {windows ? 'Mac' : 'computer'} will disconnect and lose access to your shared{' '}
        {windows ? 'Windows ' : ''}chats. It will need a new invite to reconnect.
      </p>
    </ConfirmComputer>
  );
}
