import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { MemoryEntry, MemorySharing, ProviderKind } from '@droidex/protocol';
import { canonicalPath } from '../filesystemPaths.js';
import { parseJson, type LibraryDatabase } from './libraryDatabase.js';

const KEY = 'memory_sharing';
const choices = z.array(z.string().min(1)).nullable();
const schema = z.object({ projects: choices, models: choices }).strict();

export interface MemoryTarget {
  provider?: ProviderKind;
  modelId?: string;
  projectId?: string;
  cwd?: string;
}

export function readSharing(store: LibraryDatabase): MemorySharing | undefined {
  const raw = store.getMeta(KEY);
  if (raw === undefined) return undefined;
  const parsed = schema.safeParse(parseJson(raw, null));
  return parsed.success ? parsed.data : { projects: [], models: [] };
}

export function saveSharing(store: LibraryDatabase, patch: Partial<MemorySharing>): MemorySharing {
  const next = schema.partial().parse(patch);
  if (next.projects) {
    next.projects = next.projects.map((key) => {
      if (!key.startsWith('folder:')) return key;
      const folder = key.slice('folder:'.length);
      if (!isAbsolute(folder)) throw new Error('Choose an absolute project folder.');
      return `folder:${canonicalPath(folder)}`;
    });
  }
  const sharing = schema.parse({ projects: null, models: null, ...readSharing(store), ...next });
  store.setMeta(KEY, JSON.stringify(sharing));
  return sharing;
}

export function sharesGlobal(
  sharing: MemorySharing | undefined,
  target: MemoryTarget | undefined,
): boolean {
  if (!sharing || (!sharing.projects && !sharing.models)) return true;
  if (!target) return false;
  const { provider, modelId, projectId, cwd } = target;
  if (sharing.models && !(provider && modelId && sharing.models.includes(`${provider}:${modelId}`)))
    return false;
  if (!sharing.projects) return true;
  return projectId
    ? sharing.projects.includes(`project:${projectId}`)
    : Boolean(cwd && isAbsolute(cwd) && sharing.projects.includes(`folder:${canonicalPath(cwd)}`));
}

// Unbound workspace and team entries also surface everywhere in memory_search.
export function isGlobal(
  entry: Pick<MemoryEntry, 'scope' | 'workspaceKey' | 'projectId'>,
): boolean {
  if (entry.scope === 'workspace') return !entry.workspaceKey?.trim();
  if (entry.scope === 'team') return !entry.projectId?.trim();
  return true;
}
