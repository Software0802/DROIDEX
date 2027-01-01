import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { AnimatePresence } from 'framer-motion';
import { PanelRight, WrapText } from '@droidex/icons';

import { DiffFileSection } from '../../../components/environment/DiffFileSection';
import type { DiffLineReview, DiffLineTarget } from '../../../components/environment/DiffBody';
import { Badge, CountBadge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { useStoreSelector } from '../../../hooks/useStore';
import type { FileDiffEntry } from '../../../hooks/useReviewFileDiffs';
import { dismissToast, pushToast, subscribeToasts } from '../../../lib/toast';
import { diffLineAnchorKey, type DiffLineSide } from '../../../lib/unifiedDiff';
import type { PrComment } from '../../../types/vcs';
import { usePrReviewDraft } from '../hooks/usePrReviewDraft';
import {
  addAnnotation,
  findAnnotationAtLine,
  removeAnnotation,
  updateAnnotationBody,
  type PrLineAnnotation,
  type PrReviewDraft,
} from '../lib/prAnnotations';
import { formatAnnotationValidationError, validateAnnotation } from '../lib/prAnnotationValidation';
import { splitPrPatch, type PrPatchFile } from '../lib/prPatch';
import { prReviewKey } from '../lib/prReviewState';
import {
  PrAnchoredContent,
  type PrAnnotationEditingState,
  type PrAnnotationEditorActions,
} from './PrAnnotation';
import { PR_FILE_TREE_ID, PrFileTree } from './PrFileTree';
import { PrReviewBar } from './PrReviewBar';

const AUTO_EXPAND_MAX = 25;
const clearUndoToasts = new Map<string, { id: number; message: string }>();
subscribeToasts((toasts) => {
  const live = new Set(toasts.map((toast) => toast.id));
  for (const [key, entry] of clearUndoToasts) {
    if (!live.has(entry.id)) clearUndoToasts.delete(key);
  }
});

type PrDiffFileEntry = PrPatchFile & { entry: FileDiffEntry };

// The API numbers LEFT-side comments in the old file and everything else in
// the new one; threads predating the side field default to the new side.
function commentSide(comment: PrComment): DiffLineSide {
  return comment.side === 'LEFT' ? 'old' : 'new';
}

function sameArrayItems<T>(left: readonly T[], right: readonly T[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function inlineCommentsForPath(comments: readonly PrComment[], path: string): PrComment[] {
  return comments.filter(
    (comment) =>
      comment.kind === 'inline' &&
      comment.path === path &&
      comment.line != null &&
      comment.outdated !== true,
  );
}

function annotationsForPath(
  annotations: readonly PrLineAnnotation[],
  path: string,
): PrLineAnnotation[] {
  return annotations.filter((note) => note.path === path);
}

function editingForPath(
  editing: PrAnnotationEditingState | null,
  path: string,
): PrAnnotationEditingState | null {
  return editing?.path === path ? editing : null;
}

function validateEditing(draft: PrReviewDraft, state: PrAnnotationEditingState) {
  return validateAnnotation(draft, {
    path: state.path,
    side: state.target.side,
    line: state.target.line,
    body: state.body,
    annotationId: state.annotationId,
  });
}

const PrDiffFile = memo(
  function PrDiffFile({
    item,
    comments,
    annotations,
    editing,
    editingError,
    editorActions,
    open,
    active,
    view,
    wrap,
    onToggle,
    onSectionRef,
    onOpenEditor,
    onRemoveNote,
  }: {
    item: PrDiffFileEntry;
    comments: PrComment[];
    annotations: PrLineAnnotation[];
    editing: PrAnnotationEditingState | null;
    editingError: string | null;
    editorActions: PrAnnotationEditorActions;
    open: boolean;
    active: boolean;
    view: 'unified' | 'split';
    wrap: boolean;
    onToggle: (path: string) => void;
    onSectionRef: (path: string, el: HTMLDivElement | null) => void;
    onOpenEditor: (path: string, target: DiffLineTarget, annotationId: string | null) => void;
    onRemoveNote: (id: string) => void;
  }) {
    const path = item.file.path;
    // The API numbers inline comments on the new side of the diff; outdated
    // ones keep their place in the timeline instead of anchoring wrong.
    const fileComments = useMemo(() => inlineCommentsForPath(comments, path), [comments, path]);
    const fileNotes = useMemo(() => annotationsForPath(annotations, path), [annotations, path]);
    const editingHere = editing?.path === path ? editing : null;
    const editingAnchorKey = editingHere
      ? diffLineAnchorKey(editingHere.target.side, editingHere.target.line)
      : null;

    const onAnnotate = useCallback(
      (target: DiffLineTarget) => {
        onOpenEditor(path, target, null);
      },
      [onOpenEditor, path],
    );

    const anchors = useMemo(() => {
      const keys = new Set<string>();
      for (const comment of fileComments) {
        if (comment.line != null) keys.add(diffLineAnchorKey(commentSide(comment), comment.line));
      }
      for (const note of fileNotes) keys.add(diffLineAnchorKey(note.side, note.line));
      if (editingAnchorKey) keys.add(editingAnchorKey);
      return keys;
    }, [fileComments, fileNotes, editingAnchorKey]);

    const onEditNote = useCallback(
      (note: PrLineAnnotation) => {
        onOpenEditor(path, { side: note.side, line: note.line, text: note.code }, note.id);
      },
      [onOpenEditor, path],
    );

    const renderBelow = useCallback(
      (side: DiffLineSide, line: number) => (
        <PrAnchoredContent
          side={side}
          line={line}
          path={path}
          annotations={fileNotes}
          comments={fileComments}
          editing={editingHere}
          editingError={editingError}
          editorActions={editorActions}
          onEditNote={onEditNote}
          onRemoveNote={onRemoveNote}
        />
      ),
      [
        path,
        fileNotes,
        fileComments,
        editingHere,
        editingError,
        editorActions,
        onEditNote,
        onRemoveNote,
      ],
    );

    const lineReview = useMemo(
      (): DiffLineReview => ({ onAnnotate, anchors, renderBelow }),
      [onAnnotate, anchors, renderBelow],
    );

    return (
      <DiffFileSection
        file={item.file}
        open={open}
        active={active}
        entry={item.entry}
        view={view}
        wrap={wrap}
        onToggle={onToggle}
        onSectionRef={onSectionRef}
        lineReview={lineReview}
        parsed={item.parsed}
      />
    );
  },
  (prev, next) => {
    const path = prev.item.file.path;
    return (
      prev.item === next.item &&
      prev.open === next.open &&
      prev.active === next.active &&
      prev.view === next.view &&
      prev.wrap === next.wrap &&
      prev.editingError === next.editingError &&
      prev.editorActions === next.editorActions &&
      prev.onToggle === next.onToggle &&
      prev.onSectionRef === next.onSectionRef &&
      prev.onOpenEditor === next.onOpenEditor &&
      prev.onRemoveNote === next.onRemoveNote &&
      editingForPath(prev.editing, path) === editingForPath(next.editing, path) &&
      sameArrayItems(
        inlineCommentsForPath(prev.comments, path),
        inlineCommentsForPath(next.comments, path),
      ) &&
      sameArrayItems(
        annotationsForPath(prev.annotations, path),
        annotationsForPath(next.annotations, path),
      )
    );
  },
);

function PrDiffToolbar({
  fileCount,
  viewedCount,
  additions,
  deletions,
  allExpanded,
  wrap,
  treeVisible,
  onToggleAll,
  onToggleWrap,
  onToggleTree,
}: {
  fileCount: number;
  viewedCount: number;
  additions: number;
  deletions: number;
  allExpanded: boolean;
  wrap: boolean;
  treeVisible: boolean;
  onToggleAll: () => void;
  onToggleWrap: () => void;
  onToggleTree: () => void;
}) {
  return (
    <div className="flex h-10 shrink-0 select-none items-center gap-2 px-6">
      <span className="flex min-w-0 items-center gap-2 text-label text-secondary">
        <CountBadge size="sm">{fileCount}</CountBadge>
        <span className="truncate">{fileCount === 1 ? 'file' : 'files'}</span>
      </span>
      <span className="shrink-0 text-caption tabular-nums">
        {additions > 0 ? <span style={{ color: 'var(--diff-add-fg)' }}>+{additions}</span> : null}
        {additions > 0 && deletions > 0 ? ' ' : null}
        {deletions > 0 ? <span style={{ color: 'var(--diff-del-fg)' }}>−{deletions}</span> : null}
      </span>
      {viewedCount > 0 ? (
        <Badge tone={viewedCount === fileCount ? 'success' : 'neutral'} className="tabular-nums">
          {viewedCount}/{fileCount} reviewed
        </Badge>
      ) : null}
      <div className="min-w-0 flex-1" />
      {fileCount > 1 ? (
        <Button variant="ghost" size="sm" onClick={onToggleAll}>
          {allExpanded ? 'Collapse all' : 'Expand all'}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        icon={WrapText}
        aria-pressed={wrap}
        title={wrap ? 'Scroll long lines' : 'Wrap long lines'}
        aria-label={wrap ? 'Scroll long lines' : 'Wrap long lines'}
        onClick={onToggleWrap}
      />
      <Button
        variant="ghost"
        size="sm"
        icon={PanelRight}
        aria-expanded={treeVisible}
        aria-controls={PR_FILE_TREE_ID}
        onClick={onToggleTree}
      >
        {treeVisible ? 'Hide file tree' : 'Show file tree'}
      </Button>
    </div>
  );
}

export function PrDiff({
  diff,
  cwd,
  number,
  comments,
  compact = false,
  onSendReview,
}: {
  diff: string;
  cwd: string;
  number: number;
  comments: PrComment[];
  // The narrow pane starts with the file tree hidden, so the diff keeps its width.
  compact?: boolean;
  onSendReview: ((annotations: PrLineAnnotation[]) => void) | null;
}) {
  const diffView = useStoreSelector((state) => state.diffView);
  // Entries are built in the same memo as the parse, so the DiffFileSection
  // memo holds across poll ticks: nothing downstream re-renders on identity.
  const files = useMemo<PrDiffFileEntry[]>(
    () =>
      splitPrPatch(diff).map((item) => ({
        ...item,
        entry: {
          diff: item.diff,
          status: 'loaded',
          loading: false,
          binary: item.file.binary,
        },
      })),
    [diff],
  );
  const diffFiles = useMemo(() => files.map((item) => item.file), [files]);
  const { draft, addNote, updateNote, removeNote, clearNotes, restoreNotes, toggleViewed } =
    usePrReviewDraft(cwd, number);
  const [expanded, setExpanded] = useState<Set<string>>(() =>
    files.length > 0 && files.length <= AUTO_EXPAND_MAX
      ? new Set(files.map((item) => item.file.path))
      : new Set(),
  );
  const [activePath, setActivePath] = useState<string | null>(() => files[0]?.file.path ?? null);
  const [editing, setEditing] = useState<PrAnnotationEditingState | null>(null);
  const [wrap, setWrap] = useState(false);
  const [treeVisible, setTreeVisible] = useState(!compact);
  // The tree's filter and folds live here, not in the tree: hiding the panel
  // unmounts it for the exit animation, and reopening must return the reader
  // to the tree they had. The caller keys this by pull request, so a new one
  // starts them fresh, and a poll refresh of the diff keeps them.
  const [treeFilter, setTreeFilter] = useState('');
  const [treeCollapsed, setTreeCollapsed] = useState<Set<string>>(() => new Set());
  const sectionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const editingRef = useRef<PrAnnotationEditingState | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const editorTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const pointerInDiffRef = useRef(false);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const knownPathsRef = useRef<Set<string>>(new Set(files.map((item) => item.file.path)));

  const setEditingState = useCallback((next: PrAnnotationEditingState | null) => {
    editingRef.current = next;
    setEditing(next);
  }, []);

  const cancelPendingFocus = useCallback(() => {
    if (focusRafRef.current !== null) {
      cancelAnimationFrame(focusRafRef.current);
      focusRafRef.current = null;
    }
  }, []);

  const clearPointerTracking = useCallback(() => {
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = null;
    pointerInDiffRef.current = false;
  }, []);

  const focusEditorTextarea = useCallback(
    (scrollIntoView: boolean) => {
      cancelPendingFocus();
      focusRafRef.current = requestAnimationFrame(() => {
        focusRafRef.current = null;
        const node = editorTextareaRef.current;
        if (!node) return;
        if (scrollIntoView) node.scrollIntoView({ block: 'nearest' });
        node.focus();
      });
    },
    [cancelPendingFocus],
  );

  // Closing the editor returns focus to the annotate button of its line, the
  // control that opened it — Escape and Save back out to where the keyboard user was.
  const focusAnnotateButton = useCallback(
    (state: Pick<PrAnnotationEditingState, 'path' | 'target'>) => {
      cancelPendingFocus();
      focusRafRef.current = requestAnimationFrame(() => {
        focusRafRef.current = null;
        if (editingRef.current !== null) return;
        const key = diffLineAnchorKey(state.target.side, state.target.line);
        const section = sectionRefs.current.get(state.path);
        const button = section?.querySelector(`[data-diff-line="${key}"]`);
        if (button instanceof HTMLElement) button.focus();
      });
    },
    [cancelPendingFocus],
  );

  const persistEditing = useCallback(
    (state: PrAnnotationEditingState): PrReviewDraft => {
      const currentDraft = draftRef.current;
      const existsById =
        state.annotationId != null &&
        currentDraft.annotations.some((item) => item.id === state.annotationId);
      let nextDraft: PrReviewDraft;
      if (existsById && state.annotationId) {
        updateNote(state.annotationId, state.body);
        nextDraft = updateAnnotationBody(currentDraft, state.annotationId, state.body);
      } else {
        addNote({ ...state.target, path: state.path }, state.body);
        nextDraft = addAnnotation(currentDraft, {
          path: state.path,
          side: state.target.side,
          line: state.target.line,
          code: state.target.text,
          body: state.body,
        });
      }
      draftRef.current = nextDraft;
      return nextDraft;
    },
    [addNote, updateNote],
  );

  const commitEditing = useCallback(
    (options: { restoreFocus: boolean }): boolean => {
      const current = editingRef.current;
      if (!current) return true;
      if (!current.body.trim()) {
        setEditingState(null);
        if (options.restoreFocus) focusAnnotateButton(current);
        return true;
      }
      const problem = validateEditing(draftRef.current, current);
      if (problem !== null) {
        setEditingState({ ...current, showValidation: true });
        focusEditorTextarea(true);
        return false;
      }
      persistEditing(current);
      setEditingState(null);
      if (options.restoreFocus) focusAnnotateButton(current);
      return true;
    },
    [focusAnnotateButton, focusEditorTextarea, persistEditing, setEditingState],
  );

  useEffect(() => {
    const nextPaths = new Set(files.map((item) => item.file.path));
    const prevKnown = knownPathsRef.current;
    knownPathsRef.current = nextPaths;

    const current = editingRef.current;
    let keepEditingPath: string | null = null;
    if (current) {
      const file = files.find((item) => item.file.path === current.path);
      const canStillRender =
        file !== undefined && !file.file.binary && file.parsed.hunks.length > 0;
      if (canStillRender) {
        keepEditingPath = current.path;
      } else {
        // The edited file left the diff; preserve a valid draft before closing.
        if (current.body.trim() && validateEditing(draftRef.current, current) === null) {
          persistEditing(current);
        }
        setEditingState(null);
      }
    }

    setExpanded((prev) => {
      const next = new Set<string>();
      for (const path of prev) {
        if (nextPaths.has(path)) next.add(path);
      }
      if (files.length > 0 && files.length <= AUTO_EXPAND_MAX) {
        for (const path of nextPaths) {
          if (!prevKnown.has(path)) next.add(path);
        }
      }
      if (keepEditingPath) next.add(keepEditingPath);
      if (next.size === prev.size && [...next].every((path) => prev.has(path))) return prev;
      return next;
    });

    setActivePath((prev) => (prev && nextPaths.has(prev) ? prev : (files[0]?.file.path ?? null)));
  }, [files, persistEditing, setEditingState]);

  useEffect(() => {
    return () => {
      cancelPendingFocus();
      clearPointerTracking();
      const current = editingRef.current;
      if (!current || !current.body.trim()) return;
      if (validateEditing(draftRef.current, current) !== null) return;
      editingRef.current = null;
      persistEditing(current);
    };
  }, [cancelPendingFocus, clearPointerTracking, persistEditing]);

  const registerSection = useCallback((path: string, el: HTMLDivElement | null) => {
    if (el) sectionRefs.current.set(path, el);
    else sectionRefs.current.delete(path);
  }, []);

  const toggle = useCallback(
    (path: string) => {
      setActivePath(path);
      if (expandedRef.current.has(path) && editingRef.current?.path === path) {
        if (!commitEditing({ restoreFocus: false })) return;
      }
      setExpanded((current) => {
        const next = new Set(current);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
    },
    [commitEditing],
  );

  const jumpTo = useCallback((path: string) => {
    setActivePath(path);
    setExpanded((current) => (current.has(path) ? current : new Set(current).add(path)));
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        sectionRefs.current.get(path)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    });
  }, []);

  const openEditor = useCallback(
    (path: string, target: DiffLineTarget, annotationId: string | null) => {
      clearPointerTracking();
      cancelPendingFocus();
      const current = editingRef.current;
      if (
        current &&
        current.path === path &&
        diffLineAnchorKey(current.target.side, current.target.line) ===
          diffLineAnchorKey(target.side, target.line)
      ) {
        focusEditorTextarea(false);
        return;
      }
      if (current && !commitEditing({ restoreFocus: false })) return;
      const existing =
        (annotationId
          ? draftRef.current.annotations.find((item) => item.id === annotationId)
          : undefined) ??
        findAnnotationAtLine(draftRef.current.annotations, path, target.side, target.line);
      setEditingState({
        path,
        target,
        annotationId: existing?.id ?? null,
        body: existing?.body ?? '',
        showValidation: false,
      });
    },
    [cancelPendingFocus, clearPointerTracking, commitEditing, focusEditorTextarea, setEditingState],
  );

  const changeEditorBody = useCallback(
    (body: string) => {
      const current = editingRef.current;
      if (!current) return;
      setEditingState({ ...current, body });
    },
    [setEditingState],
  );

  const discardEditor = useCallback(() => {
    clearPointerTracking();
    const current = editingRef.current;
    if (!current) return;
    setEditingState(null);
    focusAnnotateButton(current);
  }, [clearPointerTracking, focusAnnotateButton, setEditingState]);

  const dismissEmptyEditor = useCallback(() => {
    if (pointerInDiffRef.current) return;
    const current = editingRef.current;
    if (!current || current.body.trim()) return;
    setEditingState(null);
  }, [setEditingState]);

  const handleRemoveNote = useCallback(
    (id: string) => {
      removeNote(id);
      draftRef.current = removeAnnotation(draftRef.current, id);
    },
    [removeNote],
  );

  const handleDiffPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const current = editingRef.current;
      if (!current || current.body.trim()) return;
      if (event.target instanceof Element && event.target.closest('[data-pr-note-editor]')) return;
      clearPointerTracking();
      pointerInDiffRef.current = true;
      let timer: number | null = null;
      const finish = () => {
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        timer = window.setTimeout(() => {
          pointerCleanupRef.current = null;
          pointerInDiffRef.current = false;
          const active = editingRef.current;
          if (!active || active.body.trim()) return;
          const editorEl = editorTextareaRef.current?.closest('[data-pr-note-editor]');
          if (editorEl && document.activeElement && editorEl.contains(document.activeElement)) {
            return;
          }
          setEditingState(null);
        }, 0);
      };
      window.addEventListener('pointerup', finish, { once: true });
      window.addEventListener('pointercancel', finish, { once: true });
      pointerCleanupRef.current = () => {
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        if (timer !== null) window.clearTimeout(timer);
      };
    },
    [clearPointerTracking, setEditingState],
  );

  const saveEditor = useCallback(() => {
    commitEditing({ restoreFocus: true });
  }, [commitEditing]);

  const editorActions = useMemo<PrAnnotationEditorActions>(
    () => ({
      textareaRef: editorTextareaRef,
      onChangeBody: changeEditorBody,
      onSave: saveEditor,
      onCancel: discardEditor,
      onBlurEmpty: dismissEmptyEditor,
    }),
    [changeEditorBody, discardEditor, dismissEmptyEditor, saveEditor],
  );

  const editingError = useMemo(() => {
    if (!editing?.showValidation) return null;
    const problem = validateEditing(draft, editing);
    return problem ? formatAnnotationValidationError(problem) : null;
  }, [draft, editing]);

  const sendReview = useCallback(() => {
    if (!onSendReview) return;
    const current = editingRef.current;
    if (current && current.body.trim()) {
      if (!commitEditing({ restoreFocus: false })) return;
    } else if (current) {
      setEditingState(null);
    }
    onSendReview(draftRef.current.annotations);
  }, [commitEditing, onSendReview, setEditingState]);

  const handleClearNotes = useCallback(() => {
    const snapshot = draft.annotations;
    if (!snapshot.length) return;
    const key = prReviewKey(cwd, number);
    const message = `Cleared ${String(snapshot.length)} ${snapshot.length === 1 ? 'note' : 'notes'} on #${String(number)}`;
    for (const [entryKey, entry] of clearUndoToasts) {
      if (entryKey === key || entry.message === message) {
        dismissToast(entry.id);
        clearUndoToasts.delete(entryKey);
      }
    }
    const keyboard =
      document.activeElement instanceof HTMLElement &&
      document.activeElement.matches(':focus-visible');
    clearNotes();
    const id = pushToast(message, 'info', 8000, {
      label: 'Undo',
      run: () => {
        if (clearUndoToasts.get(key)?.id === id) clearUndoToasts.delete(key);
        restoreNotes(snapshot);
      },
    });
    clearUndoToasts.set(key, { id, message });
    if (keyboard)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-toast='${String(id)}']`)?.focus(),
      );
  }, [clearNotes, cwd, draft.annotations, number, restoreNotes]);

  const noteCount = draft.annotations.length;
  const viewedFileSet = useMemo(() => new Set(draft.viewedFiles), [draft.viewedFiles]);
  const viewedCount = draft.viewedFiles.filter((path) =>
    files.some((item) => item.file.path === path),
  ).length;
  const totals = useMemo(
    () =>
      files.reduce(
        (count, item) => ({
          additions: count.additions + item.file.additions,
          deletions: count.deletions + item.file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  const allExpanded = files.length > 0 && expanded.size === files.length;
  const toggleAll = useCallback(() => {
    if (expandedRef.current.size === files.length && editingRef.current !== null) {
      if (!commitEditing({ restoreFocus: false })) return;
    }
    setExpanded((current) =>
      current.size === files.length ? new Set() : new Set(files.map((item) => item.file.path)),
    );
  }, [commitEditing, files]);

  if (files.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-8">
        <p className="text-body text-muted">No file changes.</p>
      </div>
    );
  }

  return (
    <div className="pr-diff flex h-full min-h-0 flex-col bg-bg">
      <PrDiffToolbar
        fileCount={files.length}
        viewedCount={viewedCount}
        additions={totals.additions}
        deletions={totals.deletions}
        allExpanded={allExpanded}
        wrap={wrap}
        treeVisible={treeVisible}
        onToggleAll={toggleAll}
        onToggleWrap={() => {
          setWrap((value) => !value);
        }}
        onToggleTree={() => {
          setTreeVisible((visible) => !visible);
        }}
      />
      <div className="flex min-h-0 flex-1">
        <div className="relative min-h-0 min-w-0 flex-1">
          {/* In the side panel the pane's resize handle covers its first 12px,
              so the gutter and its note buttons start past it. */}
          <div
            className={`pr-workspace-scroll h-full overflow-y-auto pb-24 ${compact ? 'pl-3' : ''}`}
            onPointerDownCapture={handleDiffPointerDownCapture}
          >
            {files.map((item) => (
              <PrDiffFile
                key={item.file.path}
                item={item}
                comments={comments}
                annotations={draft.annotations}
                editing={editing}
                editingError={editing?.path === item.file.path ? editingError : null}
                editorActions={editorActions}
                open={expanded.has(item.file.path)}
                active={activePath === item.file.path}
                view={diffView}
                wrap={wrap}
                onToggle={toggle}
                onSectionRef={registerSection}
                onOpenEditor={openEditor}
                onRemoveNote={handleRemoveNote}
              />
            ))}
          </div>
          {noteCount > 0 ? (
            <PrReviewBar
              count={noteCount}
              onSend={
                onSendReview
                  ? () => {
                      sendReview();
                    }
                  : null
              }
              onClear={handleClearNotes}
            />
          ) : null}
        </div>
        <AnimatePresence initial={false}>
          {treeVisible ? (
            <PrFileTree
              key={`${cwd}#${String(number)}`}
              files={diffFiles}
              activePath={activePath}
              viewedFiles={viewedFileSet}
              filter={treeFilter}
              collapsedDirectories={treeCollapsed}
              onFilterChange={setTreeFilter}
              onCollapsedDirectoriesChange={setTreeCollapsed}
              onSelect={jumpTo}
              onToggleViewed={toggleViewed}
            />
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
