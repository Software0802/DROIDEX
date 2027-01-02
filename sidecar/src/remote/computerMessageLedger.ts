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
  payloadKind: 'text' | 'attachments-v1';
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
    payloadKind?: 'text' | 'attachments-v1';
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
  recoverInterrupted(): void;
  listQueuedSessions(): string[];
  close(): void;
}

interface RawRow {
  queue_seq: number;
  app_session_id: string;
  client_message_id: string;
  content_hash: string;
  text: string;
  payload_kind: string;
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
    payload_kind: row.payload_kind === 'attachments-v1' ? 'attachments-v1' : 'text',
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
    payloadKind: raw.payload_kind === 'attachments-v1' ? 'attachments-v1' : 'text',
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
    CREATE TABLE IF NOT EXISTS remote_message_attachments_v1 (
      client_message_id TEXT PRIMARY KEY,
      sealed_payload TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'unconfirmed'))
    );
    UPDATE remote_message_queue
       SET text = ''
     WHERE status NOT IN ('queued', 'running') AND text <> '';
  `);

  const selectById = db.prepare(`
    SELECT q.queue_seq, q.app_session_id, q.client_message_id, q.content_hash,
           COALESCE(a.sealed_payload, q.text) AS text, q.origin, q.device_id,
           COALESCE(a.status, q.status) AS status, q.error_message, q.created_at,
           q.updated_at, q.started_at, q.completed_at,
           CASE WHEN a.client_message_id IS NULL THEN 'text' ELSE 'attachments-v1' END AS payload_kind
      FROM remote_message_queue q LEFT JOIN remote_message_attachments_v1 a ON a.client_message_id = q.client_message_id
     WHERE q.client_message_id = ?
  `);
  const insertQueued = db.prepare(`
    INSERT INTO remote_message_queue (
      app_session_id, client_message_id, content_hash, text, origin, device_id,
      status, error_message, created_at, updated_at, started_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)
  `);
  const insertAttachment = db.prepare(`INSERT INTO remote_message_attachments_v1 (client_message_id, sealed_payload, status) VALUES (?, ?, 'queued')`);
  const selectRunningForSession = db.prepare(`
    SELECT q.queue_seq FROM remote_message_queue q LEFT JOIN remote_message_attachments_v1 a ON a.client_message_id = q.client_message_id
     WHERE q.app_session_id = ? AND COALESCE(a.status, q.status) = 'running'
     LIMIT 1
  `);
  const selectNextQueuedForSession = db.prepare(`
    SELECT q.queue_seq, q.app_session_id, q.client_message_id, q.content_hash,
           COALESCE(a.sealed_payload, q.text) AS text, q.origin, q.device_id,
           COALESCE(a.status, q.status) AS status, q.error_message, q.created_at,
           q.updated_at, q.started_at, q.completed_at,
           CASE WHEN a.client_message_id IS NULL THEN 'text' ELSE 'attachments-v1' END AS payload_kind
      FROM remote_message_queue q LEFT JOIN remote_message_attachments_v1 a ON a.client_message_id = q.client_message_id
     WHERE q.app_session_id = ? AND COALESCE(a.status, q.status) = 'queued'
     ORDER BY q.queue_seq ASC
     LIMIT 1
  `);
  const updateToRunning = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'running', started_at = ?, updated_at = ?, error_message = NULL
     WHERE queue_seq = ? AND status = 'queued'
  `);
  const updateAttachmentRunning = db.prepare(`UPDATE remote_message_attachments_v1 SET status = 'running' WHERE client_message_id = ? AND status = 'queued'`);
  const updateAttachmentStartMetadata = db.prepare(`UPDATE remote_message_queue SET started_at = ?, updated_at = ?, error_message = NULL WHERE client_message_id = ?`);
  const updateAttachmentTerminal = db.prepare(`UPDATE remote_message_attachments_v1 SET status = ?, sealed_payload = '' WHERE client_message_id = ?`);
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
  const selectQueuedAttachments = db.prepare(`
    SELECT q.client_message_id FROM remote_message_queue q JOIN remote_message_attachments_v1 a ON a.client_message_id = q.client_message_id
     WHERE a.status = 'queued' AND q.origin = 'remote' AND (? IS NULL OR q.app_session_id = ?) AND (? IS NULL OR q.device_id = ?)
  `);
  const recoverRunning = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'unconfirmed', updated_at = ?, text = '',
           error_message = 'The host restarted before confirming this message.'
     WHERE status = 'running'
  `);
  const recoverAttachmentRunning = db.prepare(`UPDATE remote_message_attachments_v1 SET status = 'unconfirmed', sealed_payload = '' WHERE status = 'running'`);
  const recoverAttachmentMarkers = db.prepare(`UPDATE remote_message_queue SET updated_at = ?, error_message = 'The host restarted before confirming this message.' WHERE client_message_id IN (SELECT client_message_id FROM remote_message_attachments_v1 WHERE status = 'running')`);
  // The composer on this computer still holds what its user typed.
  const recoverHostQueued = db.prepare(`
    UPDATE remote_message_queue
       SET status = 'failed', updated_at = ?, text = '',
           error_message = 'DROIDEX restarted before sending this message.'
     WHERE status = 'queued' AND origin = 'host'
  `);
  const selectQueuedSessions = db.prepare(`
    SELECT q.app_session_id FROM remote_message_queue q LEFT JOIN remote_message_attachments_v1 a ON a.client_message_id = q.client_message_id
     WHERE COALESCE(a.status, q.status) = 'queued'
     GROUP BY q.app_session_id
     ORDER BY MIN(q.queue_seq) ASC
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
            existing.deviceId !== input.deviceId ||
            existing.payloadKind !== (input.payloadKind ?? 'text')
          ) {
            return { outcome: 'conflict', record: existing };
          }
          return { outcome: 'duplicate', record: existing };
        }
        const now = clock();
        const isAttachment = input.payloadKind === 'attachments-v1';
        insertQueued.run(
          input.appSessionId,
          input.clientMessageId,
          input.contentHash,
          isAttachment ? '' : input.text,
          input.origin,
          input.deviceId ?? null,
          isAttachment ? 'unconfirmed' : 'queued',
          now,
          now,
        );
        if (isAttachment) insertAttachment.run(input.clientMessageId, input.text);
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
        if (candidate.payload_kind === 'attachments-v1') {
          updateAttachmentRunning.run(candidate.client_message_id);
          updateAttachmentStartMetadata.run(now, now, candidate.client_message_id);
        } else updateToRunning.run(now, now, candidate.queue_seq);
        const updated = asRawRow(selectById.get(candidate.client_message_id));
        return updated ? toRecord(updated) : null;
      });
    },

    markCompleted(clientMessageId: string): LedgerMessageRecord | null {
      if (closed) return null;
      return inTransaction(() => {
        const now = clock();
        updateToCompleted.run(now, now, clientMessageId);
        updateAttachmentTerminal.run('completed', clientMessageId);
        const updated = asRawRow(selectById.get(clientMessageId));
        return updated ? toRecord(updated) : null;
      });
    },

    markFailed(clientMessageId: string, errorMessage: string): LedgerMessageRecord | null {
      if (closed) return null;
      return inTransaction(() => {
        const now = clock();
        updateToFailed.run(now, now, errorMessage, clientMessageId);
        updateAttachmentTerminal.run('failed', clientMessageId);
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
        updateAttachmentTerminal.run('unconfirmed', clientMessageId);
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
      if (
        deviceId !== undefined &&
        (existing.deviceId !== deviceId || existing.appSessionId !== appSessionId)
      ) {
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
      return inTransaction(() => {
        const { appSessionId = null, deviceId = null } = filter;
        const now = clock();
        const attachments = selectQueuedAttachments.all(appSessionId, appSessionId, deviceId, deviceId).flatMap(({ client_message_id }) => typeof client_message_id === 'string' ? [client_message_id] : []);
        const text = revokeQueuedRemote.all(now, now, appSessionId, appSessionId, deviceId, deviceId).flatMap(({ client_message_id }) => typeof client_message_id === 'string' ? [client_message_id] : []);
        for (const id of attachments) {
          updateToFailed.run(now, now, 'Remote access was revoked before sending.', id);
          updateAttachmentTerminal.run('failed', id);
        }
        return [...text, ...attachments];
      });
    },

    recoverInterrupted(): void {
      inTransaction(() => {
        const now = clock();
        recoverRunning.run(now);
        recoverAttachmentMarkers.run(now);
        recoverAttachmentRunning.run();
        recoverHostQueued.run(now);
      });
    },

    listQueuedSessions(): string[] {
      if (closed) return [];
      return selectQueuedSessions
        .all()
        .map((row) => (typeof row.app_session_id === 'string' ? row.app_session_id : null))
        .filter((id): id is string => id !== null);
    },

    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
