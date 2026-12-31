import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { ProjectEvent } from '@droidex/protocol';

import { writeFileAtomically } from './atomicWrite.js';

export type ProjectBridgeReply = Exclude<ProjectEvent, { type: 'projects.snapshot' }>;

interface LedgerRecord {
  requestId: string;
  commandHash: string;
  reply: ProjectBridgeReply;
  settledAt: number;
}

interface LedgerFile {
  version: 1;
  entries: LedgerRecord[];
}

const DEFAULT_MAX_PERSISTED_ENTRIES = 4_096;

export function hashProjectCommand(serializedCommand: string): string {
  return createHash('sha256').update(serializedCommand).digest('hex');
}

/**
 * Persistent idempotency ledger for Project bridge commands.
 * Survives >128 requests and sidecar restarts so a resent requestId with identical
 * arguments returns the first reply without re-executing side effects, while a
 * reused requestId with different arguments is refused.
 */
export class ProjectRequestLedger {
  private loaded = false;
  private loading?: Promise<void>;
  private writing: Promise<void> = Promise.resolve();
  private readonly settled = new Map<string, LedgerRecord>();
  private readonly inflight = new Map<
    string,
    { commandHash: string; reply: Promise<ProjectBridgeReply> }
  >();

  constructor(
    private readonly filePath: string | undefined,
    private readonly maxEntries = DEFAULT_MAX_PERSISTED_ENTRIES,
  ) {}

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.filePath) {
      this.loaded = true;
      return;
    }
    this.loading ??= readFile(this.filePath, 'utf8')
      .then((raw) => {
        const parsed = JSON.parse(raw) as Partial<LedgerFile>;
        if (parsed.version === 1 && Array.isArray(parsed.entries)) {
          for (const entry of parsed.entries) {
            if (
              entry &&
              typeof entry.requestId === 'string' &&
              typeof entry.commandHash === 'string' &&
              entry.reply &&
              typeof entry.reply === 'object'
            ) {
              this.settled.set(entry.requestId, entry);
            }
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.loaded = true;
      });
    await this.loading;
  }

  private persist(): Promise<void> {
    if (!this.filePath) return Promise.resolve();
    const target = this.filePath;
    const entries = [...this.settled.values()].slice(-this.maxEntries);
    const payload: LedgerFile = { version: 1, entries };
    const next = this.writing.then(() =>
      writeFileAtomically(target, JSON.stringify(payload, null, 2)).catch(() => undefined),
    );
    this.writing = next;
    return next;
  }

  async resolve(
    requestId: string,
    serializedCommand: string,
    execute: () => Promise<ProjectBridgeReply>,
  ): Promise<{ conflict: true } | { conflict: false; reply: ProjectBridgeReply; replayed: boolean }> {
    await this.ensureLoaded();
    const commandHash = hashProjectCommand(serializedCommand);

    const existing = this.settled.get(requestId);
    if (existing) {
      if (existing.commandHash !== commandHash) return { conflict: true };
      return { conflict: false, reply: existing.reply, replayed: true };
    }

    const active = this.inflight.get(requestId);
    if (active) {
      if (active.commandHash !== commandHash) return { conflict: true };
      return { conflict: false, reply: await active.reply, replayed: true };
    }

    const replyPromise = execute();
    this.inflight.set(requestId, { commandHash, reply: replyPromise });
    try {
      const reply = await replyPromise;
      this.settled.set(requestId, {
        requestId,
        commandHash,
        reply,
        settledAt: Date.now(),
      });
      while (this.settled.size > this.maxEntries) {
        const oldestKey = this.settled.keys().next().value;
        if (oldestKey === undefined) break;
        this.settled.delete(oldestKey);
      }
      await this.persist();
      return { conflict: false, reply, replayed: false };
    } finally {
      this.inflight.delete(requestId);
    }
  }
}
