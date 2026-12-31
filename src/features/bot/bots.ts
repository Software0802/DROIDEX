import { useSyncExternalStore } from 'react';
import type { BotCommand, BotReply, BotRosterEntry, ServerEvent } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { BotClient } from './client';

/** Removing a Bot waits for what it was doing to stop. */
const ANSWER_MS = 30_000;

const clients = new Map<string, BotClient>();

/** The window's one client for this Bot. Only lazy screens import it, so its wire schemas stay out of the first load. */
export function clientOf(botId: string): BotClient {
  let client = clients.get(botId);
  if (!client) {
    client = new BotClient(bridge, botId);
    clients.set(botId, client);
  }
  return client;
}

let roster: readonly BotRosterEntry[] | null = null;
const listeners = new Set<() => void>();
const removedListeners = new Set<(botId: string) => void>();

/** Hears of each Bot that is gone, for what a window keeps of it to go too. */
export function onBotRemoved(listener: (botId: string) => void): void {
  removedListeners.add(listener);
}

/** As the sidecar last said it is; the Bot kit says it for itself. */
export function setRoster(bots: readonly BotRosterEntry[]): void {
  const kept = new Set(bots.map(({ botId }) => botId));
  for (const { botId } of roster ?? []) {
    if (kept.has(botId)) continue;
    clients.get(botId)?.dispose();
    clients.delete(botId);
    removedListeners.forEach((listener) => {
      listener(botId);
    });
  }
  roster = bots;
  listeners.forEach((listener) => {
    listener();
  });
}

function hear(event: ServerEvent): void {
  if (event.type === 'bot.rosterChanged' || event.type === 'bot.roster') setRoster(event.bots);
}

bridge.subscribe(hear);

export function readRoster(): readonly BotRosterEntry[] | null {
  return roster;
}

export function subscribeRoster(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every Bot there is, DROIDEX's own first; null until it was read. */
export function useRoster(): readonly BotRosterEntry[] | null {
  return useSyncExternalStore(subscribeRoster, readRoster);
}

type Command<Type extends BotCommand['type']> = Extract<BotCommand, { type: Type }>;
type Input<Type extends BotCommand['type']> = Omit<Command<Type>, 'type' | 'requestId'>;

/** Sends one command about the list and resolves with its reply, or rejects with why not. */
function ask<Type extends BotCommand['type'], Expected extends BotReply['type']>(
  type: Type,
  input: Input<Type>,
  expected: Expected,
): Promise<Extract<BotReply, { type: Expected }>> {
  const requestId = `bot-${crypto.randomUUID()}`;
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timeout);
      unsubscribe();
    };
    const timeout = setTimeout(() => {
      done();
      reject(new Error('DROIDEX took too long to answer. Check whether that went through.'));
    }, ANSWER_MS);
    const unsubscribe = bridge.subscribe((event) => {
      if (!('requestId' in event) || event.requestId !== requestId) return;
      done();
      if (event.type === expected) resolve(event as Extract<BotReply, { type: Expected }>);
      else if ('message' in event && typeof event.message === 'string')
        reject(new Error(event.message));
      else reject(new Error('DROIDEX gave an answer this window does not know.'));
    });
    if (!bridge.sendIfConnected({ ...input, type, requestId } as BotCommand)) {
      done();
      reject(new Error('DROIDEX is not connected.'));
    }
  });
}

/** A `bot.result` that says no rejects like any other failure. */
async function change<Type extends 'bot.place' | 'bot.remove'>(type: Type, input: Input<Type>) {
  const reply = await ask(type, input, 'bot.result');
  if (!reply.ok) throw new Error(reply.message);
}

export async function loadRoster(): Promise<void> {
  await ask('bot.list', {}, 'bot.roster');
}

export async function createBot(input: Input<'bot.create'>): Promise<string> {
  return (await ask('bot.create', input, 'bot.created')).botId;
}

export const placeBot = (botId: string, place: { pinned?: boolean; notifies?: boolean }) =>
  change('bot.place', { botId, ...place });

export const removeBot = (botId: string) => change('bot.remove', { botId });
