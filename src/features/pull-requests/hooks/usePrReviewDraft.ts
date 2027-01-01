import { useCallback } from 'react';

import { useStoreDispatch, useStoreSelector } from '../../../hooks/useStore';
import type { DiffLineTarget } from '../../../components/environment/DiffBody';
import { emptyPrReviewDraft, type PrLineAnnotation } from '../lib/prAnnotations';
import { prReviewKey } from '../lib/prReviewState';

// The review draft (comment, line annotations and viewed-file marks) for one pull
// request, backed by the root store so it survives leaving the workspace and
// the summary/code tab switch. Never persisted: it is reading state.
export function usePrReviewDraft(cwd: string, number: number) {
  const dispatch = useStoreDispatch();
  const key = prReviewKey(cwd, number);
  const draft = useStoreSelector((state) => state.prReviewDrafts[key]) ?? emptyPrReviewDraft;

  const addNote = useCallback(
    (target: DiffLineTarget & { path: string }, body: string) => {
      dispatch({
        type: 'PR_REVIEW_NOTE_ADD',
        key,
        annotation: {
          path: target.path,
          side: target.side,
          line: target.line,
          code: target.text,
          body,
        },
      });
    },
    [dispatch, key],
  );

  const updateNote = useCallback(
    (id: string, body: string) => {
      dispatch({ type: 'PR_REVIEW_NOTE_UPDATE', key, id, body });
    },
    [dispatch, key],
  );

  const removeNote = useCallback(
    (id: string) => {
      dispatch({ type: 'PR_REVIEW_NOTE_REMOVE', key, id });
    },
    [dispatch, key],
  );

  const clearNotes = useCallback(() => {
    dispatch({ type: 'PR_REVIEW_NOTES_CLEAR', key });
  }, [dispatch, key]);

  const restoreNotes = useCallback(
    (annotations: readonly PrLineAnnotation[]) => {
      for (const annotation of annotations) {
        dispatch({ type: 'PR_REVIEW_NOTE_ADD', key, annotation, preserveExisting: true });
      }
    },
    [dispatch, key],
  );

  const toggleViewed = useCallback(
    (path: string) => {
      dispatch({ type: 'PR_FILE_VIEWED_TOGGLE', key, path });
    },
    [dispatch, key],
  );

  const writeComment = useCallback(
    (comment: string) => {
      dispatch({ type: 'PR_COMMENT_WRITE', key, comment });
    },
    [dispatch, key],
  );

  const clearPostedComment = useCallback(
    (comment: string) => {
      dispatch({ type: 'PR_COMMENT_POSTED', key, comment });
    },
    [dispatch, key],
  );

  return {
    writeComment,
    clearPostedComment,
    draft,
    addNote,
    updateNote,
    removeNote,
    clearNotes,
    restoreNotes,
    toggleViewed,
  };
}
