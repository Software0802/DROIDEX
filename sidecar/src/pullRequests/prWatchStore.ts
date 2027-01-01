import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonicalPrUrl } from '@droidex/protocol';
import { prWatchSchema } from '@droidex/protocol/wire';
import { z } from 'zod';
import { errMsg } from '../errors.js';

/** A watch as it is saved: what the chats see, and what the watcher remembers. */
const storedPrWatchSchema = prWatchSchema.omit({ autoFix: true, lastError: true }).extend({
  /** GitHub's last fingerprint of the PR; the same one again means nothing changed. */
  probe: z.string().optional(),
  /** News the chats were already marked unread for; unset until the first read. */
  announced: z.array(z.string()).optional(),
  /** News a chat was already woken with. */
  handled: z.array(z.string()),
  autoFix: z
    .object({
      appSessionId: z.string().min(1),
      once: z.boolean(),
      maxWakes: z.number().int(),
      wakesUsed: z.number().int(),
      pausedReason: z.string().optional(),
      /** Turned on since the last read, which decides what is old news. */
      fresh: z.boolean(),
      /** The agent outside DROIDEX that turned it on, whose access it needs. */
      outsideClientId: z.string().min(1).optional(),
      /** The user turned it on themselves. */
      userManaged: z.boolean(),
      project: z
        .object({
          projectId: z.string().min(1),
          taskId: z.string().min(1),
          workerId: z.string().min(1),
          assignmentId: z.string().min(1),
          branch: z.string().min(1),
          base: z.string().min(1).optional(),
          headRepo: z.string().min(1).optional(),
        })
        .optional(),
    })
    .optional(),
});
export type StoredPrWatch = z.infer<typeof storedPrWatchSchema>;

/** Every watched pull request, one row each. */
export class PrWatchStore {
  private readonly db: DatabaseSync | undefined;
  private readonly repairs = new Map<string, Set<string>>();

  constructor(directory: string) {
    const path = join(directory, 'pr-watches.sqlite');
    try {
      const db = new DatabaseSync(path);
      chmodSync(path, 0o600);
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec(
        'CREATE TABLE IF NOT EXISTS pr_watches (pr_url TEXT PRIMARY KEY, watch TEXT NOT NULL)',
      );
      this.db = db;
    } catch (error) {
      // A damaged file must not stop DROIDEX from starting, or be written over.
      console.error(`Cannot open the PR watches: ${errMsg(error)}`);
    }
  }

  load(): StoredPrWatch[] {
    if (!this.db) return [];
    const groups = new Map<string, Map<string, StoredPrWatch>>();
    for (const { pr_url: key, watch } of this.db
      .prepare('SELECT pr_url, watch FROM pr_watches ORDER BY rowid')
      .all()) {
      try {
        const saved = storedPrWatchSchema.parse(JSON.parse(String(watch)));
        const url = canonicalPrUrl(saved.prUrl);
        const group = groups.get(url) ?? new Map<string, StoredPrWatch>();
        group.set(String(key), saved);
        groups.set(url, group);
      } catch (error) {
        console.error(`Cannot read the watch on ${String(key)}: ${errMsg(error)}`);
      }
    }
    return [...groups].flatMap(([url, group]) => {
      // The switch reads the canonical link. An older spelling must never re-arm it.
      const rows = [...group.values()];
      const saved = group.get(url) ?? rows[rows.length - 1];
      const fix = saved.autoFix;
      const orphan =
        fix &&
        (!saved.chats.includes(fix.appSessionId) || (saved.prState && saved.prState !== 'OPEN'));
      if (
        group.size === 1 &&
        group.has(url) &&
        saved.prUrl === url &&
        saved.chats.length > 0 &&
        !orphan
      )
        return [saved];
      const chats = new Set([...saved.chats, ...rows.flatMap((row) => row.chats)]);
      const merged = { ...saved, prUrl: url, chats: [...chats], autoFix: orphan ? undefined : fix };
      // A failed repair must be retried with the next change, even a delete.
      this.repairs.set(url, new Set([...group.keys(), url]));
      try {
        this.save(merged);
      } catch (error) {
        console.error(`Could not repair the watch on ${url}: ${errMsg(error)}`);
      }
      return chats.size ? [merged] : [];
    });
  }

  /** A single command can stop every watch in a chat. Commit them together. */
  save(...watches: StoredPrWatch[]): void {
    if (watches.length === 0) return;
    const db = this.db;
    if (!db) throw new Error('DROIDEX cannot open its saved PR watches.');
    if (watches.length === 1 && !this.repairs.has(watches[0].prUrl)) {
      this.write(db, watches[0]);
      return;
    }
    try {
      db.exec('BEGIN IMMEDIATE');
      for (const watch of watches) this.write(db, watch);
      db.exec('COMMIT');
      for (const watch of watches) this.repairs.delete(watch.prUrl);
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  private write(db: DatabaseSync, watch: StoredPrWatch): void {
    const urls = this.repairs.get(watch.prUrl);
    if (urls) {
      db.exec('CREATE TABLE IF NOT EXISTS pr_watches_backup (pr_url TEXT, watch TEXT)');
      const backup = db.prepare(
        'INSERT INTO pr_watches_backup SELECT pr_url, watch FROM pr_watches WHERE pr_url = ?',
      );
      for (const url of urls) backup.run(url);
    }
    if (urls || !watch.chats.length) {
      const remove = db.prepare('DELETE FROM pr_watches WHERE pr_url = ?');
      for (const url of urls ?? [watch.prUrl]) remove.run(url);
    }
    if (!watch.chats.length) return;
    db.prepare('INSERT OR REPLACE INTO pr_watches (pr_url, watch) VALUES (?, ?)').run(
      watch.prUrl,
      JSON.stringify(watch),
    );
  }

  close(): void {
    this.db?.close();
  }
}
