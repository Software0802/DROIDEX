import type { AppState, StoreContextValue } from '../../hooks/useStore';
import { draftScope, draftTiles } from '../tabs/tabNavigation';
import { reconcilePersistedComposerDrafts } from './composerDraftReconciliation';
import { listSessions } from '../../lib/commands';
import { composerDraftHydrationMarks, type ComposerDraftHydrationMarks } from './composerDrafts';
import { loadComposerDrafts } from './composerDraftStorage';
import { flushComposerDrafts, saveComposerDrafts } from './composerDraftWriter';
import type { ComposerDraft, ComposerDraftPatch, ComposerDrafts } from './composerDrafts';

function mergeHydratedComposerDrafts(
  current: ComposerDrafts,
  persisted: ComposerDrafts,
  marks: ComposerDraftHydrationMarks,
): ComposerDrafts {
  const merged: ComposerDrafts = { ...current };
  for (const key of Object.keys(persisted)) {
    const draft = persisted[key];
    if (!draft || Object.hasOwn(marks.removed, key)) continue;
    const existing = current[key];
    if (!existing) {
      merged[key] = draft;
      continue;
    }
    const fields = marks.edited[key] ?? {};
    const pick = <Field extends keyof ComposerDraftPatch>(field: Field): ComposerDraft[Field] =>
      Object.hasOwn(fields, field) ? existing[field] : draft[field];
    const scope = pick('scope');
    // A message sent before the drafts loaded joins the ones from before, never replaces them.
    const sent = existing.remoteSends ?? [];
    const sentIds = new Set(sent.map(({ clientMessageId }) => clientMessageId));
    const earlier = draft.remoteSends?.filter((send) => !sentIds.has(send.clientMessageId)) ?? [];
    const remoteSends = [...earlier, ...sent];
    merged[key] = {
      ...(scope === undefined ? {} : { scope }),
      ...(remoteSends.length > 0 && { remoteSends }),
      text: pick('text'),
      pastedTexts: pick('pastedTexts'),
      attachedFiles: pick('attachedFiles'),
      images: pick('images'),
      pastedFiles: pick('pastedFiles'),
      activeSkills: pick('activeSkills'),
      visualizeSelected: pick('visualizeSelected'),
      nextSequence: Math.max(existing.nextSequence, draft.nextSequence),
    };
  }
  return merged;
}

export function bootComposerDrafts(
  state: AppState,
  hydrate: (
    merge: (current: ComposerDrafts, marks: ComposerDraftHydrationMarks) => ComposerDrafts,
  ) => void,
): void {
  const persisted = loadComposerDrafts();
  const drafts = mergeHydratedComposerDrafts(
    state.composerDrafts,
    persisted,
    composerDraftHydrationMarks,
  );
  hydrate((current, marks) => mergeHydratedComposerDrafts(current, persisted, marks));
  const hydrated = { ...state, composerDrafts: drafts };
  void reconcilePersistedComposerDrafts(hydrated).catch(() => undefined);
  if (Object.keys(drafts).some((key) => !key.startsWith('draft:'))) listSessions();
}

// The next launch can leave a restored new chat before its draft loads, when only
// the saved draft can say which workspace it belongs to.
function draftsToSave(state: AppState): ComposerDrafts {
  const drafts = { ...state.composerDrafts };
  for (const { id, draft } of draftTiles(state)) {
    const key = `draft:${id}`;
    const open = drafts[key];
    if (open) drafts[key] = { ...open, scope: draftScope(draft) };
  }
  return drafts;
}

export function startComposerDrafts({ getState, dispatch, subscribe }: StoreContextValue) {
  const state = getState();
  let previous = state.composerDrafts;
  const unsubscribe = subscribe(() => {
    const { composerDrafts } = getState();
    if (composerDrafts === previous) return;
    previous = composerDrafts;
    saveComposerDrafts(draftsToSave(getState()));
  });
  bootComposerDrafts(state, (merge) => {
    dispatch({ type: 'COMPOSER_HYDRATE', merge });
  });
  const flush = () => {
    flushComposerDrafts(draftsToSave(getState()));
  };
  window.addEventListener('pagehide', flush);
  return () => {
    unsubscribe();
    window.removeEventListener('pagehide', flush);
    flush();
  };
}
