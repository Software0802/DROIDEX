import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ComputerMessageDeliveryStatus } from '../../../packages/remote/src/index.js';

type LedgerMessageOrigin = 'remote' | 'host';

export interface LedgerMessageRecord {
  queueSeq: number;
  appSessionId: string;
  clientMessageId: string;
  contentHash: string;
  text: string;
  origin: LedgerMessageOrigin;
  deviceId?: string;
  status: Exclude<ComputerMessageDeliveryStatus, 'unknown'>;
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
}

type LedgerRegisterResult =
  | { outcome: 'enqueued'; record: LedgerMessageRecord }
  | { outcome: 'duplicate'; record: LedgerMessageRecord }
  | { outcome: 'conflict'; record: LedgerMessageRecord };

interface LedgerStatusResult {
  status: ComputerMessageDeliveryStatus;
  queueSeq?: number;
  contentHash?: string;
  conflict?: boolean;
  error?: string;
}

export interface ComputerMessageLedger {
  registerAndEnqueue(input: {
    appSessionId: string;
    clientMessageId: string;
    contentHash: string;
    text: string;
    origin: LedgerMessageOrigin;
    deviceId?: string;
  }): LedgerRegisterResult;
  claimNextQueued(appSessionId: string): LedgerMessageRecord | null;
  markCompleted(clientMessageId: string): LedgerMessageRecord | null;
  markFailed(clientMessageId: string, errorMessage: string): LedgerMessageRecord | null;
  markUnconfirmed(clientMessageId: string, errorMessage?: string): LedgerMessageRecord | null;
  revokeQueuedRemote(filter?: { appSessionId?: string; deviceId?: string }): string[];
  queryStatus(
    appSessionId: string,
    clientMessageId: string,
    expectedContentHash?: string,
    deviceId?: string,
  ): LedgerStatusResult;
  recoverInFlightRows(): {
    unconfirmed: LedgerMessageRecord[];
    queuedSessions: string[];
  };
  listQueuedSessions(): string[];
  listSessionMessages(appSessionId: string): LedgerMessageRecord[];
  close(): void;
}

interface RawRow {
  queue_seq: number;
  app_session_id: string;
  client_message_id: string;
  content_hash: string;
  text: string;
  origin: string;
  device_id: string | null;
  status: string;
  error_message: string | null;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  completed_at: number | null;
}

function asRawRow(value: unknown): RawRow | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.queue_seq !== 'number' ||
    typeof row.app_session_id !== 'string' ||
    typeof row.client_message_id !== 'string' ||
    typeof row.content_hash !== 'string' ||
    typeof row.text !== 'string' ||
    typeof row.origin !== 'string' ||
    typeof row.status !== 'string' ||
    typeof row.created_at !== 'number' ||
    typeof row.updated_at !== 'number'
  ) {
    return null;
  }
  return {
    queue_seq: row.queue_seq,
    app_session_id: row.app_session_id,
    client_message_id: row.client_message_id,
    content_hash: row.content_hash,
    text: row.text,
    origin: row.origin,
    device_id: typeof row.device_id === 'string' ? row.device_id : null,
    status: row.status,
    error_message: typeof row.error_message === 'string' ? row.error_message : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    started_at: typeof row.started_at === 'number' ? row.started_at : null,
    completed_at: typeof row.completed_at === 'number' ? row.completed_at : null,
  };
}

function toRecord(raw: RawRow): LedgerMessageRecord {
  const status =
    raw.status === 'queued' ||
    raw.status === 'running' ||
    raw.status === 'completed' ||
    raw.status === 'failed' ||
    raw.status === 'unconfirmed'
      ? raw.status
      : 'unconfirmed';
  const origin: LedgerMessageOrigin = raw.origin === 'host' ? 'host' : 'remote';
  return {
    queueSeq: raw.queue_seq,
    appSessionId: raw.app_session_id,
    clientMessageId: raw.client_message_id,
    contentHash: raw.content_hash,
    text: raw.text,
    origin,
    ...(raw.device_id !== null ? { deviceId: raw.device_id } : {}),
    status,
    ...(raw.error_message !== null ? { errorMessage: raw.error_message } : {}),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    ...(raw.started_at !== null ? { startedAt: raw.started_at } : {}),
    ...(raw.completed_at !== null ? { completedAt: raw.completed_at } : {}),
  };
}

/**
 * Durable SQLite message ledger and per-session FIFO execution queue for
 * Computer Remote. Recording receipt (`clientMessageId` + `contentHash`) and
 * enqueueing for execution happen inside one `BEGIN IMMEDIATE` transaction
 * with `PRAGMA synchronous = FULL`, preventing both lost queued prompts and
 * duplicate execution across disconnects and host restarts.
 */
