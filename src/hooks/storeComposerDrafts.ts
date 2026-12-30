import {
  isComposerDraftHydrationPending,
  markComposerDraftRemoved,
  takeComposerDraftHydrationMarks,
  writeComposerDraft,
  type ComposerDraft,
  type ComposerDraftKey,
  type ComposerDraftHydrationMarks,
  type ComposerDraftPatch,
  type ComposerDrafts,
} from '../features/composer-drafts/composerDrafts';
import type { Action, AppState } from './useStore';
import { hasDraftContent } from '../features/composer-drafts/composerDraftStaging';
import { draftIsHeld } from '../features/tabs/tabStrip';
import {
  closedDraftTileIds,
  composeOrigin,
  draftTiles,
  withComposeTileClosed,
  withFocusedTileId,
} from '../features/tabs/tabNavigation';
import { flushComposerDrafts } from '../features/composer-drafts/composerDraftWriter';
import { useEffect } from 'react';
import { desktopApi } from '../lib/desktop';
import {
  stageLibraryArtifacts,
  type StagedLibraryArtifact,
} from '../features/library/stagedLibraryArtifacts';

export interface ComposerDraftWriteAction {
  type: 'COMPOSER_EDIT';
  key: ComposerDraftKey;
  update: (draft: ComposerDraft) => ComposerDraftPatch;
}

export function reduceComposerDraftWrite(state: AppState, action: ComposerDraftWriteAction) {
  const key = state.composerDraftAliases[action.key] ?? action.key;
  const composerDrafts = writeComposerDraft(state.composerDrafts, key, action.update);
  return composerDrafts === state.composerDrafts ? state : { ...state, composerDrafts };
}

export function reduceComposerDraftsHydrate(
  state: AppState,
  merge: (current: ComposerDrafts, marks: ComposerDraftHydrationMarks) => ComposerDrafts,
) {
  return {
    ...state,
    composerDrafts: merge(state.composerDrafts, takeComposerDraftHydrationMarks()),
  };
}

// A new canvas (null) is distinct from a chat (no canvas).
export function draftScope(draft: AppState['draftChat']): string {
  const cwd = draft?.cwd ?? '';
  return JSON.stringify(draft?.canvas ? [cwd, draft.canvas.canvasId] : [cwd]);
}

// Give up this id before the tile can show another page. Late attachments
// and the next new chat in this workspace can still find the original draft.
function leaveDraft(state: AppState, id: string, scope: string): AppState {
  const key = `draft:${id}` as const;
  const promoted = state.composerDraftAliases[key];
  const composerDrafts =
    !promoted && (isComposerDraftHydrationPending() || hasDraftContent(state, id))
      ? writeComposerDraft(state.composerDrafts, key, () => ({ scope }))
      : pruneComposerDrafts(state.composerDrafts, (candidate) => candidate === key);
  return {
    ...state,
    ...withComposeTileClosed(state, id),
    composerDrafts,
    composerSeeds: state.composerSeeds.filter((seed) => seed.draftTileId !== id),
    tabStrip:
      !promoted && composeOrigin(state.tabStrip)?.tileId === id
        ? withFocusedTileId(state.tabStrip, crypto.randomUUID())
        : state.tabStrip,
  };
}

function enterDraft(state: AppState, scope: string, initialPrompt?: string): AppState {
  const tileId = composeOrigin(state.tabStrip)?.tileId;
  if (!tileId || hasDraftContent(state, tileId)) return state;
  if (initialPrompt !== undefined) {
    return reduceComposerDraftWrite(state, {
      type: 'COMPOSER_EDIT',
      key: `draft:${tileId}`,
      update: () => ({ text: initialPrompt }),
    });
  }
  const unavailable = new Set([
    ...draftTiles(state).map(({ id }) => id),
    ...closedDraftTileIds(state.tabStrip),
  ]);
  for (const [key, draft] of Object.entries(state.composerDrafts).reverse()) {
    if (!key.startsWith('draft:') || draft?.scope !== scope) continue;
    const id = key.slice('draft:'.length);
    if (unavailable.has(id) || draftIsHeld(state, id) || !hasDraftContent(state, id)) continue;
    return { ...state, tabStrip: withFocusedTileId(state.tabStrip, id) };
  }
  return state;
}

function draftNavigationChanged(previous: AppState, state: AppState) {
  return (
    state.tabStrip !== previous.tabStrip ||
    state.mainView !== previous.mainView ||
    state.activeAppSessionId !== previous.activeAppSessionId ||
    state.draftChat !== previous.draftChat
  );
}

