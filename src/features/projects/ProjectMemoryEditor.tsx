import { useId, useState } from 'react';
import { ChevronDown, FileText, Trash } from '@droidex/icons';
import {
  PROJECT_MEMORY_CATEGORIES,
  PROJECT_MEMORY_ENTRY_GUIDE_BYTES,
  PROJECT_MEMORY_LINE_LIMIT,
  PROJECT_MEMORY_TITLE_LIMIT,
  PROJECT_MEMORY_TITLE_BYTES,
  memoryBytes,
  isProjectMemorySummary,
  projectMemoryText,
  type ProjectMemoryCategory,
  type ProjectMemoryFields,
} from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Collapse, FoldChevron } from '../../components/ui/Collapse';
import { Dialog, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { Row } from '../../components/ui/Row';

const LABELS = {
  rule: 'Rule',
  decision: 'Decision',
  preference: 'Preference',
  environment: 'Environment',
};
const TEXTAREA =
  'w-full resize-y rounded-md bg-field px-3 py-2 text-body text-primary placeholder:text-muted';

function SourceText({ text }: { text: string }) {
  return (
    <div className="whitespace-pre-wrap break-words rounded-lg bg-surface p-4 text-body text-secondary">
      {text}
    </div>
  );
}

function SourceFold({ text, label }: { text: string; label: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="-mx-3">
      <Row
        label={label}
        icon={<FileText className="size-icon-md" />}
        trailing={<FoldChevron open={open} />}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
        }}
      />
      <Collapse open={open}>
        <div id={id} className="px-3 pt-2">
          <SourceText text={text} />
        </div>
      </Collapse>
    </div>
  );
}

export function CaptureMemory({
  draft,
  onDraft,
  onPrepare,
  onCancel,
}: {
  draft: string;
  onDraft: (value: string) => void;
  onPrepare: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  return (
    <form
      className="space-y-4 px-5 pb-6 pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) onPrepare();
      }}
    >
      <p className="text-body text-secondary">
        One sentence is enough. You can edit the suggested title, summary, and category before
        saving.
      </p>
      <div className="space-y-2">
        <label className="block text-label text-secondary" htmlFor={id}>
          What should this project remember?
        </label>
        <textarea
          id={id}
          className={TEXTAREA}
          rows={3}
          maxLength={100_000}
          value={draft}
          autoFocus
          onChange={(event) => {
            onDraft(event.target.value);
          }}
          placeholder="Write a rule, decision, preference, or environment detail"
        />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onCancel} variant="ghost">
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!draft.trim()}>
          Prepare memory
        </Button>
      </div>
    </form>
  );
}

export function OriginalMemory({
  title,
  meta,
  text,
  onPrepare,
}: {
  title: string;
  meta: string;
  text: string;
  onPrepare: () => void;
}) {
  return (
    <div className="space-y-4 px-5 pb-6 pt-3">
      <div className="space-y-1">
        <h3 className="text-heading text-primary">{title}</h3>
        <p className="text-caption text-muted">{meta}</p>
      </div>
      <SourceText text={text} />
      <div className="flex items-center justify-between gap-3">
        <p className="text-caption text-muted">Needs formatting</p>
        <Button variant="primary" onClick={onPrepare}>
          Prepare format
        </Button>
      </div>
    </div>
  );
}

