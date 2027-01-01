const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');
const { LibraryDatabase } = require('../../sidecar/src/library/libraryDatabase.ts');
const { check, checkText, digest, exists, hashFile, path, read, sha, within, writeJson } = require('./files.cjs');
const { rebind } = require('./paths.cjs');

// This is the one layout list for inputs backed by shared stores. Add a scoped
// reader here if Project memory moves into its own home directory.
const STORES = {
  library: 'profile/library/library.db',
  index: 'history/session-index.sqlite',
  search: 'history/session-search.sqlite',
  attachments: 'profile/chat-attachments/attachments.json',
};

function sourceDatabase(root, name, expected) {
  check(typeof expected === 'string', 'Missing frozen database checksum');
  const file = within(root, name);
  const clean = () => !exists(file + '-wal')?.size && !exists(file + '-journal')?.size;
  check(clean(), 'Checkpoint the snapshot database before packing');
  check(hashFile(file) === expected, 'Frozen database hash mismatch');
  const uri = pathToFileURL(file);
  uri.searchParams.set('immutable', '1');
  const db = new DatabaseSync(uri.href, { readOnly: true, enableDoubleQuotedStringLiterals: false });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', 'Corrupt snapshot database');
    return { db, close() {
      db.close();
      check(hashFile(file) === expected && clean(), 'Database changed during the pack');
    } };
  } catch (error) {
    db.close();
    throw error;
  }
}

const insertRows = (db, table, rows) => {
  const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => r.name));
  for (const row of rows) {
    checkText(JSON.stringify(row));
    const keys = Object.keys(row).filter((key) => columns.has(key));
    check(keys.length > 0, 'Unsupported Library schema');
    db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
      .run(...keys.map((key) => row[key]));
  }
};

function assertIds(rows, expected, label) {
  check(
    JSON.stringify(rows.map(({ id }) => id).sort()) === JSON.stringify([...expected].sort()),
    `Selected ${label} do not match the reviewed inventory`,
  );
}

function migrateLibrary(source, target, spec, sessions, files, move, objects) {
  const { projectId, library } = spec;
  if (!library) return [];
  const from = sourceDatabase(source, STORES.library, library.sha256);
  const canvasIds = new Set();
  try {
    const db = from.db;
    const artifactColumns = db.prepare("SELECT name FROM pragma_table_info('artifacts')").all();
    const botFilter = artifactColumns.some(({ name }) => name === 'bot_id') ? ' AND bot_id IS NULL' : '';
    const artifacts = db.prepare(`SELECT * FROM artifacts WHERE project_id = ?${botFilter}`).all(projectId);
    assertIds(artifacts, library.artifacts, 'Project artifacts');
    const memories = db.prepare('SELECT * FROM memories WHERE project_id = ? AND personal = 0').all(projectId);
    for (const workspace of library.workspaceKeys ?? []) {
      check(Object.hasOwn(spec.workspaces, workspace), 'Workspace memory must have an explicit workspace mapping');
      memories.push(...db.prepare(
        "SELECT * FROM memories WHERE scope = 'workspace' AND project_id IS NULL AND personal = 0 AND workspace_key = ?",
      ).all(workspace));
    }
    assertIds(memories, library.memories, 'Project and workspace memories');
    const output = new LibraryDatabase(path.join(target, 'library', 'library.db'));
    try {
      output.transaction(() => {
        for (const artifact of artifacts) {
          const id = artifact.id;
          const versions = db.prepare('SELECT * FROM artifact_versions WHERE artifact_id = ?').all(id);
          check(
            versions.length === artifact.version_count && versions.some((v) => v.version === artifact.current_version),
            'Library artifact version inventory is incomplete',
          );
          for (const row of [artifact, ...versions]) {
            if (row.content_hash) {
              const extensions = [row.ext, artifact.ext, ''].filter((ext) => typeof ext === 'string');
              const names = extensions.map((ext) => `library/objects/${row.content_hash}${ext}`);
              const name = names.find((candidate) => files.has(candidate));
              check(name && files.get(name) === row.content_hash, 'Missing or damaged Library object reference');
              objects.add(name);
            }
            for (const key of ['design_link_json', 'change_link_json']) {
              if (!row[key]) continue;
              const value = rebind(JSON.parse(row[key]), move);
              if (key === 'design_link_json' && value.canvasId) canvasIds.add(value.canvasId);
              row[key] = JSON.stringify(value);
            }
            if (typeof row.source_path === 'string') row.source_path = move(row.source_path);
          }
          insertRows(output.db, 'artifacts', [artifact]);
          insertRows(output.db, 'artifact_versions', versions);
          if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'artifact_tags'").get()) {
            insertRows(output.db, 'artifact_tags',
              db.prepare('SELECT * FROM artifact_tags WHERE artifact_id = ?').all(id));
          } else {
            // The current Library backfills tags and flags when opening this older shape.
            output.db.exec("DELETE FROM library_meta WHERE key = 'artifact_index_v2'");
          }
        }
        for (const row of memories) if (row.workspace_key !== null) row.workspace_key = move(row.workspace_key);
        insertRows(output.db, 'memories', memories);
        for (const session of sessions) {
          const row = db.prepare('SELECT * FROM session_context WHERE app_session_id = ? AND project_id = ?')
            .get(session, projectId);
          if (!row) continue;
          row.outputs_dir = move(row.outputs_dir);
          row.workspace_key = move(row.workspace_key);
          insertRows(output.db, 'session_context', [row]);
        }
        check(output.db.prepare('PRAGMA foreign_key_check').all().length === 0, 'Invalid Library references');
      });
    } finally {
      output.close();
    }
  } finally {
    from.close();
  }
  return [...canvasIds];
}

