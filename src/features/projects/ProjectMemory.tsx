import { useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Pencil, Plus, Search, X } from '@droidex/icons';
import {
  PROJECT_MEMORY_CATEGORIES,
  prepareProjectMemory,
  readProjectMemoryText,
  type ProjectMemoryFields,
  type ProjectView,
} from '@droidex/protocol';
import { BackButton } from '../../components/ui/BackButton';
import { Button } from '../../components/ui/Button';
import { Collapse, FoldChevron } from '../../components/ui/Collapse';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { Row } from '../../components/ui/Row';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { useBusyAction } from '../../hooks/useBusyAction';
import { changeProjectContext } from './projectCommands';
import { tokenCount, type ContextRead } from './projectContext';
import { CaptureMemory, EditMemory, OriginalMemory } from './ProjectMemoryEditor';

const GROUPS = {
  rule: 'Rules',
  decision: 'Decisions',
  preference: 'Preferences',
  environment: 'Environment',
  legacy: 'Needs formatting',
};

const DATE = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' });

interface Entry extends ProjectMemoryFields {
  text: string;
  legacy: boolean;
  source: string;
  at?: number;
  original?: string;
}

interface Selection {
  entry: Entry;
  version: string;
}
type Screen =
  | { kind: 'list' }
  | { kind: 'capture'; draft: string }
  | { kind: 'review'; draft: string; fields: ProjectMemoryFields }
  | ({ kind: 'legacy' } & Selection)
  | ({ kind: 'edit' | 'tidy'; fields: ProjectMemoryFields } & Selection);

const TITLES = {
  list: 'Memory',
  capture: 'Add memory',
  review: 'Review new memory',
  legacy: 'Original memory',
  tidy: 'Review formatting',
  edit: 'Edit memory',
};

