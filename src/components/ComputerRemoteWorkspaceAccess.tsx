import { useEffect, useState } from 'react';
import { ArrowLeft, Monitor } from '@droidex/icons';
import type { RemoteProjectEntry } from '../../packages/remote/src/computerA4';
import type { DroidexApi } from '../lib/desktopContract';
import { Button } from './ui/Button';
import { Select } from './ui/Select';
import { PageHeader } from './ui/Page';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';

export function ComputerRemoteWorkspaceAccess({
  api,
  device,
  onBack,
}: {
  api: DroidexApi;
  device: { id: string; name: string };
  onBack: () => void;
}) {
  const [directories, setDirectories] = useState<RemoteProjectEntry[] | null>(null);
  const [grants, setGrants] = useState<{ deviceId: string; workspace: string }[]>([]);
  const [workspace, setWorkspace] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void Promise.all([
      api.listComputerRemoteDecisionWorkspaces(),
      api.listComputerRemoteDecisionAccess(),
    ]).then(
      ([dirs, access]) => {
        if (live) {
          setDirectories(dirs);
          setWorkspace(dirs[0]?.path ?? '');
          setGrants(access);
        }
      },
      () => {
        if (live) setError('Workspace access could not be loaded.');
      },
    );
    return () => {
      live = false;
    };
  }, [api, device.id]);
  async function setAccess(enabled: boolean) {
    if (!workspace || busy) return;
    setBusy(true);
    setError('');
    try {
      setGrants(await api.setComputerRemoteDecisionAccess(device.id, workspace, enabled));
    } catch {
      setError('Workspace access could not be updated.');
    } finally {
      setBusy(false);
    }
  }
  const checked = grants.some(
    (grant) => grant.deviceId === device.id && grant.workspace === workspace,
  );
  return (
    <>
      <PageHeader
        title="Workspace access"
        description={
          <span className="inline-flex items-center gap-2">
            <Monitor className="size-icon-md" /> {device.name} · Paired Mac
          </span>
        }
        actions={
          <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>
            Back to Remote
          </Button>
        }
      />
      {error && (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      )}
      {directories === null ? (
        <p role="status" className="text-body text-muted">
          Loading workspace access…
        </p>
      ) : directories.length === 0 ? (
        <p className="text-body text-muted">No shared workspaces are available on this computer.</p>
      ) : (
        <>
          <label className="flex flex-col gap-2 text-label text-secondary">
            Workspace
            <Select
              label="Workspace"
              className="w-full"
              value={workspace}
              options={directories.map((dir) => ({
                value: dir.path,
                label: `${dir.name} · ${dir.path}`,
              }))}
              disabled={busy}
              onChange={setWorkspace}
            />
          </label>
          <section className="rounded-lg bg-surface p-2" aria-label="Workspace permissions">
            <SettingRow
              switchControl
              label="Approve requests"
              description="Allow this Mac to approve once, refuse, and answer questions for this workspace."
            >
              <Switch
                label="Approve requests"
                checked={checked}
                disabled={busy || !workspace}
                onChange={(enabled) => {
                  void setAccess(enabled);
                }}
              />
            </SettingRow>
          </section>
          <p className="text-body text-muted">
            After DROIDEX restarts on Windows, turn on this permission again for each workspace.
          </p>
        </>
      )}
    </>
  );
}