export function EditMemory({
  kind,
  fields,
  original,
  busy,
  onFields,
  onCancel,
  onSave,
  onDelete,
}: {
  kind: 'review' | 'tidy' | 'edit';
  fields: ProjectMemoryFields;
  original?: string;
  busy: boolean;
  onFields: (fields: ProjectMemoryFields) => void;
  onCancel: () => void;
  onSave: () => void;
  onDelete?: () => void;
}) {
  const bodyId = useId();
  const categoryId = useId();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const tooLong = projectMemoryText(fields).length > PROJECT_MEMORY_LINE_LIMIT;
  const tooManySentences = !isProjectMemorySummary(fields.body);
  const badTitle = /[:：]/.test(fields.title);
  const titleBytes = memoryBytes(fields.title.trim());
  const ready =
    Boolean(fields.title.trim() && fields.body.trim()) &&
    !tooLong &&
    !tooManySentences &&
    !badTitle &&
    titleBytes <= PROJECT_MEMORY_TITLE_BYTES;
  const introduction =
    kind === 'tidy'
      ? 'Review the suggested format. The original stays available after you save.'
      : kind === 'review'
        ? 'Review the suggested title, summary, and category before saving.'
        : null;
  return (
    <>
      <form
        className="space-y-4 px-5 pb-6 pt-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !busy) onSave();
        }}
      >
        {introduction && <p className="text-body text-secondary">{introduction}</p>}
        <Field
          label={`Title · ${String(titleBytes)} / ${String(PROJECT_MEMORY_TITLE_BYTES)} B`}
          error={badTitle ? 'Leave the colon out of the title.' : undefined}
        >
          <Input
            autoFocus
            value={fields.title}
            maxLength={PROJECT_MEMORY_TITLE_LIMIT}
            onChange={(event) => {
              onFields({ ...fields, title: event.target.value });
            }}
            required
          />
        </Field>
        <div className="space-y-2">
          <label className="block text-label text-secondary" htmlFor={bodyId}>
            Summary
          </label>
          <textarea
            className={TEXTAREA}
            id={bodyId}
            rows={3}
            value={fields.body}
            aria-describedby={bodyId + '-hint'}
            onChange={(event) => {
              onFields({ ...fields, body: event.target.value });
            }}
            required
          />
          <p
            className={`text-caption ${tooLong || tooManySentences ? 'text-danger' : 'text-muted'}`}
            id={bodyId + '-hint'}
          >
            {tooLong
              ? 'Keep the title and summary within 300 characters.'
              : `Use one or two sentences. ${String(memoryBytes(projectMemoryText(fields)))} B for this entry, ${String(PROJECT_MEMORY_ENTRY_GUIDE_BYTES)} B suggested.`}
          </p>
        </div>
        <div className="max-w-52 space-y-2">
          <label className="block text-label text-secondary" htmlFor={categoryId}>
            Category
          </label>
          <div className="relative">
            <select
              id={categoryId}
              value={fields.category}
              onChange={(event) => {
                const category: ProjectMemoryCategory | undefined = PROJECT_MEMORY_CATEGORIES.find(
                  (value) => value === event.target.value,
                );
                if (category) onFields({ ...fields, category });
              }}
              className="h-control-md w-full appearance-none rounded-md bg-elevated px-3 pr-8 text-body text-primary hover:bg-active"
            >
              {PROJECT_MEMORY_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {LABELS[category]}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden="true"
              className="pointer-events-none absolute right-3 top-1/2 size-icon-sm -translate-y-1/2 text-muted"
            />
          </div>
        </div>
        {original && (
          <SourceFold
            text={original}
            label={kind === 'review' ? 'Your original sentence' : 'Original text'}
          />
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
          {onDelete && (
            <Button
              variant="ghost"
              size="sm"
              className="mr-auto"
              icon={Trash}
              disabled={busy}
              onClick={() => {
                setConfirmDelete(true);
              }}
            >
              Delete
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            {kind === 'review' ? 'Back to draft' : 'Cancel'}
          </Button>
          <Button variant="primary" type="submit" disabled={!ready || busy}>
            {kind === 'tidy' ? 'Save format' : kind === 'edit' ? 'Save changes' : 'Save memory'}
          </Button>
        </div>
      </form>
      {confirmDelete && onDelete && (
        <Dialog
          onClose={() => {
            setConfirmDelete(false);
          }}
        >
          <DialogTitle>Delete this memory?</DialogTitle>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setConfirmDelete(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmDelete(false);
                onDelete();
              }}
            >
              Delete memory
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
