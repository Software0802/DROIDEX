import { useSyncExternalStore } from 'react';
import { useBotId } from '../../features/bot/bot';
import { onBotRemoved } from '../../features/bot/bots';
import { readBotStatus, type BotStatus } from './botStatus';

/** Who each Bot is and how it is doing, for everything on the Bots' screens that draws it. */
export type BotFace = Omit<BotStatus, 'usage' | 'share' | 'botId'>;

const faces = new Map<string, BotFace>();
const listeners = new Set<() => void>();
let version = 0;

function announce() {
  version += 1;
  listeners.forEach((listener) => {
    listener();
  });
}

export function publishBotFace(botId: string, next: BotFace): void {
  const last = faces.get(botId);
  const keys = Object.keys(next) as (keyof BotFace)[];
  if (last && keys.every((key) => next[key] === last[key])) return;
  faces.set(botId, next);
  announce();
}

onBotRemoved((botId) => {
  faces.delete(botId);
  announce();
});

/** Until it has loaded, a Bot is a new face; DROIDEX's own is what the sidebar remembers of it. */
let unknown: BotFace | undefined;

export function readBotFace(botId: string): BotFace {
  const face = faces.get(botId);
  if (face) return face;
  unknown ??= { ...readBotStatus(), loaded: false, met: true, chat: undefined, unread: 0 };
  return unknown;
}

export function subscribeBotFaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The face of the Bot whose screen this is, or of another by its id. */
export function useBotFace(botId?: string): BotFace {
  const own = useBotId();
  return useSyncExternalStore(subscribeBotFaces, () => readBotFace(botId ?? own));
}

/** Changes whenever any face does, for a list that draws them all. */
export function useBotFacesVersion(): number {
  return useSyncExternalStore(subscribeBotFaces, () => version);
}