export default function ProjectMemory({
  project,
  context,
  onClose,
  hidePanel,
  backRef,
}: {
  project: ProjectView;
  context: ContextRead;
  onClose?: () => void;
  hidePanel?: ReactNode;
  backRef?: Ref<HTMLButtonElement>;
}) {
  const [screen, setScreen] = useState<Screen>({ kind: 'list' });
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string>();
  const [folded, setFolded] = useState<Partial<Record<keyof typeof GROUPS, boolean>>>({
    preference: true,
  });
  const [searchFolded, setSearchFolded] = useState<Partial<Record<keyof typeof GROUPS, boolean>>>(
    {},
  );
  const addRef = useRef<HTMLButtonElement>(null);
  const { busy, run } = useBusyAction();
  const value = context.value;
  const meta = value?.every.find(({ kind }) => kind === 'memory');
  const version = value?.teamVersion;
  const query = search.trim().toLowerCase();

  const open = (next: Screen) => {
    setError(undefined);
    setScreen(next);
  };
  const list = () => {
    open({ kind: 'list' });
    requestAnimationFrame(() => addRef.current?.focus());
  };
  const back = () => {
    if (busy) return;
    if (screen.kind === 'review') open({ kind: 'capture', draft: screen.draft });
    else if (screen.kind === 'tidy')
      open({ kind: 'legacy', entry: screen.entry, version: screen.version });
    else if (screen.kind !== 'list') list();
    else onClose?.();
  };
  useEscapeLayer(onClose !== undefined || screen.kind !== 'list' || Boolean(search), () => {
    if (screen.kind === 'list' && search) setSearch('');
    else back();
  });

  const save = (remove = false) => {
    if (screen.kind !== 'review' && screen.kind !== 'edit' && screen.kind !== 'tidy') return;
    const selected = screen.kind === 'review' ? undefined : screen;
    if (remove && !selected) return;
    void run(async () => {
      setError(undefined);
      try {
        await changeProjectContext(
          project.id,
          remove && selected
            ? { kind: 'forget', text: selected.entry.text, baseVersion: selected.version }
            : {
                kind: 'remember',
                text: screen.kind === 'review' ? screen.draft : screen.entry.text,
                format: screen.fields,
                ...(selected && { replaces: selected.entry.text, baseVersion: selected.version }),
              },
        );
        context.retry();
        setSearch('');
        setFolded((current) => ({ ...current, [screen.fields.category]: false }));
        setNotice(
          remove
            ? 'Memory deleted.'
            : screen.kind === 'tidy'
              ? 'Memory formatted. Original kept.'
              : 'Memory saved.',
        );
        list();
      } catch (failure) {
        context.retry();
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    });
  };

  let content: ReactNode;
  if (screen.kind === 'capture') {
    content = (
      <CaptureMemory
        draft={screen.draft}
        onDraft={(draft) => {
          setScreen({ ...screen, draft });
        }}
        onCancel={back}
        onPrepare={() => {
          open({ kind: 'review', draft: screen.draft, fields: prepareProjectMemory(screen.draft) });
        }}
      />
    );
  } else if (screen.kind === 'legacy') {
    const { entry } = screen;
    content = (
      <OriginalMemory
        title={entry.title}
        meta={entrySource(entry)}
        text={entry.original ?? entry.text}
        onPrepare={() => {
          open({ ...screen, kind: 'tidy', fields: prepareProjectMemory(entry.text) });
        }}
      />
    );
  } else if (screen.kind !== 'list') {
    content = (
      <EditMemory
        key={screen.kind}
        kind={screen.kind}
        fields={screen.fields}
        original={screen.kind === 'review' ? screen.draft : screen.entry.original}
        busy={busy}
        onFields={(fields) => {
          setScreen({ ...screen, fields });
        }}
        onCancel={back}
        onSave={() => {
          save();
        }}
        onDelete={
          screen.kind === 'edit'
            ? () => {
                save(true);
              }
            : undefined
        }
      />
    );
  } else if (!value) {
    content = !context.error && <p className="px-5 text-caption text-muted">Reading…</p>;
  } else {
    const entries: Entry[] = value.memory.map((text) => {
      const details = Object.hasOwn(value.memoryDetails ?? {}, text)
        ? value.memoryDetails?.[text]
        : undefined;
      return {
        ...(details ? readProjectMemoryText(text, details.category) : prepareProjectMemory(text)),
        text,
        legacy: details === undefined,
        source:
          details?.authorship === 'user'
            ? 'Written by you'
            : details?.authorship === 'lead'
              ? 'Lead proposal · approved by you'
              : 'Legacy · source unconfirmed',
        at: details?.at ?? meta?.updatedAt,
        original: details ? details.original : text,
      };
    });
    const matches = entries.filter((entry) =>
      [entry.title, entry.body, entry.original, entry.source, GROUPS[entry.category]].some((text) =>
        text?.toLowerCase().includes(query),
      ),
    );
    content = (
      <>
        <div className="space-y-3 px-5 pb-3 pt-1">
          <div className="flex justify-between gap-2 text-caption text-muted">
            <span>Every task reads this first</span>
            <span className="tabular-nums">About {tokenCount(meta?.tokens ?? 0)} tokens</span>
          </div>
          <div className="flex items-center gap-2">
            <Input
              className="min-w-0 flex-1"
              aria-label="Search memory"
              placeholder="Search memory"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setSearchFolded({});
              }}
              leading={<Search className="mr-2 size-icon-sm" />}
              actions={
                search ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={X}
                    aria-label="Clear search"
                    onClick={() => {
                      setSearch('');
                    }}
                  />
                ) : undefined
              }
            />
            <Button
              ref={addRef}
              variant="primary"
              icon={Plus}
              disabled={!version}
              onClick={() => {
                setNotice('');
                open({ kind: 'capture', draft: '' });
              }}
            >
              Add memory
            </Button>
          </div>
          {query && (
            <p className="text-caption text-muted" role="status">
              {matches.length} {matches.length === 1 ? 'result' : 'results'}
            </p>
          )}
          {notice && !query && (
            <p className="text-caption text-muted" role="status">
              {notice}
            </p>
          )}
          {!version && (
            <p className="text-caption text-muted">
              DROIDEX cannot edit memory while TEAM.md is unreadable.
            </p>
          )}
        </div>
        {matches.length ? (
          <div className="space-y-1 px-2 pb-4">
            {[...PROJECT_MEMORY_CATEGORIES, 'legacy' as const].map((group) => {
              const items = matches.filter(
                (entry) => (entry.legacy ? 'legacy' : entry.category) === group,
              );
              if (!items.length) return null;
              const toggle = query ? setSearchFolded : setFolded;
              return (
                <MemoryGroup
                  key={group}
                  title={GROUPS[group]}
                  open={!(query ? searchFolded : folded)[group]}
                  entries={items}
                  query={query}
                  onToggle={() => {
                    toggle((current) => ({ ...current, [group]: !current[group] }));
                  }}
                  onOpen={
                    version === undefined
                      ? undefined
                      : (entry) => {
                          open(
                            entry.legacy
                              ? { kind: 'legacy', entry, version }
                              : {
                                  kind: 'edit',
                                  entry,
                                  version,
                                  fields: {
                                    title: entry.title,
                                    body: entry.body,
                                    category: entry.category,
                                  },
                                },
                          );
                        }
                  }
                />
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={Search}
            className="px-5"
            title={query ? 'No matching memories' : 'No memories yet'}
            description={
              query
                ? 'Try a title, category, or word from the original text.'
                : 'Add a rule, decision, preference, or something about your environment.'
            }
          />
        )}
      </>
    );
  }
  return (
    <>
      {onClose && (
        <header
          data-electron-drag-region
          className="window-strip flex items-center gap-1 pl-2 pr-2"
        >
          <BackButton
            ref={backRef}
            to={screen.kind === 'list' ? 'Context' : undefined}
            keys="Esc"
            onClick={back}
          />
          <h2 className="min-w-0 flex-1 truncate text-body-strong text-primary">
            {TITLES[screen.kind]}
          </h2>
          {hidePanel}
        </header>
      )}
      <div className={onClose ? 'min-h-0 flex-1 overflow-y-auto' : ''}>
        {(error ?? context.error) && (
          <div role="alert" className="flex items-center gap-2 px-5 py-2 text-caption text-danger">
            <span className="min-w-0 flex-1 break-words">{error ?? context.error}</span>
            {!error && (
              <Button size="sm" onClick={context.retry}>
                Retry
              </Button>
            )}
          </div>
        )}
        {content}
      </div>
    </>
  );
}

function entrySource({ source, at }: Entry) {
  return at === undefined ? source : `${source} · ${DATE.format(at)}`;
}

function Match({ value, query }: { value: string; query: string }) {
  const index = query ? value.toLowerCase().indexOf(query) : -1;
  if (index < 0) return value;
  return (
    <>
      {value.slice(0, index)}
      <mark className="rounded-md bg-active text-primary">
        {value.slice(index, index + query.length)}
      </mark>
      {value.slice(index + query.length)}
    </>
  );
}

function MemoryGroup({
  title,
  open,
  entries,
  query,
  onToggle,
  onOpen,
}: {
  title: string;
  open: boolean;
  entries: Entry[];
  query: string;
  onToggle: () => void;
  onOpen?: (entry: Entry) => void;
}) {
  const id = useId();
  return (
    <section aria-label={title}>
      <Row
        label={title}
        labelClassName="text-body-strong"
        meta={entries.length}
        trailing={<FoldChevron open={open} />}
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
      />
      <Collapse open={open}>
        <ul id={id}>
          {entries.map((entry) => (
            <li
              key={entry.text}
              className="flex min-w-0 items-start gap-2 px-3 py-2 [content-visibility:auto]"
            >
              <div className="min-w-0 flex-1">
                <h3 className="break-words text-body-strong text-primary">
                  <Match value={entry.title} query={query} />
                </h3>
                <p className="line-clamp-2 break-words text-body text-secondary">
                  <Match value={entry.body} query={query} />
                </p>
                <p className="mt-1 text-caption text-muted">{entrySource(entry)}</p>
              </div>
              {onOpen &&
                (entry.legacy ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="-mr-2 -mt-1"
                    onClick={() => {
                      onOpen(entry);
                    }}
                  >
                    View original
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="-mr-2 -mt-1"
                    icon={Pencil}
                    title="Edit memory"
                    aria-label={`Edit ${entry.title}`}
                    onClick={() => {
                      onOpen(entry);
                    }}
                  />
                ))}
            </li>
          ))}
        </ul>
      </Collapse>
    </section>
  );
}
