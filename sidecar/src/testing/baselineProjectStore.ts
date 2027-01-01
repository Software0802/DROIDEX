import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';

import type { ProjectRecord } from '../projects/types.js';

/**
 * The records.json reader of the last release before Project v2 (771d245a),
 * frozen here because CI's checkout has no history to build it from. Every object
 * is strict, as it was then, so a key that release did not know fails the load.
 * Lists a mirror of new Projects leaves empty must stay empty, which is stricter
 * than the release was.
 */
const text = z.string().min(1);
const time = z.number().int().nonnegative();
const provider = z.enum([
  'droid',
  'claude',
  'codex',
  'devin',
  'opencode',
  'copilot',
  'grok',
  'antigravity',
]);
const taskId = z.string().regex(/^T[1-9]\d*$/);
const none = z.array(z.never());
const task = z
  .object({
    id: taskId,
    title: text.optional(),
    dependsOn: z.array(text).optional(),
    state: z.enum(['planned', 'queued', 'working', 'waiting on you', 'paused', 'done']),
    workers: none,
    resolvedSummary: z.string().max(400).optional(),
    resolvedAt: time.optional(),
    pendingQuestion: text.optional(),
  })
  .strict();
const records = z.array(
  z
    .object({
      id: z.string().uuid(),
      name: text,
      goal: text,
      cwd: text,
      integrationBranch: text.optional(),
      lead: z
        .object({ provider, modelId: text.optional(), appSessionId: text.optional() })
        .strict(),
      tasks: z.array(task),
      wakes: none,
      inbox: none,
      waiting: none,
      createdAt: time,
      updatedAt: time,
      archivedAt: time.optional(),
    })
    .strict(),
);

export class BaselineProjectStore {
  constructor(private readonly path: string) {}

  async load(): Promise<ProjectRecord[]> {
    return records.parse(JSON.parse(await readFile(this.path, 'utf8')));
  }

  async save(next: ProjectRecord[]): Promise<void> {
    await writeFile(this.path, JSON.stringify(next));
  }
}
