import { randomUUID } from 'node:crypto';
import type { WorktreeCleanupResult } from '@droidex/protocol';
import { readRemovalIntents } from '../worktreeRemovalIntents.js';

export function hasProjectRemovalIntent(base: string, cwd: string): boolean {
  return readRemovalIntents(base).some(
    (entry) => entry.target === cwd && entry.op.startsWith('project-'),
  );
}

/** A Project's permission is checked again by the process that spawns Git. */
export class ProjectRemovalFence {
  private readonly guards = new Map<string, () => void>();

  async run(
    cwd: string,
    check: (() => void) | undefined,
    remove: () => Promise<WorktreeCleanupResult>,
  ): Promise<WorktreeCleanupResult> {
    if (this.guards.has(cwd)) return { status: 'skipped' };
    if (!check) return remove();
    this.guards.set(cwd, check);
    try {
      return await remove();
    } finally {
      this.guards.delete(cwd);
    }
  }

  intent(cwd: string) {
    const check = this.guards.get(cwd);
    return { op: check ? `project-${randomUUID()}` : randomUUID(), check };
  }
}