export function reconcileDraftTiles(state: AppState, previous: AppState, action: Action): AppState {
  if (action.type === 'BATCH' || !draftNavigationChanged(previous, state)) return state;
  const shown = new Map(draftTiles(state).map(({ id, draft }) => [id, draftScope(draft)]));
  const focused = composeOrigin(state.tabStrip)?.tileId;
  const initialPrompt = action.type === 'START_CHAT' ? action.initialPrompt : undefined;
  let entering = focused && shown.get(focused);
  let next = state;
  for (const { id, draft } of draftTiles(previous)) {
    const scope = draftScope(draft);
    if (scope !== shown.get(id) || (id === focused && initialPrompt !== undefined)) {
      next = leaveDraft(next, id, scope);
    } else if (id === focused) {
      entering = undefined;
    }
  }
  return entering && action.type !== 'REOPEN_CLOSED_TAB'
    ? enterDraft(next, entering, initialPrompt)
    : next;
}

export interface FirstPromptDraft {
  tileId: string;
  draft: ComposerDraft;
  artifacts: readonly StagedLibraryArtifact[];
}

export interface ReturnedAttachments {
  key: ComposerDraftKey;
  paths: string[];
  artifacts: readonly StagedLibraryArtifact[];
}

// The send may have lost its place for opening a chat, but the draft still
// has its own key. If new work occupies it, keep the two drafts separate.
export function restoreFirstPrompt(state: AppState, recovery: FirstPromptDraft): AppState {
  const { tileId, draft, artifacts } = recovery;
  const occupied =
    state.composerDraftAliases[`draft:${tileId}`] !== undefined ||
    Object.values(state.pendingCompose).some((send) => send?.origin?.tileId === tileId) ||
    hasDraftContent(state, tileId) ||
    state.composerSeeds.some((seed) => seed.draftTileId === tileId);
  const key = `draft:${occupied ? crypto.randomUUID() : tileId}` as const;
  const paths = [...draft.images, ...draft.pastedFiles].map((item) => item.path);
  const composerDrafts = writeComposerDraft(state.composerDrafts, key, () => draft);
  if (!paths.length && !artifacts.length) return { ...state, composerDrafts };
  return {
    ...state,
    composerDrafts,
    returnedAttachments: [...state.returnedAttachments, { key, paths, artifacts }],
  };
}

export function restoreDraftAttachments(returns: ReturnedAttachments[]) {
  for (const { key, paths, artifacts } of returns) {
    stageLibraryArtifacts(key, artifacts);
    if (!paths.length) continue;
    void desktopApi()
      ?.restoreAttachments(paths)
      .catch((error: unknown) => {
        console.warn('[composer] Could not restore draft attachments:', error);
      });
  }
}

// Owns the draft boot handoff and the last-chance persistence flush so the root
// store does not accumulate composer-storage wiring.
export function useComposerDraftStoreEffects(
  stateRef: { current: AppState },
  dispatch: React.Dispatch<Action>,
): void {
  useEffect(() => {
    let cancelled = false;
    let flush: (() => void) | undefined;
    void import('../features/composer-drafts/composerDraftBoot').then(({ bootComposerDrafts }) => {
      if (!cancelled) {
        bootComposerDrafts(stateRef.current, (merge) => {
          flush = () => {
            flushComposerDrafts(stateRef.current.composerDrafts);
          };
          window.addEventListener('pagehide', flush);
          dispatch({ type: 'COMPOSER_HYDRATE', merge });
        });
      }
    });
    return () => {
      cancelled = true;
      if (!flush) return;
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [stateRef, dispatch]);
}

function pruneComposerDrafts(
  drafts: ComposerDrafts,
  drop: (key: string) => boolean,
): ComposerDrafts {
  let next: ComposerDrafts | null = null;
  for (const key of Object.keys(drafts)) {
    if (!drop(key)) continue;
    markComposerDraftRemoved(key);
    next ??= { ...drafts };
    Reflect.deleteProperty(next, key);
  }
  return next ?? drafts;
}

export function withoutChatComposerDrafts(
  drafts: ComposerDrafts,
  isGone: (appSessionId: string) => boolean,
): ComposerDrafts {
  return pruneComposerDrafts(drafts, (key) => {
    const appSessionId = /^(?:chat|side):(.+)/.exec(key)?.[1];
    return appSessionId !== undefined && isGone(appSessionId);
  });
}
