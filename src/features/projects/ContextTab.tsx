import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Lock, Plus } from '@droidex/icons';
import type { ProjectContext, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { FoldChevron } from '../../components/ui/Collapse';
import { Row } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { CONTEXT_ICONS, ContextRow } from './ContextRow';
import { PanelSection, PanelText } from './PanelSection';
import { NoteList, type NoteListView } from './NoteList';
import {
  CONTEXT_BUDGET,
  ESTIMATE_NOTE,
  pinNote,
  tokenCount,
  type ContextRead,
} from './projectContext';
import { useProjects } from './client';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';
import { taskName } from './projectNames';

/** Each part of the meter is a step fainter than the one before. */
const shade = (index: number) =>
  `color-mix(in srgb, var(--text) ${String(Math.max(25, 85 - index * 20))}%, var(--elevated))`;

export function ContextTab({
  project,
  context,
  onOpenDoc,
  onOpenFile,
  unfolded,
  onUnfold,
  notesView,
  onNotesView,
  offsetRef,
}: {
  notesView: NoteListView;
  onNotesView: (view: NoteListView) => void;
  /** How far the page is scrolled, so coming back lands where it was left. */
  offsetRef: RefObject<number>;
  /** The task whose files show, held by the panel so coming back finds them. */
  unfolded: string | undefined;
  onUnfold: (taskId: string | undefined) => void;
  project: ProjectView;
  context: ContextRead;
  onOpenDoc: (id: string) => void;
  onOpenFile: (path: string, title: string) => void;
}) {
  const [settings, setSettings] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [startOffset] = useState(() => offsetRef.current);
  const read = context.value !== undefined;
  useLayoutEffect(() => {
    if (read && scrollRef.current) scrollRef.current.scrollTop = startOffset;
  }, [read, startOffset]);
  const value = context.value;
  if (!value)
    return context.error ? (
      <div role="alert" className="flex items-center gap-2 px-5 text-caption text-danger">
        <span className="min-w-0 flex-1 break-words">
          Couldn&apos;t read the context: {context.error}
        </span>
        <Button size="sm" onClick={context.retry}>
          Retry
        </Button>
      </div>
    ) : (
      <p className="px-5 text-body text-muted">Reading…</p>
    );
  const parts = value.every.filter(({ kind }) => kind !== 'note');

  return (
    <>
      <div
        ref={scrollRef}
        data-testid="project-context"
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-6"
        onScroll={(event) => {
          offsetRef.current = event.currentTarget.scrollTop;
        }}
      >
        {context.error && (
          <PanelText muted>Couldn&apos;t refresh, so this may be out of date.</PanelText>
        )}
        <section aria-label="Every task starts with" className="rounded-lg bg-raised p-1">
          <Meter tokens={value.tokens} parts={parts} />
          {value.memoryProblems?.length ? (
            <div className="px-3 py-2 text-caption text-warning">
              <p>{value.memoryProblems.join(' ')}</p>
              <Button
                size="sm"
                onClick={() => {
                  setSettings(true);
                }}
              >
                Open Memory settings
              </Button>
            </div>
          ) : (
            <details className="px-3 py-2 text-caption text-muted">
              <summary className="cursor-pointer">Preview task start memory</summary>
              <p className="whitespace-pre-wrap break-words pt-2 text-secondary">
                {parts
                  .map(({ text }) => text)
                  .filter(Boolean)
                  .join('\n\n')}
              </p>
            </details>
          )}
          <div className="mt-2">
            {parts
              .filter(({ kind }) => kind !== 'note')
              .map((item) => {
                const Icon = CONTEXT_ICONS[item.kind];
                return (
                  <Row
                    key={item.kind}
                    icon={<Icon className="size-icon-sm" />}
                    label={item.title}
                    meta={`${tokenCount(item.tokens)} tokens`}
                    data-panel-trigger={`doc:${item.kind}`}
                    onClick={() => {
                      onOpenDoc(item.kind);
                    }}
                  />
                );
              })}
          </div>
        </section>
        <section aria-label="Opened when a task needs it" className="pt-4">
          <div className="flex items-center justify-between gap-2 px-3 pb-2">
            <h3 className="min-w-0 truncate text-label text-muted">Opened when a task needs it</h3>
            <Tooltip label="Add a note">
              <Button
                className="-mr-2"
                variant="ghost"
                size="sm"
                icon={Plus}
                aria-label="Add a note"
                data-panel-trigger="doc:new"
                onClick={() => {
                  onOpenDoc('new');
                }}
              />
            </Tooltip>
          </div>
          <NoteList
            project={project}
            notes={value.notes}
            view={notesView}
            onView={onNotesView}
            scrollRef={scrollRef}
            startOffset={startOffset}
            onOpen={onOpenDoc}
            onPin={(path, pinned) => {
              pinNote(project.id, context, path, pinned);
            }}
          />
        </section>
        {value.tasks.length > 0 && (
          <PanelSection title="Kept inside one task">
            {value.tasks.map(({ taskId, files }) => {
              const open = unfolded === taskId;
              const title = taskName(project, taskId);
              return (
                <div key={taskId}>
                  <Row
                    label={title}
                    meta={files.length === 1 ? '1 file' : `${String(files.length)} files`}
                    trailing={<FoldChevron open={open} />}
                    aria-expanded={open}
                    onClick={() => {
                      onUnfold(open ? undefined : taskId);
                    }}
                  />
                  {open &&
                    files.map((file) => {
                      const worker = project.tasks
                        .find((task) => task.id === taskId)
                        ?.workers.find((entry) => entry.id === file.workerId);
                      const name =
                        file.temporary === 'ended'
                          ? 'Brief · expired requirement'
                          : file.temporary === 'active'
                            ? 'Brief · temporary requirement'
                            : file.kind === 'brief'
                              ? 'Brief'
                              : 'Handoff';
                      const label = worker ? `${name}, ${worker.title}` : name;
                      return (
                        <div key={file.path} className="pl-4">
                          <ContextRow
                            icon={CONTEXT_ICONS.note}
                            title={label}
                            updatedAt={file.updatedAt}
                            tokens={file.tokens}
                            trigger={`file:${file.path}`}
                            onOpen={() => {
                              onOpenFile(file.path, `${label} · ${title}`);
                            }}
                          />
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </PanelSection>
        )}
      </div>
      <Readers
        project={project}
        onAccess={() => {
          setSettings(true);
        }}
      />
      {settings && (
        <ProjectSettingsDialog
          project={project}
          page={value.memoryProblems?.length ? 'memory' : 'access'}
          onClose={() => {
            setSettings(false);
          }}
        />
      )}
    </>
  );
}

/** How much every task has read before its first step, and what makes it up. */
function Meter({ tokens, parts }: { tokens: number; parts: ProjectContext['every'] }) {
  const over = tokens > CONTEXT_BUDGET;
  const scale = Math.max(CONTEXT_BUDGET, tokens);
  return (
    <div className="px-2 pt-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h3 className="text-body-strong text-primary">Every task starts with</h3>
        <Tooltip label={ESTIMATE_NOTE}>
          <span
            tabIndex={0}
            className={`text-caption tabular-nums ${over ? 'text-warning' : 'text-muted'}`}
          >
            About {tokenCount(tokens)} of {tokenCount(CONTEXT_BUDGET)} tokens
          </span>
        </Tooltip>
      </div>
      <div aria-hidden="true" className="mt-2 flex h-2 overflow-hidden rounded-full bg-active">
        {parts.map((item, index) => (
          <span
            key={item.path ?? item.kind}
            className="h-full"
            style={{ width: `${String((item.tokens / scale) * 100)}%`, background: shade(index) }}
          />
        ))}
      </div>
      {over && (
        <p className="pt-2 text-caption text-warning">
          That leaves tasks less room to work. Unpin what only some of them need.
        </p>
      )}
    </div>
  );
}

/** Who outside can read what is above, always in view under it. */
function Readers({ project, onAccess }: { project: ProjectView; onAccess: () => void }) {
  const { projects } = useProjects();
  return (
    <footer className="flex shrink-0 items-center gap-2 py-2 pl-5 pr-2">
      <Lock aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
      <p className="min-w-0 flex-1 text-body text-secondary">{readers(project, projects)}</p>
      <Button variant="ghost" size="sm" onClick={onAccess}>
        Access
      </Button>
    </footer>
  );
}

function readers(project: ProjectView, projects: readonly ProjectView[]): string {
  const { access } = project;
  const bots = Object.keys(access?.bots ?? {}).length;
  const shut = access?.closedBots?.length ?? 0;
  const count = (n: number) => (n === 1 ? 'one Bot' : `${String(n)} Bots`);
  const names = [
    ...projects.filter(({ id }) => access && id in access.projects).map(({ name }) => name),
    ...(access?.otherBots
      ? [shut ? `every Bot but ${count(shut)}` : 'every Bot']
      : bots
        ? [count(bots)]
        : []),
  ];
  return names.length
    ? `Also open to ${new Intl.ListFormat('en').format(names)}`
    : `Shared with no one outside ${project.name}`;
}
