import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerUnavailableReason,
  readyProviderSignIn,
} from '../features/providers/providerIdentity';
import { useHarnessClis, useHarnessCliUpdate } from '../hooks/useHarnessClis';
import { useStoreSelector } from '../hooks/useStore';
import {
  HARNESSES,
  HARNESS_CLI_PROVIDERS,
  type HarnessCliProvider,
  type HarnessCliState,
  type HarnessInstallSource,
  type ProviderStatus,
} from '@droidex/protocol';
import { ModelIcon } from './ModelIcon';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { StatusText } from './ui/StatusText';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

const SOURCE_LABELS: Record<HarnessInstallSource, string> = {
  homebrew: 'Homebrew',
  npm: 'npm',
  native: 'Native installer',
  chatgpt: 'Bundled with ChatGPT, which updates it',
};

/**
 * Agent CLIs installed on this machine. Each updates through
 * whichever installer owns its binary, detected from where the binary lives.
 */
export function HarnessCliSettings({
  autoUpdate,
  onAutoUpdateChange,
}: {
  autoUpdate: boolean;
  onAutoUpdateChange: (enabled: boolean) => void;
}) {
  const clis = useHarnessClis();
  const statuses = useStoreSelector((state) => state.providerStatuses);

  return (
    <Card className="mb-8">
      {clis === null
        ? // One row for each, as tall as it will be, so the page below stays put.
          HARNESS_CLI_PROVIDERS.map((provider) => (
            <SettingRow
              key={provider}
              label={<HarnessLabel provider={provider} />}
              description="Checking this machine…"
            />
          ))
        : clis.map((cli) => (
            <HarnessCliRow
              key={cli.provider}
              cli={cli}
              status={statuses.find((entry) => entry.provider === cli.provider)}
            />
          ))}
      <SettingRow
        switchControl
        label="Keep agent CLIs up to date"
        description="Updates installed CLIs on launch."
      >
        <Switch
          label="Keep agent CLIs up to date"
          checked={autoUpdate}
          onChange={onAutoUpdateChange}
        />
      </SettingRow>
    </Card>
  );
}

function HarnessLabel({ provider }: { provider: HarnessCliProvider }) {
  return (
    <span className="inline-flex items-center gap-2">
      <ModelIcon provider={PROVIDER_MARKS[provider]} size={15} />
      {PROVIDER_LABELS[provider]}
    </span>
  );
}

function HarnessCliRow({ cli, status }: { cli: HarnessCliState; status?: ProviderStatus }) {
  const { upToDate, update } = useHarnessCliUpdate(cli);
  const label = <HarnessLabel provider={cli.provider} />;
  if (!cli.installed) {
    return (
      <SettingRow label={label} description="Not detected on this machine.">
        <span className="text-body text-muted">Missing</span>
      </SettingRow>
    );
  }

  const unavailable = status && providerUnavailableReason(status);
  return (
    <SettingRow
      label={label}
      description={
        <>
          <span className="block truncate" title={cli.path}>
            {SOURCE_LABELS[cli.source]} · {cli.path}
          </span>
          {unavailable && (
            <span className="block truncate" title={unavailable}>
              {unavailable}
            </span>
          )}
          {cli.updateError && (
            <span className="block truncate text-danger" title={cli.updateError}>
              Update failed: {cli.updateError}
            </span>
          )}
        </>
      }
    >
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2 phone:justify-start">
        <span role="status" className="flex items-center gap-2">
          <span className="text-body tabular-nums text-muted">{cli.version ?? 'Installed'}</span>
          {upToDate && !cli.updating && !cli.updateError && <StatusText>Up to date</StatusText>}
        </span>
        {status?.readiness === 'ready' && <SignInStatus status={status} />}
        {cli.source !== 'chatgpt' && (
          <Button size="sm" className="min-w-32" onClick={update} disabled={cli.updating}>
            {cli.updating ? 'Updating…' : 'Check and update'}
          </Button>
        )}
      </div>
    </SettingRow>
  );
}

function SignInStatus({ status }: { status: ProviderStatus }) {
  const signIn = readyProviderSignIn(status);
  if (signIn.state === 'ready') {
    if (!signIn.account) return <StatusText>Ready</StatusText>;
    return <StatusText title={signIn.account}>Signed in</StatusText>;
  }
  const { command } = HARNESSES[status.provider].signIn;
  return (
    <StatusText title={`Run \`${command}\` in a terminal to sign in.`}>Not signed in</StatusText>
  );
}
