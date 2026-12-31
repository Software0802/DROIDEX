import { createCropMutations, createPendingAdditions } from '../../hooks/attachmentStaging';
import type { AppState } from '../../hooks/useStore';
import {
  clearSentLibraryArtifacts,
  stagedLibraryArtifacts,
  stageLibraryArtifacts,
} from '../library/stagedLibraryArtifacts';
import {
  composerDraftIsEmpty,
  type ComposerDraftImage,
  type ComposerDraftPastedFile,
} from './composerDrafts';

export interface ComposerDraftStagingEntry {
  additions: ReturnType<typeof createPendingAdditions>;
  crops: ReturnType<typeof createCropMutations>;
  nextSequence: number;
  cropOwners: Map<string, symbol>;
  revision: number;
  settled: Map<number, ComposerDraftImage | ComposerDraftPastedFile>;
}

// In-flight encodes and crops are promises, so they cannot live in the serializable
// draft record. This keyed owner is what lets them settle into the chat they began in.
const entries = new Map<string, ComposerDraftStagingEntry>();

export function hasDraftContent(
  state: Pick<AppState, 'composerDrafts' | 'returnedAttachments'>,
  tileId: string,
): boolean {
  const key = `draft:${tileId}`;
  const draft = state.composerDrafts[key];
  if (draft && !composerDraftIsEmpty(draft)) return true;
  // A failed send's Library items reach staging only after the batch commits.
  return (
    entries.get(key)?.additions.pending() === true ||
    stagedLibraryArtifacts(key).length > 0 ||
    state.returnedAttachments.some((item) => item.key === key && item.artifacts.length > 0)
  );
}

export function composerDraftStagingEntry(
  key: string,
  minimumNextSequence = 0,
): ComposerDraftStagingEntry {
  const existing = entries.get(key);
  if (existing) {
    existing.nextSequence = Math.max(existing.nextSequence, minimumNextSequence);
    return existing;
  }
  const entry: ComposerDraftStagingEntry = {
    additions: createPendingAdditions(),
    crops: createCropMutations(),
    nextSequence: minimumNextSequence,
    cropOwners: new Map(),
    revision: 0,
    settled: new Map(),
  };
  entries.set(key, entry);
  return entry;
}

export function reserveComposerDraftSequence(entry: ComposerDraftStagingEntry): number {
  const sequence = entry.nextSequence;
  entry.nextSequence += 1;
  return sequence;
}

export function rekeyComposerDraftStaging(from: string, to: string): void {
  // Submit already cleared the files it sent. What remains belongs to the next message.
  const remaining = stagedLibraryArtifacts(from);
  stageLibraryArtifacts(to, remaining);
  clearSentLibraryArtifacts(from, remaining);

  const entry = entries.get(from);
  if (!entry) return;
  entries.delete(from);
  entries.set(to, entry);
}

export function deleteComposerDraftStaging(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entry.additions.invalidate();
  entries.delete(key);
}
