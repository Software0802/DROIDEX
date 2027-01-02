import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ClientCommand } from '@droidex/protocol';
import { assertValidInteractionResponse } from '../interactionResponses.js';

/** In-memory remote decision grants. A new sidecar run always starts empty. */
export function createComputerAuthority() {
  const grants = new Map<string, string>();
  let connected = true;
  const key = (deviceId: string, appSessionId: string) => JSON.stringify([deviceId, appSessionId]);

  function grant(deviceId: string, appSessionId: string): string {
    if (!connected || !deviceId || !appSessionId) throw new Error('Remote authority unavailable.');
    const generation = randomUUID();
    grants.set(key(deviceId, appSessionId), generation);
    return generation;
  }

  function revoke(deviceId: string, appSessionId: string): void {
    grants.delete(key(deviceId, appSessionId));
  }

  function revokeDevice(deviceId: string): void {
    for (const entry of grants.keys()) {
      const [device] = JSON.parse(entry) as [string, string];
      if (device === deviceId) grants.delete(entry);
    }
  }

  function revokeSession(appSessionId: string): void {
    for (const entry of grants.keys()) {
      const [, session] = JSON.parse(entry) as [string, string];
      if (session === appSessionId) grants.delete(entry);
    }
  }

  function revokeAll(): void {
    grants.clear();
  }

  function requireCurrent(deviceId: string, appSessionId: string, generation: string): void {
    if (!connected || grants.get(key(deviceId, appSessionId)) !== generation || !generation) {
      throw new Error('Remote decision authorization is unavailable or revoked.');
    }
  }

  function disconnect(): void {
    connected = false;
    grants.clear();
  }

  return { grant, revoke, revokeDevice, revokeSession, revokeAll, requireCurrent, disconnect };
}

type InteractionCommand = Extract<ClientCommand, { type: 'approval.respond' | 'question.respond' }>;
type Result = 'applied' | 'unavailable' | 'rejected';

/** What a paired computer's decision must still satisfy once it reaches the session manager. */
export interface RemoteInteraction {
  /** Refuses a stale or revoked decision, then claims the request in the same tick. */
  decide(
    sessions: {
      getLive(
        appSessionId: string,
      ): { closePromise?: unknown; summary: { cwd: string } } | undefined;
    },
    claim: () => unknown,
  ): Promise<void>;
}

export function remoteInteraction(
  appSessionId: string,
  cwd: string,
  requireAuthority: () => void,
  settled: (result: Result) => void,
): RemoteInteraction {
  return {
    async decide(sessions, claim) {
      const live = sessions.getLive(appSessionId);
      if (!live || live.closePromise || live.summary.cwd !== cwd)
        throw new Error('Remote session workspace changed.');
      requireAuthority();
      const result = await claim();
      if (result === 'applied' || result === 'unavailable' || result === 'rejected')
        settled(result);
    },
  };
}
const id = z.string().min(1).max(256);
const base = { id, deviceId: id, appSessionId: id };
const messageSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('computer.grant') }).strict(),
  z.object({ ...base, type: z.literal('computer.revoke') }).strict(),
  z.object({ id, type: z.literal('computer.revokeDevice'), deviceId: id }).strict(),
  z.object({ id, type: z.literal('computer.revokeSession'), appSessionId: id }).strict(),
  z.object({ id, type: z.literal('computer.revokeAll') }).strict(),
  z
    .object({
      ...base,
      type: z.literal('computer.resolve'),
      generation: id,
      cwd: z.string().min(1).max(4096),
      command: z.unknown(),
    })
    .strict(),
]);

/** The parent process is the only sender on this channel; ordinary bridge clients cannot grant. */
export function registerComputerAuthority(
  handle: (command: InteractionCommand, remote: RemoteInteraction) => Promise<void>,
  channel: {
    connected?: boolean;
    send?: (message: unknown) => boolean;
    on(event: 'message' | 'disconnect', listener: (message: unknown) => void): unknown;
  },
): void {
  const authority = createComputerAuthority();
  const reply = (id: string, result: Record<string, unknown>) => {
    if (channel.connected) channel.send?.({ type: 'computer.authority.result', id, ...result });
  };
  channel.on('message', (input) => {
    const parsed = messageSchema.safeParse(input);
    if (!parsed.success || !channel.connected) return;
    const message = parsed.data;
    if (message.type === 'computer.grant') {
      reply(message.id, { generation: authority.grant(message.deviceId, message.appSessionId) });
      return;
    }
    if (message.type === 'computer.revoke') {
      authority.revoke(message.deviceId, message.appSessionId);
      reply(message.id, { ok: true });
      return;
    }
    if (message.type === 'computer.revokeDevice') {
      authority.revokeDevice(message.deviceId);
      reply(message.id, { ok: true });
      return;
    }
    if (message.type === 'computer.revokeSession') {
      authority.revokeSession(message.appSessionId);
      reply(message.id, { ok: true });
      return;
    }
    if (message.type === 'computer.revokeAll') {
      authority.revokeAll();
      reply(message.id, { ok: true });
      return;
    }
    const value = message.command;
    if (
      !value ||
      typeof value !== 'object' ||
      !('type' in value) ||
      (value.type !== 'approval.respond' && value.type !== 'question.respond')
    ) {
      reply(message.id, { error: 'Invalid interaction.' });
      return;
    }
    try {
      assertValidInteractionResponse(value);
      if (!('appSessionId' in value) || value.appSessionId !== message.appSessionId) {
        throw new Error('Session mismatch.');
      }
      const command = value as InteractionCommand;
      let outcome: Result = 'rejected';
      const remote = remoteInteraction(
        message.appSessionId,
        message.cwd,
        () => {
          if (!channel.connected) throw new Error('Remote authority disconnected.');
          authority.requireCurrent(message.deviceId, message.appSessionId, message.generation);
        },
        (result) => {
          outcome = result;
        },
      );
      void handle(command, remote).then(
        () => {
          reply(message.id, { outcome });
        },
        () => {
          reply(message.id, { error: 'Decision unavailable.' });
        },
      );
    } catch {
      reply(message.id, { error: 'Invalid interaction.' });
    }
  });
  channel.on('disconnect', () => {
    authority.disconnect();
  });
}
