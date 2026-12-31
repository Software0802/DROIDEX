import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { ProjectEvent } from '@droidex/protocol';

import { writeFileAtomically } from './atomicWrite.js';

export type ProjectBridgeReply = Exclude<ProjectEvent, { type: 'projects.snapshot' }>;

interface LedgerRecord {
  requestId: string;
  commandHash: string;
  projectId?: string;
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

function isLedgerRecord(value: unknown): value is LedgerRecord {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.requestId === 'string' &&
    typeof candidate.commandHash === 'string' &&
    typeof candidate.settledAt === 'number' &&
    candidate.reply !== null &&
    typeof candidate.reply === 'object'
  );
}

/**
 * Persistent idempotency ledger for Project bridge commands.
 * Survives >128 requests and sidecar restarts, checks read/write cross-class
 * requestId collisions, and purges deleted-project entries on `project.delete`.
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
  private readonly readHashes = new Map<string, string>();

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
        const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown };
        if (parsed.version === 1 && Array.isArray(parsed.entries)) {
          for (const entry of parsed.entries) {
            if (isLedgerRecord(entry)) {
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

  /**
   * Validates read-only command requestId uniqueness across BOTH read and write spaces
   * without caching the response (so revoked/deleted items are never replayed from cache).
   */
  async registerReadRequest(requestId: string, serializedCommand: string): Promise<boolean> {
    await this.ensureLoaded();
    const commandHash = hashProjectCommand(serializedCommand);
    const settledWrite = this.settled.get(requestId);
    if (settledWrite && settledWrite.commandHash !== commandHash) return false;
    const activeWrite = this.inflight.get(requestId);
    if (activeWrite && activeWrite.commandHash !== commandHash) return false;
    const priorRead = this.readHashes.get(requestId);
    if (priorRead !== undefined && priorRead !== commandHash) return false;
    this.readHashes.set(requestId, commandHash);
    if (this.readHashes.size > this.maxEntries) {
      const oldest = this.readHashes.keys().next().value;
      if (oldest !== undefined) this.readHashes.delete(oldest);
    }
    return true;
  }

  /** Removes all cached write replies belonging to a deleted Project so plaintext content cannot leak via replay. */
  async purgeProject(projectId: string): Promise<void> {
    await this.ensureLoaded();
    let removed = false;
    for (const [key, entry] of this.settled) {
      if (entry.projectId === projectId) {
        this.settled.delete(key);
        removed = true;
      }
    }
    if (removed) await this.persist();
  }

  async resolve(
    requestId: string,
    serializedCommand: string,
    execute: () => Promise<ProjectBridgeReply>,
    projectId?: string,
  ): Promise<{ conflict: true } | { conflict: false; reply: ProjectBridgeReply; replayed: boolean }> {
    await this.ensureLoaded();
    const commandHash = hashProjectCommand(serializedCommand);

    const priorRead = this.readHashes.get(requestId);
    if (priorRead !== undefined && priorRead !== commandHash) return { conflict: true };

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
      const inferredProjectId =
        projectId ??
        (reply.type === 'project.result' && reply.ok && reply.project ? reply.project.id : undefined);
      this.settled.set(requestId, {
        requestId,
        commandHash,
        ...(inferredProjectId ? { projectId: inferredProjectId } : {}),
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
