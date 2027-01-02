import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RemoteWorktreeCreateResult } from '../../../packages/remote/src/computerA4.js';

type WorktreeRequest =
  | { status: 'new' | 'pending' | 'conflict' }
  | { status: 'completed'; result: RemoteWorktreeCreateResult };

/** Durable intent precedes Git. An interrupted intent is never executed again blindly. */
export function createComputerWorktreeRequests(filePath = ':memory:') {
  if (filePath !== ':memory:') mkdirSync(dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
  db.exec(`CREATE TABLE IF NOT EXISTS remote_worktree_requests (
    device_id TEXT NOT NULL, client_request_id TEXT NOT NULL,
    project_path TEXT NOT NULL, request_content TEXT NOT NULL,
    result TEXT, PRIMARY KEY (device_id, client_request_id)
  )`);
  const select = db.prepare(
    'SELECT project_path, request_content, result FROM remote_worktree_requests WHERE device_id = ? AND client_request_id = ?',
  );
  const insert = db.prepare(
    'INSERT INTO remote_worktree_requests (device_id, client_request_id, project_path, request_content) VALUES (?, ?, ?, ?)',
  );
  const complete = db.prepare(
    'UPDATE remote_worktree_requests SET result = ? WHERE device_id = ? AND client_request_id = ? AND result IS NULL',
  );

  function begin(
    deviceId: string,
    requestId: string,
    projectPath: string,
    content: string,
  ): WorktreeRequest {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = select.get(deviceId, requestId);
      if (!row) {
        insert.run(deviceId, requestId, projectPath, content);
        db.exec('COMMIT');
        return { status: 'new' };
      }
      db.exec('COMMIT');
      if (row.project_path !== projectPath || row.request_content !== content)
        return { status: 'conflict' };
      if (typeof row.result !== 'string') return { status: 'pending' };
      let value: unknown;
      try {
        value = JSON.parse(row.result);
      } catch {
        return { status: 'pending' };
      }
      if (
        !value ||
        typeof value !== 'object' ||
        !('projectPath' in value) ||
        !('worktreePath' in value) ||
        typeof value.projectPath !== 'string' ||
        value.projectPath !== projectPath ||
        typeof value.worktreePath !== 'string' ||
        ('branch' in value && value.branch !== undefined && typeof value.branch !== 'string')
      ) {
        return { status: 'pending' };
      }
      return {
        status: 'completed',
        result: {
          projectPath: value.projectPath,
          worktreePath: value.worktreePath,
          ...('branch' in value && typeof value.branch === 'string'
            ? { branch: value.branch }
            : {}),
        },
      };
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* The transaction may already be closed. */
      }
      throw error;
    }
  }

  return {
    begin,
    complete(deviceId: string, requestId: string, result: RemoteWorktreeCreateResult): void {
      const changed = complete.run(JSON.stringify(result), deviceId, requestId).changes;
      if (Number(changed) !== 1) throw new Error('Worktree request could not be completed.');
    },
    close: () => db.close(),
  };
}
