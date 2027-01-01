import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MemoryKind, MemoryScope } from '@droidex/protocol';
import type { LibraryService } from './LibraryService.js';

/** Seeds an installed Library without going through today's write policy. */
export function seedLegacyMemory(
  library: LibraryService,
  memory: {
    scope: MemoryScope;
    kind: MemoryKind;
    text: string;
    projectId?: string;
    projectTitle?: string;
    personal?: boolean;
    sourceKind?: 'agent' | 'user';
  },
) {
  const db = new DatabaseSync(join(library.userDataDir, 'library', 'library.db'));
  const id = randomUUID();
  const now = Date.now();
  try {
    db.prepare(
      `INSERT INTO memories
      (id, scope, kind, text, project_id, project_title, personal, source_kind, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      memory.scope,
      memory.kind,
      memory.text,
      memory.projectId ?? null,
      memory.projectTitle ?? null,
      memory.personal ? 1 : 0,
      memory.sourceKind ?? 'user',
      now,
      now,
    );
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'memories_fts'").get())
      db.prepare('INSERT INTO memories_fts (memory_id, text, project_title) VALUES (?, ?, ?)').run(
        id,
        memory.text,
        memory.projectTitle ?? null,
      );
  } finally {
    db.close();
  }
  const entry = library.memory.find(id);
  if (!entry) throw new Error('Legacy memory fixture was not saved.');
  return entry;
}