function historyRows(source, history, sessions, projectCwd, move) {
  const index = sourceDatabase(source, STORES.index, history.index);
  try {
    const cache = history.search ? sourceDatabase(source, STORES.search, history.search) : undefined;
    try {
      const rows = new Map();
      for (const id of sessions) {
        const row = index.db.prepare('SELECT * FROM app_sessions WHERE app_session_id = ?').get(id);
        if (!row) continue;
        const ids = [...new Set([
          ...JSON.parse(row.compacted_from_provider_session_ids ?? '[]'),
          row.provider_session_id,
        ])];
        const segments = ids.map((providerId) => {
          const cached = cache?.db.prepare(
            'SELECT summary_json FROM session_file_cache WHERE provider_session_id = ?',
          ).get(providerId)?.summary_json;
          const summary = cached ? JSON.parse(cached).summary : undefined;
          return {
            providerId,
            ...(summary && {
              createdAt: summary.createdAt,
              updatedAt: summary.updatedAt,
              cwd: move(summary.cwd || row.cwd || projectCwd),
              title: summary.title,
            }),
          };
        });
        rows.set(id, { title: row.title, cwd: move(row.cwd || projectCwd), updatedAt: row.updated_at, segments });
      }
      return rows;
    } finally {
      cache?.close();
    }
  } finally {
    index.close();
  }
}

function rawTranscript(source, descriptor, row) {
  const { providerId, sha256 } = descriptor;
  check(/^[a-zA-Z0-9_-]{1,128}$/.test(providerId) && row?.segments.some((segment) => segment.providerId === providerId),
    'Transcript segment does not belong to the selected chat');
  const file = read(within(source, `history-export/${providerId}.jsonl`));
  check(digest.test(sha256) && sha(file) === sha256, 'Frozen transcript hash mismatch');
  const lines = file.toString('utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const first = lines[0];
  const id = first?.type === 'session_meta' ? first.payload?.id : first?.id;
  check(id === providerId, 'Transcript header does not match the selected provider session');
  const messages = [];
  for (const line of lines) {
    const message = line.type === 'message' ? line.message :
      line.type === 'response_item' && line.payload?.type === 'message' ? line.payload : null;
    if (!message || message.visibility === 'llm_only' || !['user', 'assistant'].includes(message.role)) continue;
    const text = (Array.isArray(message.content) ? message.content : [])
      .filter(({ type }) => ['text', 'input_text', 'output_text'].includes(type))
      .map(({ text }) => text).filter((text) => typeof text === 'string').join('\n');
    if (text) messages.push({ role: message.role, text });
  }
  check(messages.length > 0, 'No readable messages found in selected transcript segment');
  return messages;
}

function migrateHistory(source, target, spec, sessions, projectCwd, move, selectedJson) {
  const history = spec.history;
  if (!history) {
    check(sessions.size === 0, 'Project chat history inventory is missing');
    return [];
  }
  check(
    Object.keys(history.chats).length === sessions.size && [...sessions].every((id) => Object.hasOwn(history.chats, id)),
    'List every Project chat in the history inventory, including summary-only entries',
  );
  const rows = historyRows(source, history, sessions, projectCwd, move);
  const exported = [];
  for (const id of sessions) {
    const hash = history.chats[id];
    const transcript = hash === null ? null : typeof hash === 'string'
      ? selectedJson(`history-export/${id}.json`, hash)
      : {
          id, title: rows.get(id)?.title, attachments: hash.attachments,
          messages: hash.segments.flatMap((entry) => rawTranscript(source, entry, rows.get(id))),
        };
    check(rows.has(id) || transcript, 'Project chat is missing both its summary and transcript');
    if (transcript) {
      check(transcript.id === id && typeof transcript.title === 'string' && Array.isArray(transcript.messages),
        'Invalid reviewed chat export');
      check(transcript.messages.every(({ role, text, at }) =>
        ['user', 'assistant'].includes(role) && typeof text === 'string' &&
          (at === undefined || (Number.isSafeInteger(at) && at >= 0))),
      'Old chat exports must contain only readable messages');
    }
    const attachments = transcript?.attachments ?? [];
    exported.push({
      id,
      attachments,
      ...(rows.get(id) ?? { title: transcript.title, cwd: move(transcript.cwd || projectCwd) }),
      ...(transcript && { messages: transcript.messages.map(({ role, text, at }) => ({ role, text, at })) }),
    });
  }
  writeJson(target, 'migration-history/chats.json', exported);
  return [...new Set(exported.flatMap((chat) => chat.attachments))];
}

module.exports = { migrateHistory, migrateLibrary, STORES };
