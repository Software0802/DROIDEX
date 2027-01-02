import { useEffect, useState } from 'react';
import { Settings } from '@droidex/icons';
import type { DesktopComputerRemoteState, HostBackgroundState } from '../lib/desktopContract';
import { ipcErrorMessage } from '../lib/ipcError';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';
import { StatusText } from './ui/StatusText';

function hostStatus({ enabled, status }: DesktopComputerRemoteState) {
  if (!enabled) return { label: 'Remote access is off', ready: false };
  if (status === 'error') return { label: 'Not running', ready: false };
  return { label: 'Running', ready: true };
}

/** What keeps this Windows computer reachable while nobody is looking at DROIDEX. */
export function WindowsAvailabilitySection({ remote }: { remote: DesktopComputerRemoteState }) {
  const [background, setBackground] = useState<HostBackgroundState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const api = window.droidex;

  useEffect(() => {
    if (!api) return;
    let active = true;
    const unsubscribe = api.onHostBackgroundState(setBackground);
    void api.getHostBackgroundState().then(
      (next) => {
        if (active) setBackground(next);
      },
      (cause: unknown) => {
        if (active) setError(ipcErrorMessage(cause));
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  async function save(patch: { launchAtLogin?: boolean; keepInTrayOnClose?: boolean }) {
    if (!api) return;
    setBusy(true);
    setError('');
    try {
      setBackground(await api.setHostBackgroundSettings(patch));
    } catch (cause) {
      setError(ipcErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const status = hostStatus(remote);
  return (
    <section className="flex flex-col" aria-label="Availability on Windows">
      <SectionHeader title="Availability on Windows" />
      {background && (
        <Card elevation="flat">
          <SettingRow
            label={<span className="text-body-strong">Remote host</span>}
            description="Available while Windows is signed in, including at the lock screen."
          >
            <StatusText tone={status.ready ? 'neutral' : 'warning'}>{status.label}</StatusText>
          </SettingRow>
          <SettingRow
            switchControl
            label="Keep running when the window closes"
            description="Leave DROIDEX in the Windows notification area."
          >
            <Switch
              label="Keep running when the window closes"
              checked={background.keepInTrayOnClose}
              disabled={busy}
              onChange={(keepInTrayOnClose) => void save({ keepInTrayOnClose })}
            />
          </SettingRow>
          <SettingRow
            switchControl
            label="Start DROIDEX at login"
            description={
              background.launchAtLoginSupported
                ? 'After a restart, sign in to Windows to make this host available again.'
                : 'Only the installed app can start at login.'
            }
          >
            <Switch
              label="Start DROIDEX at login"
              checked={background.launchAtLogin}
              disabled={busy || !background.launchAtLoginSupported}
              onChange={(launchAtLogin) => void save({ launchAtLogin })}
            />
          </SettingRow>
          {background.launchAtLoginBlocked && (
            <div
              role="alert"
              className="mx-4 mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-md bg-elevated p-3"
            >
              <div>
                <StatusText tone="danger">Start at login is unavailable</StatusText>
                <p className="mt-1 text-caption text-muted">
                  Windows blocked this setting. DROIDEX is running for this sign-in.
                </p>
              </div>
              <Button
                size="sm"
                icon={Settings}
                disabled={busy}
                onClick={() => void save({ launchAtLogin: true })}
              >
                Retry startup setting
              </Button>
            </div>
          )}
        </Card>
      )}
      {error && (
        <p className="mt-2 text-body text-danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
