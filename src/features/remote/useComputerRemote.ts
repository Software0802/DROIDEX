import { useEffect, useRef, useState } from 'react';
import type { RemoteSessionSharingState } from '../../../packages/remote/src/desktop';
import type { DesktopComputerRemoteState } from '../../lib/desktopContract';
import { ipcErrorMessage } from '../../lib/ipcError';

export function useComputerRemote() {
  const [state, setState] = useState<DesktopComputerRemoteState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    const api = window.droidex;
    if (!api) {
      setError('Open the desktop app to configure Computer Remote.');
      return;
    }
    let active = true;
    const initialRevision = revision.current;
    const unsubscribe = api.onComputerRemoteState((next) => {
      revision.current++;
      if (active) setState(next);
    });
    void api
      .getComputerRemoteState()
      .then((next) => {
        if (active && revision.current === initialRevision) setState(next);
      })
      .catch((cause: unknown) => {
        if (active) setError(ipcErrorMessage(cause));
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  async function run(action: () => Promise<DesktopComputerRemoteState>): Promise<boolean> {
    setBusy(true);
    setError('');
    const requestRevision = revision.current;
    try {
      const next = await action();
      if (revision.current === requestRevision) setState(next);
      return true;
    } catch (cause) {
      setError(ipcErrorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { state, error, busy, run, setError, setState };
}

export function useRemoteSessionPolicy() {
  const [policy, setPolicy] = useState<RemoteSessionSharingState>({
    masterEnabled: false,
    sessions: {},
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);

  useEffect(() => {
    const api = window.droidex;
    if (!api) return;
    let active = true;
    const initialRevision = revision.current;
    const unsubscribe = api.onRemoteSessionPolicy((next) => {
      revision.current++;
      if (active) setPolicy(next);
    });
    void api
      .getRemoteSessionPolicy()
      .then((next) => {
        if (active && revision.current === initialRevision) setPolicy(next);
      })
      .catch((cause: unknown) => {
        if (active) setError(ipcErrorMessage(cause));
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  async function setSessionShared(appSessionId: string, enabled: boolean): Promise<boolean> {
    const api = window.droidex;
    if (!api) return false;
    setBusy(true);
    setError('');
    const requestRevision = revision.current;
    try {
      const next = await api.setRemoteSessionShared(appSessionId, enabled);
      if (revision.current === requestRevision) setPolicy(next);
      return true;
    } catch (cause) {
      setError(ipcErrorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { policy, busy, error, setSessionShared };
}
