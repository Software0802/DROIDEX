import { useCallback, useState, type SyntheticEvent } from 'react';
import { Trash } from '@droidex/icons';
import type { ProjectContext, ProjectContextChange, ProjectView } from '@droidex/protocol';
import { MessageBody } from '../../components/MessageBody';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { useBusyAction } from '../../hooks/useBusyAction';
import { formatRelativeTime } from '../../lib/time';
import { PanelText } from './PanelSection';
import { changeProjectContext, readProjectFile } from './projectCommands';
import { tokenCount, type ContextRead } from './projectContext';
import { useProjectRead } from './useProjectRead';

const BODY = 'min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-1 text-body';
export const TEXTAREA =
  'w-full resize-y rounded-md bg-field px-3 py-2 text-body text-primary placeholder:text-muted';

/** The name of a document view: `instructions`, `memory`, `index`, `new` or a file's path. */
export function contextDocTitle(id: string): string {
  if (id === 'instructions') return 'Instructions';
  if (id === 'memory') return 'Memory';
  if (id === 'index') return 'What it can open';
  if (id === 'new') return 'New note';
  return id === 'PLAN.md' ? 'Plan' : 'Note';
}

/** One document of the Project's context, and who reads it. */
export function ContextDocView({
  project,
  context,
  id,
  onDone,
}: {
  project: ProjectView;
  context: ContextRead;
  id: string;
  /** Leaves the view, once a new note is saved. */
  onDone: () => void;
}) {
  const { busy, run } = useBusyAction();
  const [error, setError] = useState<string>();
  const save = async (change: ProjectContextChange, saved?: () => void) => {
    await run(async () => {
      setError(undefined);
      try {
        await changeProjectContext(project.id, change);
        context.retry();
        saved?.();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };
  const failure = error ?? context.error;
  const value = context.value;
  return (
    <div data-testid="project-context-doc" className={BODY}>
      {failure && (
        <p role="alert" className="pb-2 text-danger">
          {failure}
        </p>
      )}
      {id === 'new' ? (
        <NoteEditor
          title=""
          body=""
          busy={busy}
          onCancel={onDone}
          onSave={(title, body) => save({ kind: 'note', title, body }, onDone)}
        />
      ) : !value ? (
        <p className="text-muted">{context.error ? '' : 'Reading…'}</p>
      ) : (
        <Doc project={project} context={value} id={id} busy={busy} save={save} />
      )}
    </div>
  );
}

function Doc({
  project,
  context,
  id,
  busy,
  save,
}: {
  project: ProjectView;
  context: ProjectContext;
  id: string;
  busy: boolean;
  save: (change: ProjectContextChange, saved?: () => void) => Promise<void>;
}) {
  const item = context.every.find((entry) => (entry.path ?? entry.kind) === id);
  const note = context.notes.find((entry) => entry.path === id);
  const tokens = item?.tokens ?? note?.tokens;
  const updatedAt = item?.updatedAt ?? note?.updatedAt;
  const from = [
    note?.by ?? item?.by,
    updatedAt !== undefined && formatRelativeTime(updatedAt),
    tokens !== undefined && tokens > 0 && `about ${tokenCount(tokens)} tokens`,
  ]
    .filter(Boolean)
    .join(' · ');
  const [editing, setEditing] = useState(false);
  if (!item && !note) return <p className="text-muted">This is no longer in the Project.</p>;

  return (
    <>
      <p className="text-caption text-muted">{from}</p>
      <p className="pb-3 text-caption text-muted">
        {item ? 'Every task reads this first.' : 'A task opens this when it needs it.'}
      </p>
      {id === 'memory' ? (
        <Memory notes={context.memory} busy={busy} save={save} />
      ) : id === 'instructions' && context.teamVersion !== undefined ? (
        <Instructions
          text={context.instructions}
          version={context.teamVersion}
          busy={busy}
          save={save}
        />
      ) : id === 'instructions' || id === 'index' ? (
        <p className="whitespace-pre-wrap break-words text-primary">{item?.text}</p>
      ) : editing && note?.yours ? (
        <NoteEditor
          title={note.title}
          body={note.body ?? ''}
          busy={busy}
          onCancel={() => {
            setEditing(false);
          }}
          onSave={(title, body) =>
            save({ kind: 'note', path: id, title, body, baseVersion: note.version }, () => {
              setEditing(false);
            })
          }
        />
      ) : (
        <>
          {note?.yours && (
            <Button
              size="sm"
              onClick={() => {
                setEditing(true);
              }}
            >
              Edit
            </Button>
          )}
          <NoteText project={project} path={id} />
        </>
      )}
    </>
  );
}

function NoteText({ project, path }: { project: ProjectView; path: string }) {
  const read = useCallback((id: string) => readProjectFile(id, path), [path]);
  const file = useProjectRead(project.id, project.updatedAt, read);
  if (file.value) return <MessageBody text={file.value.content} live={false} />;
  if (!file.error) return <p className="text-muted">Opening…</p>;
  return (
    <div role="alert" className="flex items-center gap-2 text-caption text-danger">
      <span className="min-w-0 flex-1 break-words">Couldn&apos;t read it: {file.error}</span>
      <Button size="sm" onClick={file.retry}>
        Retry
      </Button>
    </div>
  );
}

export function Instructions({
  text,
  version,
  busy,
  save,
}: {
  text: string;
  version: string;
  busy: boolean;
  save: (change: ProjectContextChange, saved?: () => void) => Promise<void>;
}) {
  // The version the words were read at, so a newer TEAM.md refuses the save.
  const [draft, setDraft] = useState<{ text: string; version: string }>();
  if (!draft)
    return (
      <>
        <p
          className={`whitespace-pre-wrap break-words pb-3 ${text ? 'text-primary' : 'text-muted'}`}
        >
          {text || 'Nothing written yet.'}
        </p>
        <Button
          size="sm"
          onClick={() => {
            setDraft({ text, version });
          }}
        >
          Edit
        </Button>
      </>
    );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save({ kind: 'instructions', text: draft.text, baseVersion: draft.version }, () => {
          setDraft(undefined);
        });
      }}
    >
      <textarea
        aria-label="Instructions, one a line"
        autoFocus
        rows={10}
        className={TEXTAREA}
        placeholder="What should every task know? One a line."
        value={draft.text}
        onChange={(event) => {
          setDraft({ ...draft, text: event.target.value });
        }}
      />
      <Actions
        busy={busy}
        onCancel={() => {
          setDraft(undefined);
        }}
      />
    </form>
  );
}

