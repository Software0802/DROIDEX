import { useEffect, useId, type ReactNode, type RefObject } from 'react';
import { Pencil, Trash } from '@droidex/icons';

import { CompactComposer } from '../../../components/composer/CompactComposer';
import { Button } from '../../../components/ui/Button';
import { Tooltip } from '../../../components/ui/Tooltip';
import type { DiffLineTarget } from '../../../components/environment/DiffBody';
import { diffLineAnchorKey, type DiffLineSide } from '../../../lib/unifiedDiff';
import type { PrComment } from '../../../types/vcs';
import type { PrLineAnnotation } from '../lib/prAnnotations';
import { PrInlineComment } from './PrInlineComment';
import './pullRequest.css';

const MAX_HEIGHT = 160;

// What the inline editor is annotating: the line, whether it edits an
// existing note or drafts a new one, the in-progress text, and whether a
// refused save has surfaced inline validation.
export interface PrAnnotationEditingState {
  path: string;
  target: DiffLineTarget;
  annotationId: string | null;
  body: string;
  showValidation: boolean;
}

export interface PrAnnotationEditorActions {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onChangeBody: (body: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onBlurEmpty: () => void;
}

// The inline note editor, anchored under the diff line it annotates: the same
// small composer as design mode's quick prompt. Enter saves, Shift+Enter adds
// a line, Escape or Cancel backs out, and focus leaving an empty editor closes it.
function PrAnnotationEditor({
  body,
  line,
  submitLabel,
  error,
  textareaRef,
  onChange,
  onSave,
  onCancel,
  onBlurEmpty,
}: {
  body: string;
  line: number;
  submitLabel: string;
  error: string | null;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (body: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onBlurEmpty: () => void;
}) {
  const errorId = useId();

  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, [textareaRef]);

  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    if (error) {
      node.setAttribute('aria-invalid', 'true');
      node.setAttribute('aria-describedby', errorId);
    } else {
      node.removeAttribute('aria-invalid');
      node.removeAttribute('aria-describedby');
    }
  }, [error, errorId, textareaRef]);

  return (
    <div
      data-pr-note-editor
      className="pr-note-enter"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.key === 'Process') {
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
      onBlur={(event) => {
        if (body.trim() || event.currentTarget.contains(event.relatedTarget)) return;
        onBlurEmpty();
      }}
    >
      <CompactComposer
        textareaRef={textareaRef}
        value={body}
        onChange={onChange}
        onSend={onSave}
        onEscape={onCancel}
        canSend={body.trim().length > 0}
        placeholder={`Add a note on line ${String(line)}`}
        label={`Note on line ${String(line)}`}
        sendLabel={submitLabel}
        maxHeight={MAX_HEIGHT}
        status={
          <Button variant="ghost" size="sm" shape="round" onClick={onCancel}>
            Cancel
          </Button>
        }
      />
      {error ? (
        <p id={errorId} role="alert" className="px-3.5 pt-2 text-caption tabular-nums text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

// A saved annotation, right under the line it is on. The note belongs to the
// reader, not the pull request, so there is no byline: just the prose.
function PrAnnotationCard({
  annotation,
  onEdit,
  onRemove,
}: {
  annotation: PrLineAnnotation;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="group flex items-start gap-2 rounded-lg bg-elevated py-1.5 pr-1.5 pl-3.5">
      <p className="min-w-0 flex-1 py-1 text-body whitespace-pre-wrap text-primary">
        {annotation.body}
      </p>
      {/* Hover-revealed, but the space is reserved so the note never reflows. */}
      <span className="flex shrink-0 items-center gap-1 transition-opacity can-hover:opacity-0 duration-quick can-hover:pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
        <Tooltip label="Edit note">
          <Button
            variant="ghost"
            size="sm"
            icon={Pencil}
            aria-label={`Edit note on line ${String(annotation.line)}`}
            onClick={onEdit}
          />
        </Tooltip>
        <Tooltip label="Delete note">
          <Button
            variant="ghost"
            size="sm"
            icon={Trash}
            aria-label={`Delete note on line ${String(annotation.line)}`}
            onClick={onRemove}
          />
        </Tooltip>
      </span>
    </div>
  );
}

function isCommentAtLine(comment: PrComment, side: DiffLineSide, line: number): boolean {
  return comment.line === line && (comment.side === 'LEFT' ? 'old' : 'new') === side;
}

function isNoteAtLine(note: PrLineAnnotation, side: DiffLineSide, line: number): boolean {
  return diffLineAnchorKey(note.side, note.line) === diffLineAnchorKey(side, line);
}

function isEditingAtLine(
  editing: PrAnnotationEditingState | null,
  path: string,
  side: DiffLineSide,
  line: number,
): editing is PrAnnotationEditingState {
  return (
    editing?.path === path &&
    diffLineAnchorKey(editing.target.side, editing.target.line) === diffLineAnchorKey(side, line)
  );
}

// The content anchored under one line: GitHub's inline comments first (they
// were there first), then the reader's own notes, the open editor last.
export function PrAnchoredContent({
  side,
  line,
  path,
  annotations,
  comments,
  editing,
  editingError,
  editorActions,
  onEditNote,
  onRemoveNote,
}: {
  side: DiffLineSide;
  line: number;
  path: string;
  annotations: PrLineAnnotation[];
  comments: PrComment[];
  editing: PrAnnotationEditingState | null;
  editingError: string | null;
  editorActions: PrAnnotationEditorActions;
  onEditNote: (note: PrLineAnnotation) => void;
  onRemoveNote: (id: string) => void;
}) {
  const pieces: ReactNode[] = [];
  for (const comment of comments) {
    if (!isCommentAtLine(comment, side, line)) continue;
    pieces.push(<PrInlineComment key={`c-${comment.id}`} comment={comment} />);
  }
  for (const note of annotations) {
    if (!isNoteAtLine(note, side, line)) continue;
    if (editing?.annotationId === note.id || isEditingAtLine(editing, path, side, line)) continue;
    pieces.push(
      <PrAnnotationCard
        key={`n-${note.id}`}
        annotation={note}
        onEdit={() => {
          onEditNote(note);
        }}
        onRemove={() => {
          onRemoveNote(note.id);
        }}
      />,
    );
  }
  if (isEditingAtLine(editing, path, side, line)) {
    const hasExisting =
      editing.annotationId !== null || annotations.some((note) => isNoteAtLine(note, side, line));
    pieces.push(
      <PrAnnotationEditor
        key={`editor-${editing.path}-${diffLineAnchorKey(editing.target.side, editing.target.line)}`}
        body={editing.body}
        line={editing.target.line}
        submitLabel={hasExisting ? 'Save note' : 'Add note'}
        error={editingError}
        textareaRef={editorActions.textareaRef}
        onChange={editorActions.onChangeBody}
        onSave={editorActions.onSave}
        onCancel={editorActions.onCancel}
        onBlurEmpty={editorActions.onBlurEmpty}
      />,
    );
  }
  if (pieces.length === 0) return null;
  return <div className="space-y-2">{pieces}</div>;
}
