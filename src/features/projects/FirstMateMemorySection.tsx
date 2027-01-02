import { useState } from 'react';
import {
  FIRST_MATE_MEMORY_MAX_CHARS,
  countFirstMateMemoryChars,
  type FirstMateMemoryView,
  type FirstMateMigrationOutcome,
  type FirstMateMigrationPreview,
  type ProjectContextChange,
} from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { useBusyAction } from '../../hooks/useBusyAction';
import { TEXTAREA } from './ContextDocView';
import {
  exportProjectPrivateMemory,
  previewProjectMemoryMigration,
  runProjectMemoryMigration,
  undoProjectMemoryMigration,
} from './projectCommands';

type Save = (change: ProjectContextChange, saved?: () => void) => Promise<void>;

export function FirstMateMemorySection({
  projectId,
  memory,
  busy,
  save,
  onMigrated,
}: {
  projectId: string;
  memory: FirstMateMemoryView;
  busy: boolean;
  save: Save;
  onMigrated: () => void;
}) {
  const [draft, setDraft] = useState<{ text: string; version: string }>();
  const [preview, setPreview] = useState<FirstMateMigrationPreview>();
  const [notice, setNotice] = useState<string>();
  const [migrationError, setMigrationError] = useState<string>();
  const migration = useBusyAction();

  const currentChars = draft ? countFirstMateMemoryChars(draft.text) : memory.chars;
  const overLimit = currentChars > memory.maxChars;
  const working = busy || migration.busy;

  const handlePreview = () => {
    void migration.run(async () => {
      setMigrationError(undefined);
      setNotice(undefined);
      try {
        setPreview(await previewProjectMemoryMigration(projectId));
      } catch (failure) {
        setMigrationError(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };

  const handleRunMigration = () => {
    void migration.run(async () => {
      setMigrationError(undefined);
      setNotice(undefined);
      try {
        const outcome = await runProjectMemoryMigration(projectId);
        setPreview(undefined);
        setNotice(formatMigrationOutcome(outcome));
        onMigrated();
      } catch (failure) {
        setMigrationError(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };

  const handleExport = () => {
    void migration.run(async () => {
      setMigrationError(undefined);
      setNotice(undefined);
      try {
        setNotice(formatMigrationOutcome(await exportProjectPrivateMemory(projectId)));
      } catch (failure) {
        setMigrationError(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };

  const handleUndoMigration = () => {
    void migration.run(async () => {
      setMigrationError(undefined);
      setNotice(undefined);
      try {
        const outcome = await undoProjectMemoryMigration(projectId);
        setPreview(undefined);
        setNotice(formatMigrationOutcome(outcome));
        onMigrated();
      } catch (failure) {
        setMigrationError(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };

  return (
    <section aria-label="First Mate memory" className="space-y-3 rounded-lg bg-raised p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-body font-medium text-primary">Lead private memory</h3>
        <span
          data-testid="first-mate-char-count"
          className={`tabular-nums text-caption ${overLimit ? 'text-danger' : 'text-muted'}`}
        >
          {currentChars.toLocaleString()} / {memory.maxChars.toLocaleString()} chars
        </span>
      </div>

      <p className="text-body text-muted">This Project&apos;s current lead uses this memory.</p>
      <p className="break-all text-caption text-secondary">{memory.displayPath}</p>

      {memory.problem && (
        <p role="alert" className="break-words text-caption text-danger">
          {memory.problem}
        </p>
      )}
      {overLimit && (
        <p role="alert" className="text-caption text-danger">
          Exceeds the {FIRST_MATE_MEMORY_MAX_CHARS.toLocaleString()}-character limit (headings,
          spaces, and newlines are counted). Shorten the text before saving.
        </p>
      )}
      {memory.privateArchiveCount !== undefined && memory.privateArchiveCount > 0 && (
        <p className="text-caption text-muted">
          {memory.privateArchiveCount.toLocaleString()} legacy item(s) preserved privately for
          review.
        </p>
      )}

      {!draft ? (
        <div className="space-y-3">
          <p
            data-testid="first-mate-memory-body"
            className={`whitespace-pre-wrap break-words text-body ${
              memory.content ? 'text-primary' : 'text-muted'
            }`}
          >
            {memory.content || 'Nothing saved in FirstMateMemory.md yet.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={working}
              onClick={() => {
                setDraft({ text: memory.content, version: memory.version });
              }}
            >
              Edit
            </Button>
            {memory.migrationNeeded && (
              <Button size="sm" disabled={working} onClick={handlePreview}>
                {migration.busy ? 'Checking…' : 'Preview legacy migration'}
              </Button>
            )}
            {memory.content || memory.privateArchiveCount ? (
              <Button size="sm" variant="ghost" disabled={working} onClick={handleExport}>
                Export private backup
              </Button>
            ) : null}
            {memory.canUndoMigration && (
              <Button size="sm" variant="ghost" disabled={working} onClick={handleUndoMigration}>
                Undo migration
              </Button>
            )}
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (working || overLimit) return;
            void save(
              { kind: 'first-mate-memory', text: draft.text, baseVersion: draft.version },
              () => {
                setDraft(undefined);
              },
            );
          }}
        >
          <textarea
            aria-label="Lead private memory (FirstMateMemory.md)"
            autoFocus
            rows={10}
            className={TEXTAREA}
            placeholder="Write long-term lead context, coordination decisions, and handoff notes (up to 2,000 characters)."
            value={draft.text}
            disabled={working}
            onChange={(event) => {
              setDraft({ ...draft, text: event.target.value });
            }}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={working}
              onClick={() => {
                setDraft(undefined);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={working || overLimit}>
              Save
            </Button>
          </div>
        </form>
      )}

      {migrationError && (
        <p role="alert" className="break-words text-caption text-danger">
          {migrationError}
        </p>
      )}
      {notice && (
        <p role="status" className="break-words text-caption text-secondary">
          {notice}
        </p>
      )}

      {preview && (
        <div className="space-y-2 rounded-md bg-elevated p-3 text-caption text-secondary">
          <p className="font-medium text-primary">Legacy migration preview</p>
          {preview.projects.map((item) => (
            <div key={item.projectId} className="space-y-1">
              <p className="text-primary">
                {item.projectName} → {item.targetDisplayPath}
              </p>
              <p className="tabular-nums text-muted">
                {item.leadRulesCount} lead rule(s) · {item.privateHandoffNotes.length} private
                handoff(s) · {item.charCount.toLocaleString()} / {item.maxChars.toLocaleString()}{' '}
                chars
                {item.overLimit ? ' · Over limit · Review required' : ''}
              </p>
              {item.candidateMemory && !item.overLimit && (
                <p className="whitespace-pre-wrap break-words text-body">{item.candidateMemory}</p>
              )}
              {item.uncertainEntries.length > 0 && (
                <details className="text-body">
                  <summary>Items to keep in the private archive</summary>
                  <ul className="space-y-1">
                    {item.uncertainEntries.map(({ id, preview }) => (
                      <li key={id} className="break-words">
                        {preview}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))}
          {preview.unassigned.length > 0 && (
            <p className="text-muted">
              {preview.unassigned.length} unassigned item(s) will be stored privately without being
              discarded.
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={working}
              onClick={() => {
                setPreview(undefined);
              }}
            >
              Close preview
            </Button>
            {preview.needed && (
              <Button size="sm" variant="primary" disabled={working} onClick={handleRunMigration}>
                Migrate legacy memory
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function formatMigrationOutcome(outcome: FirstMateMigrationOutcome): string {
  switch (outcome.status) {
    case 'completed':
      return outcome.skippedOverLimitProjects > 0
        ? 'The legacy memory exceeds 2,000 characters. Shorten it and try again. A copy is in the private archive.'
        : 'Legacy memory migrated.';
    case 'undone':
      return `Restored ${String(outcome.restoredProjects ?? 0)} Project(s) back to the legacy layout.`;
    case 'downgraded':
      return `Private backup saved to ${outcome.backupDisplayPath ?? 'the Project data folder'}.`;
    case 'not-needed':
      return 'No legacy memory entries needed migration.';
    case 'already-completed':
      return 'Legacy memory migration was already completed.';
    case 'rolled-back':
      return outcome.error ?? 'Migration rolled back cleanly.';
  }
}