export function Memory({
  notes,
  busy,
  save,
}: {
  notes: readonly string[];
  busy: boolean;
  save: (change: ProjectContextChange, saved?: () => void) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const add = (event: SyntheticEvent) => {
    event.preventDefault();
    if (!text.trim() || busy) return;
    void save({ kind: 'remember', text: text.trim() }, () => {
      setText('');
    });
  };
  return (
    <>
      <form onSubmit={add} className="flex items-center gap-2 pb-2">
        <div className="min-w-0 flex-1">
          <Input
            aria-label="Something to remember"
            variant="compact"
            placeholder="Something every task should know"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </div>
        <Button type="submit" disabled={!text.trim() || busy}>
          Remember
        </Button>
      </form>
      {notes.length === 0 ? (
        <PanelText muted>Nothing yet. The team notes what later tasks should know.</PanelText>
      ) : (
        <ul className="-mx-3 flex flex-col">
          {notes.map((note) => (
            <li key={note} className="flex items-start gap-2 pr-2">
              <div className="min-w-0 flex-1">
                <PanelText>{note}</PanelText>
              </div>
              <Button
                variant="ghost"
                size="sm"
                icon={Trash}
                aria-label={`Forget: ${note}`}
                disabled={busy}
                onClick={() => {
                  void save({ kind: 'forget', text: note });
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function NoteEditor({
  title: startTitle,
  body: startBody,
  busy,
  onSave,
  onCancel,
}: {
  title: string;
  body: string;
  busy: boolean;
  onSave: (title: string, body: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(startTitle);
  const [body, setBody] = useState(startBody);
  const ready = !!title.trim() && !!body.trim();
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) void onSave(title.trim(), body.trim());
      }}
    >
      <Field label="Title">
        <Input
          autoFocus
          variant="compact"
          maxLength={120}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
      </Field>
      <textarea
        aria-label="Note"
        rows={12}
        className={TEXTAREA}
        placeholder="What should the team know?"
        value={body}
        onChange={(event) => {
          setBody(event.target.value);
        }}
      />
      <Actions busy={busy} disabled={!ready} onCancel={onCancel} />
    </form>
  );
}

function Actions({
  busy,
  disabled = false,
  onCancel,
}: {
  busy: boolean;
  disabled?: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" size="sm" loading={busy} disabled={disabled}>
        Save
      </Button>
    </div>
  );
}
