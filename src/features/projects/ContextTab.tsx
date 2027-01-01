import { useEffect, useRef, useState } from 'react';
import { Lock, Pin, PinOff, Plus } from '@droidex/icons';
import type { ProjectContext, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Row, RowCaret } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { toast } from '../../lib/toast';
import { CONTEXT_ICONS, ContextRow } from './ContextRow';
import { PanelSection, PanelText } from './PanelSection';
import { changeProjectContext } from './projectCommands';
import { CONTEXT_BUDGET, ESTIMATE_NOTE, tokenCount, type ContextRead } from './projectContext';
import { useProjects } from './client';
import { ProjectSettingsDialog } from './ProjectSettingsDialog';
import { taskName } from './projectNames';

/** Each part of the meter is a step fainter than the one before. */
const swatch = (index: number) => Math.max(0.25, 1 - index * 0.2);

/** Everything the Project knows, by who reads it: every task, a task that asks, or one task alone. */
export function ContextTab({
  project,
  context,
  onOpenDoc,
  onOpenFile,
  unfolded,
  onUnfold,
}: {
  /** The task whose files show, held by the panel so coming back finds them. */
  unfolded: string | undefined;
  onUnfold: (taskId: string | undefined) => void;
  project: ProjectView;
  context: ContextRead;
  onOpenDoc: (id: string) => void;
  onOpenFile: (path: string, title: string) => void;
}) {
  const [settings, setSettings] = useState(false);
  // Pinning moves a row to another list; focus follows the button that did it.
  const moved = useRef<{ path: string; pinned: boolean }>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const notes = context.value?.notes;
  useEffect(() => {
    const want = moved.current;
    if (!want || !notes?.some((n) => n.path === want.path && n.pinned === want.pinned)) return;
    moved.current = undefined;
    if (document.activeElement === document.body)
      list.current?.querySelector<HTMLElement>(`[data-pin="${want.path}"]`)?.focus();
  }, [notes]);

  const setPinned = (path: string, pinned: boolean) => {
    moved.current = { path, pinned };
    changeProjectContext(project.id, { kind: 'pin', path, pinned }).then(
      context.retry,
      (error: unknown) => {
        toast.error(
          `Couldn't ${pinned ? 'pin' : 'unpin'} it: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  };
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
  const asked = value.notes.filter((note) => !note.pinned);

  return (
    <>
      <div
        ref={list}
        data-testid="project-context"
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-6"
      >
        {context.error && (
          <PanelText muted>Couldn&apos;t refresh, so this may be out of date.</PanelText>
        )}
        <section
          aria-label="Every task starts with"
          className="flex flex-col rounded-lg bg-raised py-1"
        >
          <Meter context={value} />
          {value.every.map((item, index) => (
            <ContextRow
              key={item.path ?? item.kind}
              icon={CONTEXT_ICONS[item.kind]}
              title={item.title}
              by={item.by}
              updatedAt={item.updatedAt}
              tokens={item.text ? item.tokens : undefined}
              swatch={item.text ? swatch(index) : undefined}
              trigger={`doc:${item.path ?? item.kind}`}
              onOpen={() => {
                onOpenDoc(item.path ?? item.kind);
              }}
              action={
                item.path && (
                  <Tooltip label="Stop giving it to every task">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={PinOff}
                      aria-label={`Stop giving ${item.title} to every task`}
                      data-pin={item.path}
                      onClick={() => {
                        setPinned(item.path ?? '', false);
                      }}
                    />
                  </Tooltip>
                )
              }
            />
          ))}
        </section>
        <PanelSection
          title="Opened when a task needs it"
          action={
            <Tooltip label="Add a note">
              <Button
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
          }
        >
          {asked.map((note) => (
            <ContextRow
              key={note.path}
              icon={CONTEXT_ICONS.note}
              title={note.title}
              by={note.by}
              updatedAt={note.updatedAt}
              tokens={note.tokens}
              trigger={`doc:${note.path}`}
              onOpen={() => {
                onOpenDoc(note.path);
              }}
              action={
                note.path !== 'PLAN.md' && (
                  <Tooltip label="Give it to every task">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Pin}
                      aria-label={`Give ${note.title} to every task`}
                      data-pin={note.path}
                      onClick={() => {
                        setPinned(note.path, true);
                      }}
                    />
                  </Tooltip>
                )
              }
            />
          ))}
          {asked.length === 0 && (
            <PanelText muted>Nothing here. Add a note, or let the team write one.</PanelText>
          )}
        </PanelSection>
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
                    trailing={<RowCaret open={open} />}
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
                      const name = file.kind === 'brief' ? 'Brief' : 'Handoff';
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
          page="access"
          onClose={() => {
            setSettings(false);
          }}
        />
      )}
    </>
  );
}

/** How much every task has read before its first step, and what makes it up. */
function Meter({ context }: { context: ProjectContext }) {
  const over = context.tokens > CONTEXT_BUDGET;
  const scale = Math.max(CONTEXT_BUDGET, context.tokens);
  return (
    <div className="px-3 pb-2 pt-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-body-strong text-primary">Every task starts with</h3>
        <Tooltip label={ESTIMATE_NOTE}>
          <span
            tabIndex={0}
            className={`text-caption tabular-nums ${over ? 'text-warning' : 'text-muted'}`}
          >
            About {tokenCount(context.tokens)} of {CONTEXT_BUDGET / 1000}k tokens
          </span>
        </Tooltip>
      </div>
      <div aria-hidden="true" className="mt-2 flex h-2 overflow-hidden rounded-full bg-active">
        {context.every.map((item, index) => (
          <span
            key={item.path ?? item.kind}
            className="h-full bg-secondary"
            style={{ width: `${String((item.tokens / scale) * 100)}%`, opacity: swatch(index) }}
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