export function createComputerMessageLedger(options: {
  filePath?: string;
  now?: () => number;
  /** Optional fault-injection seam for tests verifying atomic rollback before commit. */
  beforeRegisterCommit?: (input: { appSessionId: string; clientMessageId: string }) => void;
}): ComputerMessageLedger {
  const filePath = options.filePath ?? ':memory:';
  const clock = options.now ?? Date.now;
  if (filePath !== ':memory:') {
    mkdirSync(dirname(filePath), { recursive: true });
  }
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = DELETE;');
  db.exec('PRAGMA secure_delete = ON;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS remote_message_queue (
      queue_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      app_session_id TEXT NOT NULL,
      client_message_id TEXT NOT NULL UNIQUE,
      content_hash TEXT NOT NULL,
      text TEXT NOT NULL,
      origin TEXT NOT NULL CHECK (origin IN ('remote', 'host')),
      device_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'unconfirmed')),
      error_message TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      started_at INTEGER,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_rmq_session_status_seq
      ON remote_message_queue (app_session_id, status, queue_seq);
    UPDATE remote_message_queue
       SET text = ''
     WHERE status NOT IN ('queued', 'running') AND text <> '';
  `);

  const selectById = db.prepare(`
    SELECT queue_seq, app_session_id, client_message_id, content_hash, text, origin,
           device_id, status, error_message, created_at, updated_at, started_at, completed_at
      FROM remote_message_queue
     WHERE client_message_id = ?
  `);
  const insertQueued = db.prepare(`
    INSERT INTO remote_message_queue (
      app_session_id, client_message_id, content_hash, text, origin, device_id,
      status, error_message, created_at, updated_at, started_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'queued', NULL, ?, ?, NULL, NULL)
  `);
  const selectRunningForSession = db.prepare(`
    SELECT queue_seq
      FROM remote_message_queue
     WHERE app_session_id = ? AND status = 'running'
     LIMIT 1
  `);
  const selectNextQueuedForSession = db.prepare(`
    SELECT queue_seq, app_session_id, client_message_id, content_hash, text, origin,
           device_id, status, error_message, created_at, updated_at, started_at, completed_at
      FROM remote_message_queue
     WHERE app_session_id = ? AND status = 'queued'
     ORDER BY queue_seq ASC
     LIMIT 1
  `);
  const updateToRunning = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'running', started_at = ?, updated_at = ?, error_message = NULL
     WHERE queue_seq = ? AND status = 'queued'
  `);
  const updateToCompleted = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'completed', completed_at = ?, updated_at = ?, error_message = NULL, text = ''
     WHERE client_message_id = ?
  `);
  const updateToFailed = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'failed', completed_at = ?, updated_at = ?, error_message = ?, text = ''
     WHERE client_message_id = ?
  `);
  const updateToUnconfirmed = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'unconfirmed', updated_at = ?, error_message = ?, text = ''
     WHERE client_message_id = ?
  `);
  const revokeQueuedRemote = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'failed', completed_at = ?, updated_at = ?, text = '',
           error_message = 'Remote access was revoked before sending.'
     WHERE status = 'queued' AND origin = 'remote'
       AND (? IS NULL OR app_session_id = ?)
       AND (? IS NULL OR device_id = ?)
    RETURNING client_message_id
  `);
  const selectAllRunning = db.prepare(`
    SELECT queue_seq, app_session_id, client_message_id, content_hash, text, origin,
           device_id, status, error_message, created_at, updated_at, started_at, completed_at
      FROM remote_message_queue
     WHERE status = 'running'
     ORDER BY queue_seq ASC
  `);
  const selectQueuedSessions = db.prepare(`
    SELECT app_session_id
      FROM remote_message_queue
     WHERE status = 'queued'
     GROUP BY app_session_id
     ORDER BY MIN(queue_seq) ASC
  `);
  const selectBySession = db.prepare(`
    SELECT queue_seq, app_session_id, client_message_id, content_hash, text, origin,
           device_id, status, error_message, created_at, updated_at, started_at, completed_at
      FROM remote_message_queue
     WHERE app_session_id = ?
     ORDER BY queue_seq ASC
  `);

  let closed = false;

  function inTransaction<T>(fn: () => T): T {
    if (closed) throw new Error('Computer Remote message ledger is closed.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if SQLite already aborted the transaction.
      }
      throw error;
    }
  }

  return {
    registerAndEnqueue(input): LedgerRegisterResult {
      return inTransaction(() => {
        const existingRaw = asRawRow(selectById.get(input.clientMessageId));
        if (existingRaw) {
          const existing = toRecord(existingRaw);
          if (
            existing.contentHash !== input.contentHash ||
            existing.appSessionId !== input.appSessionId ||
            existing.origin !== input.origin ||
            existing.deviceId !== input.deviceId
          ) {
            return { outcome: 'conflict', record: existing };
          }
          return { outcome: 'duplicate', record: existing };
        }
        const now = clock();
        insertQueued.run(
          input.appSessionId,
          input.clientMessageId,
          input.contentHash,
          input.text,
          input.origin,
          input.deviceId ?? null,
          now,
          now,
        );
        options.beforeRegisterCommit?.({
          appSessionId: input.appSessionId,
          clientMessageId: input.clientMessageId,
        });
        const insertedRaw = asRawRow(selectById.get(input.clientMessageId));
        if (!insertedRaw) {
          throw new Error('Failed to persist queued remote message.');
        }
        return { outcome: 'enqueued', record: toRecord(insertedRaw) };
      });
    },

    claimNextQueued(appSessionId: string): LedgerMessageRecord | null {
      return inTransaction(() => {
        if (selectRunningForSession.get(appSessionId)) return null;
        const candidate = asRawRow(selectNextQueuedForSession.get(appSessionId));
        if (!candidate) return null;
        const now = clock();
        updateToRunning.run(now, now, candidate.queue_seq);
        const updated = asRawRow(selectById.get(candidate.client_message_id));
        return updated ? toRecord(updated) : null;
      });
    },

    markCompleted(clientMessageId: string): LedgerMessageRecord | null {
      if (closed) return null;
      return inTransaction(() => {
        const now = clock();
        updateToCompleted.run(now, now, clientMessageId);
        const updated = asRawRow(selectById.get(clientMessageId));
        return updated ? toRecord(updated) : null;
      });
    },

    markFailed(clientMessageId: string, errorMessage: string): LedgerMessageRecord | null {
      if (closed) return null;
      return inTransaction(() => {
        const now = clock();
        updateToFailed.run(now, now, errorMessage, clientMessageId);
        const updated = asRawRow(selectById.get(clientMessageId));
        return updated ? toRecord(updated) : null;
      });
    },

    markUnconfirmed(clientMessageId: string, errorMessage?: string): LedgerMessageRecord | null {
      if (closed) return null;
      return inTransaction(() => {
        const now = clock();
        updateToUnconfirmed.run(
          now,
          errorMessage ?? 'Host restarted before confirming execution.',
          clientMessageId,
        );
        const updated = asRawRow(selectById.get(clientMessageId));
        return updated ? toRecord(updated) : null;
      });
    },

    queryStatus(
      appSessionId: string,
      clientMessageId: string,
      expectedContentHash?: string,
      deviceId?: string,
    ): LedgerStatusResult {
      if (closed) throw new Error('Computer Remote message ledger is closed.');
      const existingRaw = asRawRow(selectById.get(clientMessageId));
      if (!existingRaw) {
        return { status: 'unknown' };
      }
      const existing = toRecord(existingRaw);
      if (deviceId !== undefined && (existing.deviceId !== deviceId || existing.appSessionId !== appSessionId)) {
        return { status: 'unknown' };
      }
      if (
        existing.appSessionId !== appSessionId ||
        (expectedContentHash !== undefined && existing.contentHash !== expectedContentHash)
      ) {
        return {
          status: existing.status,
          queueSeq: existing.queueSeq,
          contentHash: existing.contentHash,
          conflict: true,
          error: 'Message ID was already registered with different content.',
        };
      }
      return {
        status: existing.status,
        queueSeq: existing.queueSeq,
        contentHash: existing.contentHash,
        ...(existing.errorMessage ? { error: existing.errorMessage } : {}),
      };
    },

    revokeQueuedRemote(filter = {}): string[] {
      const { appSessionId = null, deviceId = null } = filter;
      const now = clock();
      return revokeQueuedRemote
        .all(now, now, appSessionId, appSessionId, deviceId, deviceId)
        .flatMap(({ client_message_id }) => typeof client_message_id === 'string' ? [client_message_id] : []);
    },

    recoverInFlightRows(): { unconfirmed: LedgerMessageRecord[]; queuedSessions: string[] } {
      return inTransaction(() => {
        const now = clock();
        const staleRunning = selectAllRunning.all().map(asRawRow).filter(Boolean) as RawRow[];
        const unconfirmed: LedgerMessageRecord[] = [];
        for (const row of staleRunning) {
          updateToUnconfirmed.run(
            now,
            'Host restarted before confirming execution.',
            row.client_message_id,
          );
          const updated = asRawRow(selectById.get(row.client_message_id));
          if (updated) unconfirmed.push(toRecord(updated));
        }
        const queuedSessions = selectQueuedSessions
          .all()
          .map((row) => (typeof row.app_session_id === 'string' ? row.app_session_id : null))
          .filter((id): id is string => id !== null);
        return { unconfirmed, queuedSessions };
      });
    },

    listQueuedSessions(): string[] {
      if (closed) return [];
      return selectQueuedSessions
        .all()
        .map((row) => (typeof row.app_session_id === 'string' ? row.app_session_id : null))
        .filter((id): id is string => id !== null);
    },

    listSessionMessages(appSessionId: string): LedgerMessageRecord[] {
      if (closed) return [];
      return selectBySession
        .all(appSessionId)
        .map(asRawRow)
        .filter((row): row is RawRow => row !== null)
        .map(toRecord);
    },

    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
