import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import type { FirstMateMigrationOutcome, ProjectEvent } from '@droidex/protocol';
import { firstMateMigrationOutcomeSchema } from '@droidex/protocol/wire';

import { writeFileAtomically } from './atomicWrite.js';

export type ProjectBridgeReply = Exclude<ProjectEvent, { type: 'projects.snapshot' }>;

/** Minimal persisted receipt: stores only status/ids/version, never project goals or file plaintext. */
export interface PersistedLedgerReceipt {
  type: ProjectBridgeReply['type'];
  ok: boolean;
  error?: string;
  projectId?: string;
  path?: string;
  version?: string;
  migration?: FirstMateMigrationOutcome;
}

interface LedgerRecord {
  requestId: string;
  commandHash: string;
  projectId?: string;
  receipt: PersistedLedgerReceipt;
  settledAt: number;
}

interface LedgerFileV2 {
  version: 2;
  entries: LedgerRecord[];
}

const DEFAULT_MAX_PERSISTED_ENTRIES = 4_096;

function hashProjectCommand(serializedCommand: string): string {
  return createHash('sha256').update(serializedCommand).digest('hex');
}

function extractMinimalReceipt(
  reply: ProjectBridgeReply,
  projectId?: string,
): PersistedLedgerReceipt {
  if (!reply.ok) {
    return {
      type: reply.type,
      ok: false,
      error: reply.error,
      ...(projectId ? { projectId } : {}),
    };
  }
  switch (reply.type) {
    case 'project.result': {
      const id = reply.project?.id ?? projectId;
      return {
        type: 'project.result',
        ok: true,
        ...(id ? { projectId: id } : {}),
      };
    }
    case 'project.file.result':
      return {
        type: 'project.file.result',
        ok: true,
        ...(projectId ? { projectId } : {}),
        path: reply.path,
        version: reply.version,
      };
    case 'project.memory_migration.result':
      return {
        type: reply.type,
        ok: true,
        migration: reply.outcome,
        ...(projectId ? { projectId } : {}),
      };
    default:
      return {
        type: reply.type,
        ok: true,
        ...(projectId ? { projectId } : {}),
      };
  }
}

export function hydrateMigrationReceipt(
  receipt: PersistedLedgerReceipt,
  requestId: string,
): ProjectBridgeReply | undefined {
  const type = 'project.memory_migration.result';
  if (receipt.type !== type || !receipt.ok) return undefined;
  return receipt.migration
    ? { type, requestId, ok: true, outcome: receipt.migration }
    : {
        type,
        requestId,
        ok: false,
        error: 'The migration receipt is unavailable. Refresh Project Memory.',
      };
}

function defaultHydrateReceipt(
  receipt: PersistedLedgerReceipt,
  requestId: string,
): ProjectBridgeReply {
  if (!receipt.ok) {
    return {
      type: receipt.type,
      requestId,
      ok: false,
      error: receipt.error ?? 'Projects command failed.',
    };
  }
  const migration = hydrateMigrationReceipt(receipt, requestId);
  if (migration) return migration;
  if (receipt.type === 'project.file.result') {
    return {
      type: 'project.file.result',
      requestId,
      ok: true,
      path: receipt.path ?? '',
      content: '',
      version: receipt.version ?? '',
    };
  }
  return {
    type: 'project.result',
    requestId,
    ok: true,
  };
}

function parseReceipt(value: unknown): PersistedLedgerReceipt | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.type !== 'string' || typeof candidate.ok !== 'boolean') return undefined;
  const migration = firstMateMigrationOutcomeSchema.safeParse(candidate.migration);
  return {
    type: candidate.type as ProjectBridgeReply['type'],
    ok: candidate.ok,
    ...(typeof candidate.error === 'string' ? { error: candidate.error } : {}),
    ...(typeof candidate.projectId === 'string' ? { projectId: candidate.projectId } : {}),
    ...(typeof candidate.path === 'string' ? { path: candidate.path } : {}),
    ...(typeof candidate.version === 'string' ? { version: candidate.version } : {}),
    ...(migration.success ? { migration: migration.data } : {}),
  };
}

