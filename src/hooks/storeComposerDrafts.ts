import {
  composerDraftIsEmpty,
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
import {
  activeDraftTileId,
  closedDraftTileIds,
  draftTileIds,
  withComposeTileClosed,
  withTileRenamed,
} from '../features/tabs/tabNavigation';
import { flushComposerDrafts } from '../features/composer-drafts/composerDraftWriter';
import { useEffect } from 'react';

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

const DRAFT_KEY = 'draft:';

function leftDraftTileIds(state: AppState, shown: readonly string[]): string[] {
  return Object.keys(state.composerDrafts)
    .filter((key) => key.startsWith(DRAFT_KEY))
    .map((key) => key.slice(DRAFT_KEY.length))
    .filter((tileId) => !shown.includes(tileId));
}

// A prompt whose chat could not be created waits as a seed, not a draft yet.
function returnedPromptTileIds(state: AppState, shown: readonly string[]): string[] {
  return state.composerSeeds.flatMap(({ prompt, draftTileId }) =>
    prompt && draftTileId !== null && !shown.includes(draftTileId) ? [draftTileId] : [],
  );
}

// A new chat opened on nothing picks up the draft last left in one, unless
// that one's closed tab can still be reopened.
function withLeftDraftOpened(state: AppState, previouslyShown: readonly string[]): AppState {
  const tileId = activeDraftTileId(state);
  if (!tileId || previouslyShown.includes(tileId)) return state;
  const draft = state.composerDrafts[`draft:${tileId}`];
  if (draft && !composerDraftIsEmpty(draft)) return state;
  const unavailable = [...draftTileIds(state), ...closedDraftTileIds(state.tabStrip)];
  const leftId = [
    ...leftDraftTileIds(state, unavailable),
    ...returnedPromptTileIds(state, unavailable),
  ].at(-1);
  if (!leftId) return state;
  return { ...state, tabStrip: withTileRenamed(state.tabStrip, tileId, leftId) };
}

// A draft's seeds and its sent compose wait in its tile. Once the tile closes or
// shows something else, its seeds are dropped and its compose forgets the tile,
// so neither reaches a later draft there. What was written stays for the next new chat.
export function withoutLeftDrafts(state: AppState, previous: AppState): AppState {
  const drafts = draftTileIds(state);
  const previouslyShown = draftTileIds(previous);
  const left = new Set(previouslyShown.filter((tileId) => !drafts.includes(tileId)));
  const emptied = leftDraftTileIds(state, drafts).filter((tileId) => {
    const draft = state.composerDrafts[`draft:${tileId}`];
    return !draft || composerDraftIsEmpty(draft);
  });
  const next: AppState =
    left.size === 0 && emptied.length === 0
      ? state
      : {
          ...state,
          composerSeeds: state.composerSeeds.filter(
            (seed) => seed.draftTileId === null || !left.has(seed.draftTileId),
          ),
          composerDrafts: pruneComposerDrafts(
            state.composerDrafts,
            (key) => key.startsWith(DRAFT_KEY) && emptied.includes(key.slice(DRAFT_KEY.length)),
          ),
        };
  for (const tileId of left) Object.assign(next, withComposeTileClosed(next, tileId));
  return withLeftDraftOpened(next, previouslyShown);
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
