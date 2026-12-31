import { useEffect, useRef, useState } from 'react';
import { PROVIDER_LABELS } from '../features/providers/providerIdentity';
import { bridge } from '../lib/bridge';
import { checkHarnessClis, updateHarnessCli } from '../lib/commands';
import { toast } from '../lib/toast';
import { HARNESS_CLI_PROVIDERS, type HarnessCliState, type ServerEvent } from '@droidex/protocol';

// The detected harness binaries, re-checked on mount.
export function useHarnessClis(): HarnessCliState[] | null {
  const [clis, setClis] = useState<HarnessCliState[] | null>(null);

  useEffect(() => {
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'harness.cli.report') setClis(event.clis);
    });
    const stopReconnect = bridge.onReconnected(() => {
      setClis(null);
      checkHarnessClis();
    });
    checkHarnessClis();
    return () => {
      unsubscribe();
      stopReconnect();
    };
  }, []);

  return clis;
}

// Reports and completions reach every window, even when a competing update
// was already running and the sidecar ignored this row's request.
export function useHarnessCliUpdate(cli: HarnessCliState) {
  const pending = useRef<string | undefined>(undefined);
  const [upToDate, setUpToDate] = useState(false);

  useEffect(() => {
    function finish(result?: Extract<ServerEvent, { type: 'harness.cli.update.done' }>) {
      if (result && pending.current && result.requestId !== pending.current) return;
      const unchanged =
        !!pending.current &&
        cli.installed &&
        !!cli.version &&
        result?.ok === true &&
        result.previousVersion === cli.version &&
        result.version === cli.version;
      pending.current = undefined;
      setUpToDate(unchanged);
    }

    function onReport(next?: HarnessCliState) {
      // Reports can predate the click. The matching completion checks both versions.
      if (
        !cli.installed ||
        !next?.installed ||
        next.path !== cli.path ||
        next.source !== cli.source ||
        (!pending.current && next.version !== cli.version)
      ) {
        finish();
      }
    }

    return bridge.subscribe((event) => {
      if (event.type === 'harness.cli.report') {
        onReport(event.clis.find((entry) => entry.provider === cli.provider));
      } else if (event.type === 'error' && pending.current && event.requestId === pending.current) {
        finish();
        checkHarnessClis();
      } else if (event.type === 'harness.cli.update.done' && event.provider === cli.provider) {
        finish(event);
      } else if (
        (event.type === 'harness.cli.install.progress' ||
          event.type === 'harness.cli.install.done') &&
        event.provider === cli.provider
      ) {
        finish();
      }
    });
  }, [cli]);

  const update = () => {
    setUpToDate(false);
    pending.current = crypto.randomUUID();
    updateHarnessCli(cli.provider, pending.current);
  };
  return { upToDate, update };
}

// Updates harness CLIs once per launch when enabled, and announces
// the outcome of any update that changed something, wherever it was started.
export function useHarnessCliAutoUpdate(enabled: boolean): void {
  const launchHandled = useRef(false);

  useEffect(() => {
    if (!enabled || launchHandled.current) return;
    launchHandled.current = true;
    for (const provider of HARNESS_CLI_PROVIDERS) updateHarnessCli(provider);
  }, [enabled]);

  useEffect(
    () =>
      bridge.subscribe((event) => {
        if (event.type !== 'harness.cli.update.done') return;
        const label = PROVIDER_LABELS[event.provider];
        if (!event.ok) {
          toast.error(`Couldn't update ${label}. See Settings → Setup & updates.`);
          return;
        }
        if (event.version && event.version !== event.previousVersion) {
          toast.success(`${label} updated to ${event.version}.`);
        }
      }),
    [],
  );
}
