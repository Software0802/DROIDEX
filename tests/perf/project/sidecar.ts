// The sidecar's part of the Project perf scenario: what one snapshot weighs,
// what a scoped search and a task's start pack cost, what a permission check
// touches, and how long a Project's usage takes to add up.

import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { LibraryService } from '../../../sidecar/src/library/LibraryService';
import { ProjectService } from '../../../sidecar/src/projects/ProjectService';
import { readProjectContext } from '../../../sidecar/src/projects/projectStartPack';
import { UsageDatabase } from '../../../sidecar/src/usage/UsageDatabase';

export const quantile = (values: readonly number[], q: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))];

const timed = async (runs: number, work: () => unknown) => {
  const times: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const start = performance.now();
    await work();
    times.push(performance.now() - start);
  }
  return quantile(times, 0.95);
};

/** The size of a snapshot of 20 Projects of 200 finished tasks, and what asking who reaches them reads. */
async function measureProjects(root: string) {
  const service = await ProjectService.open(join(root, 'projects'), () => undefined);
  const ids: string[] = [];
  for (let i = 0; i < 20; i += 1) {
    const project = await service.create({
      name: `P${String(i)}`,
      goal: 'Ship it',
      cwd: root,
      lead: { provider: 'droid' },
    });
    ids.push(project.id);
  }
  // Two hundred tasks a Project, written where the service keeps them.
  const seeded = service as unknown as { records: { id: string }[] };
  seeded.records = seeded.records.map((record) => ({
    ...record,
    tasks: Array.from({ length: 200 }, (_, k) => ({
      id: `T${String(k + 1)}`,
      title: `Task ${String(k + 1)}`,
      state: 'done',
      workers: [
        {
          id: `W${String(k + 1)}`,
          label: 'builder',
          harness: 'droid',
          state: 'done',
          appSessionId: `s-${record.id}-${String(k)}`,
          lastReport: 'Built and checked',
        },
      ],
      resolvedAt: 1,
      resolvedSummary: 'ok',
    })),
  }));
  const snapshotBytes = JSON.stringify(service.list()).length;

  const id = ids[0];
  const at = (path: string) => join(root, 'projects', id, path);
  await mkdir(at('tasks/T1/workers/W1'), { recursive: true });
  await mkdir(at('notes'), { recursive: true });
  await writeFile(at('TEAM.md'), `# TEAM\n${'- A rule the team keeps.\n'.repeat(700)}`);
  await writeFile(at('PLAN.md'), `# PLAN\n${'x'.repeat(24_000)}`);
  await writeFile(at('tasks/T1/workers/W1/BRIEF.md'), '# T1\n');
  for (let i = 0; i < 40; i += 1)
    await writeFile(
      at(`notes/n${String(i)}.md`),
      `by T9 (Codex)\n\nnote ${String(i)} of another task `.repeat(40),
    );
  const startPackMs = await timed(40, () => readProjectContext(service, id));

  const touched = countTouches(() => {
    for (let i = 0; i < 1_000; i += 1) {
      service.reach(ids[i % 20], { by: 'bot', botId: 'bot' });
      service.libraryReach({ by: 'project', projectId: ids[i % 20] });
    }
  });
  return { snapshotBytes, startPackMs, accessTouches: touched };
}

/** How many file reads and database statements `work` makes. */
function countTouches(work: () => void): number {
  let touches = 0;
  const restore: (() => void)[] = [];
  const watch = <T extends object>(target: T, name: keyof T) => {
    const real = target[name] as (...args: unknown[]) => unknown;
    target[name] = function (this: unknown, ...args: unknown[]) {
      touches += 1;
      return real.apply(this, args);
    } as T[keyof T];
    restore.push(() => {
      target[name] = real as T[keyof T];
    });
  };
  watch(fs, 'readFileSync');
  watch(fs, 'openSync');
  watch(fs, 'statSync');
  watch(fs, 'readdirSync');
  watch(fs, 'readFile');
  watch(fs.promises, 'readFile');
  watch(DatabaseSync.prototype, 'prepare');
  watch(StatementSync.prototype, 'all');
  watch(StatementSync.prototype, 'get');
  syncBuiltinESMExports();
  try {
    work();
  } finally {
    for (const undo of restore) undo();
    syncBuiltinESMExports();
  }
  return touches;
}

/** A search of 2,000 files, kept to the Projects the asker reaches. */
async function measureSearch(root: string) {
  const library = new LibraryService(join(root, 'library'));
  const projectIds = Array.from(
    { length: 20 },
    (_, i) => `11111111-1111-4111-8111-1111111111${String(i).padStart(2, '0')}`,
  );
  for (let i = 0; i < 2_000; i += 1)
    library.saveArtifact({
      title: `Doc ${String(i)}`,
      kind: 'doc',
      content: `Report number ${String(i)} alpha`,
      authorKind: 'agent',
      projectId: projectIds[i % 20],
      projectTitle: `P${String(i % 20)}`,
    });
  const reach = {
    projectIds: projectIds.slice(0, 2),
    unowned: true,
    personalMemory: true,
    workspaceMemory: true,
  };
  const searchMs = await timed(300, () =>
    library.searchArtifacts({ query: 'alpha', limit: 20, reach }),
  );
  library.close();
  return { searchMs };
}

/** One Project's sessions added up in a ledger of 500,000 records. */
async function measureUsage(root: string) {
  const path = join(root, 'usage.sqlite');
  new UsageDatabase({ databasePath: path }).close();
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN;
    INSERT OR IGNORE INTO harness (id, display_name) VALUES ('codex', 'Codex');
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999)
      INSERT INTO usage_string (value) SELECT 'session-' || i FROM n;
    INSERT INTO usage_session (harness_id, id)
      SELECT 'codex', value FROM usage_string WHERE value LIKE 'session-%';
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 499999)
      INSERT INTO usage_event (dedupe_key, harness_id, source_id, session_id, ts, input_tokens, output_tokens)
      SELECT 'k' || i, 'codex', s.id, s.id, i, 100, 10
      FROM n JOIN usage_string s ON s.value = 'session-' || (i % 5000);
    COMMIT;
  `);
  db.close();
  const ledger = new UsageDatabase({ databasePath: path });
  const sessions = Array.from({ length: 60 }, (_, i) => `session-${String(i * 7)}`);
  const usageMs = await timed(20, () => ledger.sessionUsage(sessions));
  const rows = ledger.sessionUsage(sessions).length;
  ledger.close();
  if (rows !== sessions.length) throw new Error(`The usage seed made ${String(rows)} sessions.`);
  return { usageMs };
}

export async function measureSidecar() {
  // Saved paths are part of a snapshot, so the folder's name is as long as the baseline's.
  const root = await mkdtemp(join(tmpdir(), 't81q-'));
  try {
    return {
      ...(await measureProjects(root)),
      ...(await measureSearch(root)),
      ...(await measureUsage(root)),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
