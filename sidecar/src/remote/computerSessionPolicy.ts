import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { RemoteSessionSharingState } from '../../../packages/remote/src/computer.js';

const persistedPolicySchema = z
  .object({
    version: z.literal(1),
    masterEnabled: z.boolean(),
    sessions: z.record(z.string().min(1).max(256), z.boolean()),
  })
  .strict();

export interface ComputerSessionPolicyOptions {
  filePath: string;
  onChanged?: (state: RemoteSessionSharingState) => void;
  onSessionRevoked?: (appSessionId: string) => void;
  onMasterDisabled?: (previouslySharedSessionIds: string[]) => void;
}

export interface ComputerSessionPolicy {
  load(): Promise<RemoteSessionSharingState>;
  snapshot(): RemoteSessionSharingState;
  isMasterEnabled(): boolean;
  isSessionShared(appSessionId: string): boolean;
  setMasterEnabled(enabled: boolean): Promise<RemoteSessionSharingState>;
  onSessionCreated(appSessionId: string): Promise<RemoteSessionSharingState>;
  setSessionShared(appSessionId: string, enabled: boolean): Promise<RemoteSessionSharingState>;
  flush(): Promise<void>;
}

async function writeAtomically(filePath: string, payload: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${String(process.pid)}.${String(Date.now())}.tmp`;
  const handle = await fs.open(temp, 'w', 0o600);
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temp, filePath);
}

/**
 * Single authoritative owner of Computer Remote's master switch and per-session
 * sharing switches on the Windows host.
 *
 * Rules:
 * - Sessions created before the master switch is turned on default to OFF.
 * - Sessions created while the master switch is ON default to ON.
 * - Any session can be toggled individually while the master switch is ON;
 *   that per-session setting overrides the default and persists across restarts.
 * - While the master switch is OFF, no session is shared and per-session
 *   switches cannot be turned on.
 */
export function createComputerSessionPolicy(
  options: ComputerSessionPolicyOptions,
): ComputerSessionPolicy {
  let masterEnabled = false;
  let sessions: Partial<Record<string, boolean>> = {};
  let loaded = false;
  let writes: Promise<void> = Promise.resolve();

  function snapshot(): RemoteSessionSharingState {
    return {
      masterEnabled,
      sessions: { ...sessions },
    };
  }

  function persist(): Promise<void> {
    const run = writes.then(() => {
      const payload = `${JSON.stringify({ version: 1, masterEnabled, sessions })}\n`;
      return writeAtomically(options.filePath, payload);
    });
    writes = run.catch(() => undefined);
    return run;
  }

  async function load(): Promise<RemoteSessionSharingState> {
    if (loaded) return snapshot();
    loaded = true;
    try {
      const raw = await fs.readFile(options.filePath, 'utf8');
      const parsed = persistedPolicySchema.parse(JSON.parse(raw));
      masterEnabled = parsed.masterEnabled;
      sessions = { ...parsed.sessions };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Fail closed on corrupt policy file: master off, no sessions shared.
        masterEnabled = false;
        sessions = {};
      }
    }
    return snapshot();
  }

  async function setMasterEnabled(enabled: boolean): Promise<RemoteSessionSharingState> {
    await load();
    if (masterEnabled === enabled) return snapshot();
    const previouslyShared = Object.entries(sessions)
      .filter(([, shared]) => shared)
      .map(([id]) => id);
    masterEnabled = enabled;
    if (!enabled) options.onMasterDisabled?.(previouslyShared);
    await persist();
    const current = snapshot();
    options.onChanged?.(current);
    return current;
  }

  async function onSessionCreated(appSessionId: string): Promise<RemoteSessionSharingState> {
    await load();
    if (!appSessionId || appSessionId.length > 256) return snapshot();
    if (Object.hasOwn(sessions, appSessionId)) return snapshot();
    sessions = { ...sessions, [appSessionId]: masterEnabled };
    await persist();
    const current = snapshot();
    options.onChanged?.(current);
    return current;
  }

  async function setSessionShared(
    appSessionId: string,
    enabled: boolean,
  ): Promise<RemoteSessionSharingState> {
    await load();
    if (!appSessionId || appSessionId.length > 256) {
      throw new Error('Invalid session ID.');
    }
    if (!masterEnabled) {
      throw new Error('Turn on Remote in Settings before changing session sharing.');
    }
    const previous = sessions[appSessionId] === true;
    if (Object.hasOwn(sessions, appSessionId) && previous === enabled) {
      return snapshot();
    }
    sessions = { ...sessions, [appSessionId]: enabled };
    if (previous && !enabled) {
      options.onSessionRevoked?.(appSessionId);
    }
    await persist();
    const current = snapshot();
    options.onChanged?.(current);
    return current;
  }

  function isSessionShared(appSessionId: string): boolean {
    if (!masterEnabled) return false;
    return Object.hasOwn(sessions, appSessionId) && sessions[appSessionId] === true;
  }

  return {
    load,
    snapshot,
    isMasterEnabled: () => masterEnabled,
    isSessionShared,
    setMasterEnabled,
    onSessionCreated,
    setSessionShared,
    flush: () => writes,
  };
}