function parseLedgerEntry(value: unknown): LedgerRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.requestId !== 'string' ||
    typeof candidate.commandHash !== 'string' ||
    typeof candidate.settledAt !== 'number'
  ) {
    return undefined;
  }
  const projectId = typeof candidate.projectId === 'string' ? candidate.projectId : undefined;
  const v2Receipt = parseReceipt(candidate.receipt);
  if (v2Receipt) {
    return {
      requestId: candidate.requestId,
      commandHash: candidate.commandHash,
      ...(projectId ? { projectId } : {}),
      receipt: v2Receipt,
      settledAt: candidate.settledAt,
    };
  }
  // Backward-compatible read of v1 ledger entries, stripping plaintext payloads into minimal receipts.
  if (candidate.reply && typeof candidate.reply === 'object') {
    const legacyReply = candidate.reply as ProjectBridgeReply;
    const legacyReceipt = extractMinimalReceipt(legacyReply, projectId);
    return {
      requestId: candidate.requestId,
      commandHash: candidate.commandHash,
      ...((projectId ?? legacyReceipt.projectId)
        ? { projectId: projectId ?? legacyReceipt.projectId }
        : {}),
      receipt: legacyReceipt,
      settledAt: candidate.settledAt,
    };
  }
  return undefined;
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/**
 * Persistent idempotency ledger for Project bridge commands.
 * Stores only SHA-256 request hashes and minimal receipts (never project goals or file plaintext),
 * propagates write failures instead of ignoring them, checks read/write cross-class requestId
 * collisions, and purges deleted-project entries on `project.delete`.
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
    const filePath = this.filePath;
    this.loading ??= readFile(filePath, 'utf8')
      .then((raw) => {
        const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown };
        if ((parsed.version === 1 || parsed.version === 2) && Array.isArray(parsed.entries)) {
          for (const rawEntry of parsed.entries) {
            const entry = parseLedgerEntry(rawEntry);
            if (entry) this.settled.set(entry.requestId, entry);
          }
        }
      })
      .catch((error: unknown) => {
        if (!isEnoent(error)) {
          console.error(`Failed to read project request ledger ${filePath}:`, error);
        }
      })
      .finally(() => {
        this.loaded = true;
      });
    await this.loading;
  }

  private persist(): Promise<void> {
    if (!this.filePath) return Promise.resolve();
    const target = this.filePath;
    const entries = [...this.settled.values()].slice(-this.maxEntries);
    const payload: LedgerFileV2 = { version: 2, entries };
    const run = this.writing
      .catch(() => undefined)
      .then(() => writeFileAtomically(target, JSON.stringify(payload)));
    this.writing = run;
    return run;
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

  /** Removes all cached write receipts belonging to a deleted Project. */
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
    hydrateReply?: (
      receipt: PersistedLedgerReceipt,
      requestId: string,
    ) => Promise<ProjectBridgeReply>,
  ): Promise<
    { conflict: true } | { conflict: false; reply: ProjectBridgeReply; replayed: boolean }
  > {
    await this.ensureLoaded();
    const commandHash = hashProjectCommand(serializedCommand);

    const priorRead = this.readHashes.get(requestId);
    if (priorRead !== undefined && priorRead !== commandHash) return { conflict: true };

    const existing = this.settled.get(requestId);
    if (existing) {
      if (existing.commandHash !== commandHash) return { conflict: true };
      const reply = hydrateReply
        ? await hydrateReply(existing.receipt, requestId)
        : defaultHydrateReceipt(existing.receipt, requestId);
      return { conflict: false, reply, replayed: true };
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
      const receipt = extractMinimalReceipt(reply, projectId);
      const inferredProjectId = projectId ?? receipt.projectId;
      this.settled.set(requestId, {
        requestId,
        commandHash,
        ...(inferredProjectId ? { projectId: inferredProjectId } : {}),
        receipt,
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
