import { basename } from 'node:path';
import type { UnreadableProject } from '@droidex/protocol';
import type { QuarantinedProject } from './projectStore.js';

/** What the user is told of each Project this version left on disk because it could not read it. */
export function unreadableProjects(
  quarantined: readonly QuarantinedProject[],
  /** Where the entries of the shared list are kept once it is split into a file for each Project. */
  legacyPath: string,
): UnreadableProject[] {
  const ids = new Set<string>();
  return quarantined.map((item, index) => {
    let id = item.projectId ?? 'unnamed';
    // Two Projects can claim one id, and both are listed.
    if (ids.has(id)) id = `${id}-${String(index)}`;
    ids.add(id);
    return {
      id,
      name: savedName(item.rawPayload) ?? 'Unnamed project',
      reason: reasonOf(item),
      path: basename(item.sourcePath) === 'records.json' ? legacyPath : item.sourcePath,
    };
  });
}

function savedName(payload: unknown): string | undefined {
  // A damaged file still has its name when the damage comes after it.
  if (typeof payload === 'string') {
    const [, quoted] = /"name":\s*("(?:[^"\\]|\\.)*")/.exec(payload) ?? [];
    return quoted ? savedName({ name: JSON.parse(quoted) as unknown }) : undefined;
  }
  if (!payload || typeof payload !== 'object') return undefined;
  if ('record' in payload) return savedName(payload.record);
  const name = 'name' in payload && typeof payload.name === 'string' ? payload.name.trim() : '';
  return name || undefined;
}

function reasonOf({ reason, detail }: QuarantinedProject): string {
  switch (reason) {
    case 'unsupported-version':
      return 'A newer version of DROIDEX saved it.';
    case 'invalid-schema': {
      const field = /^([\w.]+): /.exec(detail)?.[1];
      return `It holds something this version does not know${field ? ` (${field})` : ''}.`;
    }
    case 'invalid-json':
      return 'Its file is damaged.';
    case 'unreadable-file':
      return 'Its file could not be opened.';
    case 'duplicate-id':
      return 'Another project was saved under the same id.';
    case 'id-mismatch':
      return 'Its file is in the folder of another project.';
  }
}
