import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { BotClient, BotClientState } from './client';
import { clientOf } from './bots';

/**
 * Whose screen this is. Everything under it acts on that Bot alone, however
 * late its action finishes.
 */
export const BotIdContext = createContext('');

export function useBotId(): string {
  return useContext(BotIdContext);
}

export function useBotClient(): BotClient {
  return clientOf(useBotId());
}

/** A part of the Bot's state. `select` returns something the state holds, or a primitive. */
export function useBot<T>(select: (state: BotClientState) => T): T {
  const client = useBotClient();
  const subscribe = useCallback((listener: () => void) => client.subscribe(listener), [client]);
  return useSyncExternalStore(subscribe, () => select(client.getState()));
}
