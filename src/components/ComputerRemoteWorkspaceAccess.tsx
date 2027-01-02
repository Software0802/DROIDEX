import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Laptop } from '@droidex/icons';
import { useStoreSelector } from '../hooks/useStore';
import { desktopApi } from '../lib/desktop';
import { ipcErrorMessage } from '../lib/ipcError';
import { uniqueRepositoryWorkspaceCwds, workspaceName } from '../lib/workspaces';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { PageHeader } from './ui/Page';
import { Select } from './ui/Select';

interface Grant {
  deviceId: string;
  workspace: string;
}

/** What one paired computer may decide, workspace by workspace, until DROIDEX quits. */
export default function ComputerRemoteWorkspaceAccess({
  device,
  onBack,
}: {
  device: { id: string; name: string };
  onBack: () => void;
}) {
  const cwds = useStoreSelector((current) => current.workspaceCwds);
  const workspaces = uniqueRepositoryWorkspaceCwds(cwds);
  const [chosen, setChosen] = useState('');
  const workspace = workspaces.includes(chosen) ? chosen : (workspaces[0] ?? '');
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revoked, setRevoked] = useState(false);
  const page = useRef<HTMLDivElement>(null);

  useEffect(() => {
    page.current?.focus();
    const api = desktopApi();
    if (!api) return;
    let active = true;
    void api.listComputerRemoteDecisionAccess().then(
      (next) => {
        if (active) setGrants(next);
      },
      (reason: unknown) => {
        if (active) setError(ipcErrorMessage(reason));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const granted = Boolean(
    grants?.some((grant) => grant.deviceId === device.id && grant.workspace === workspace),
  );
  const name = workspaceName(workspace);

  const change = async (enabled: boolean) => {
    const api = desktopApi();
    if (!api) return;
    setBusy(true);
    setError('');
    try {
      setGrants(await api.setComputerRemoteDecisionAccess(device.id, workspace, enabled));
      setRevoked(!enabled);
    } catch (reason) {
      setError(ipcErrorMessage(reason));
      // Show what the host holds now, which a failed change may not have altered.
      setGrants(await api.listComputerRemoteDecisionAccess().catch(() => null));
    } finally {
      setBusy(false);
    }
  };

  let status = 'Approval access is off';
  if (granted) status = 'Allowed for this run';
  else if (revoked) status = 'Approval access revoked';

  return (
    <div
      ref={page}
      tabIndex={-1}
      className="flex flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      <PageHeader
        title="Workspace access"
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Laptop className="size-icon-sm" aria-hidden="true" /> {device.name} · Paired Mac
          </span>
        }
        actions={
          <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={onBack}>
            Back to Remote
          </Button>
        }
      />
      {workspace ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <span className="text-label text-secondary">Workspace</span>
            <Select
              label="Workspace"
              className="w-full"
              value={workspace}
              options={workspaces.map((cwd) => ({
                value: cwd,
                label: `${workspaceName(cwd)} · ${cwd}`,
              }))}
              onChange={(next) => {
                setChosen(next);
                setRevoked(false);
                setError('');
              }}
            />
          </div>
          <Card elevation="flat">
            <SettingRow
              switchControl
              label="Approve requests"
              description={`Allow this Mac to approve once, deny, and answer questions in ${name}.`}
            >
              <Switch
                label="Approve requests"
                description={`${device.name} · ${name}`}
                checked={granted}
                disabled={busy || grants === null}
                onChange={(enabled) => {
                  void change(enabled);
                }}
              />
            </SettingRow>
          </Card>
          <div className="flex flex-col gap-1" role="status">
            <p className="text-body-strong text-primary">
              {grants === null && !error ? 'Loading access…' : status}
            </p>
            <p className="text-body text-muted">
              {revoked && !granted
                ? `${device.name} can no longer respond to requests for ${name}.`
                : `This setting applies to ${device.name} and ${name}.`}
            </p>
            <p className="text-body text-muted">
              A brief disconnect keeps this access. After Windows or DROIDEX restarts, turn it on
              again here.
            </p>
          </div>
        </div>
      ) : (
        <p className="text-body text-muted">
          Open a workspace on this computer first, then allow approvals for it here.
        </p>
      )}
      {error && (
        <p className="mt-4 text-body text-danger" role="alert">
          Couldn’t change access. {error}
        </p>
      )}
    </div>
  );
}
