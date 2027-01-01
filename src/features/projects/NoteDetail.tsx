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
          <NoteWords project={project} note={note} />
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

/** What the file holds under the `by` line and the title shown above. */
const HEADING = /^(?:by .+?, .*\n\s*)?(?:# +.*(?:\n|$))?/;

/** The words, read when the note opens; only the user's own come with the list. */
function NoteWords({ project, note }: { project: ProjectView; note: ProjectContextNote }) {
  const { path, body } = note;
  const read = useCallback(
    async (id: string) => {
      if (body !== undefined) return body;
      const { content } = await readProjectFile(id, path);
      return path === 'PLAN.md' ? content : content.replace(HEADING, '').trim();
    },
    [path, body],
  );
  const words = useProjectRead(project.id, project.updatedAt, read);
  const text = body ?? words.value;
  if (text === '') return <p className="text-body text-muted">This note has no text.</p>;
  return (
    <div className="rounded-lg bg-surface p-4 [&_.md-shell]:text-body [&_.md-shell]:text-secondary">
      {text !== undefined ? (
        <MessageBody text={text} live={false} />
      ) : words.error ? (
        <div role="alert" className="flex items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">Couldn&apos;t read it: {words.error}</span>
          <Button size="sm" onClick={words.retry}>
            Retry
          </Button>
        </div>
      ) : (
        <p className="text-muted">Opening…</p>
      )}
    </div>
  );
}
