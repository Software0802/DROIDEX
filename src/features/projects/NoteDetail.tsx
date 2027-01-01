import { useCallback, useState, type ReactNode } from 'react';
import type { ProjectContextNote, ProjectView } from '@droidex/protocol';
import { MessageBody } from '../../components/MessageBody';
import { Button } from '../../components/ui/Button';
import { readProjectFile } from './projectCommands';
import { noteTime } from './projectContext';
import { useProjectRead } from './useProjectRead';

/** A note's title, where it came from, what it weighs, then its words. */
export function NoteDetail({
  project,
  note,
  editor,
}: {
  project: ProjectView;
  note: ProjectContextNote;
  /** The form that takes the words' place, for a note the user wrote. */
  editor: (done: () => void) => ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <article className="flex flex-col gap-4 pt-1">
      <header className="flex flex-col gap-2">
        <h3 className="break-words text-heading text-primary">{note.title}</h3>
        <p className="text-caption text-muted">
          {[note.by, noteTime(note.updatedAt)].filter(Boolean).join(' · ')}
        </p>
        <p className="text-caption tabular-nums text-muted">
          About {note.tokens.toLocaleString('en')} tokens
        </p>
      </header>
      {editing && note.yours ? (
        editor(() => {
          setEditing(false);
        })
      ) : (
        <>
          {note.body === '' ? (
            <p className="text-body text-muted">This note has no text.</p>
          ) : (
            <div className="rounded-lg bg-surface p-4 [&_.md-shell]:text-body [&_.md-shell]:text-secondary">
              {note.body === undefined ? (
                <FileText project={project} path={note.path} />
              ) : (
                <MessageBody text={note.body} live={false} />
              )}
            </div>
          )}
          {note.yours && (
            <Button
              size="sm"
              className="self-start"
              onClick={() => {
                setEditing(true);
              }}
            >
              Edit
            </Button>
          )}
        </>
      )}
    </article>
  );
}

/** The Plan's words, which the context does not carry. */
function FileText({ project, path }: { project: ProjectView; path: string }) {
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
