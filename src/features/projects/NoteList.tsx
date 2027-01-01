import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { FileText, Pin, PinOff, Search, X } from '@droidex/icons';
import type { ProjectContextNote, ProjectView } from '@droidex/protocol';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { Button } from '../../components/ui/Button';
import { FoldChevron } from '../../components/ui/Collapse';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { Row, rowFill } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { usePlaceInScroller } from '../../hooks/usePlaceInScroller';
import { PanelText } from './PanelSection';
import { searchProjectNotes } from './projectCommands';
import { noteTime } from './projectContext';
import { useProjectRead } from './useProjectRead';

/** What the user left the list showing, held by the panel so coming back finds it. */
export interface NoteListView {
  query: string;
  /** The groups the user opened or closed, by name. */
  open: Readonly<Record<string, boolean>>;
}

type Item =
  | { key: string; note: ProjectContextNote }
  | { key: string; note?: undefined; label: string; fold: string; count: number; open: boolean };

const PLAN = 'PLAN.md';

/** The Plan, then the notes by what keeps them in view: a pin, or being from
    today. Only the rows near the window are mounted. */
export function NoteList({
  project,
  notes,
  view,
  onView,
  scrollRef,
  startOffset,
  onOpen,
  onPin,
}: {
  project: ProjectView;
  notes: readonly ProjectContextNote[];
  view: NoteListView;
  onView: (view: NoteListView) => void;
  /** The scroller the list sits in. */
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Where the scroller starts. */
  startOffset: number;
  onOpen: (path: string) => void;
  onPin: (path: string, pinned: boolean) => void;
}) {
  const query = view.query.trim();
  // The sidecar holds the notes' words, so it does the matching.
  const read = useCallback(
    async (id: string) => ({ query, paths: query ? await searchProjectNotes(id, query) : [] }),
    [query],
  );
  const matches = useProjectRead(project.id, project.updatedAt, read);
  // The last answer stays up while the next query is on its way.
  const paths = new Set(matches.value?.paths);
  const written = notes.filter(({ path }) => path !== PLAN);
  const found = query ? written.filter(({ path }) => paths.has(path)) : written;
  const answered = matches.value?.query === query && !matches.error;
  const plan = query ? undefined : notes.find(({ path }) => path === PLAN);
  const today = new Date().toDateString();
  const isToday = (note: ProjectContextNote) => new Date(note.updatedAt).toDateString() === today;
  const groups = [
    { label: 'Pinned', notes: found.filter(({ pinned }) => pinned), startsOpen: true },
    {
      label: 'Today',
      notes: found.filter((note) => !note.pinned && isToday(note)),
      startsOpen: true,
    },
    {
      label: 'Earlier',
      notes: found.filter((note) => !note.pinned && !isToday(note)),
      startsOpen: !!query,
    },
  ];
  const items: Item[] = [
    ...(plan ? [{ key: plan.path, note: plan }] : []),
    ...groups.flatMap(({ label, notes: inGroup, startsOpen }): Item[] => {
      if (!inGroup.length) return [];
      // A search folds its own groups, and opens them all to begin with.
      const fold = query ? `${label} found` : label;
      const open = view.open[fold] ?? startsOpen;
      return [
        { key: fold, label, fold, count: inGroup.length, open },
        ...(open ? inGroup.map((note) => ({ key: note.path, note })) : []),
      ];
    }),
  ];

  // Pinning moves a row to another group; focus follows the button that did it.
  const moved = useRef<{ path: string; pinned: boolean }>(undefined);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const want = moved.current;
    if (!want || !notes.some((n) => n.path === want.path && n.pinned === want.pinned)) return;
    moved.current = undefined;
    if (document.activeElement === document.body)
      listRef.current?.querySelector<HTMLElement>(`[data-pin="${want.path}"]`)?.focus();
  }, [notes]);

  const { margin } = usePlaceInScroller(listRef, scrollRef);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => items[index].key,
    estimateSize: (index) => (items[index].note ? 46 : 32),
    // The row just moved stays mounted wherever it landed, so focus can reach it.
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range);
      const at = items.findIndex(({ key }) => key === moved.current?.path);
      return at < 0 || shown.includes(at) ? shown : [...shown, at].sort((a, b) => a - b);
    },
    overscan: 8,
    scrollMargin: margin,
    initialOffset: startOffset,
    initialRect: { width: 480, height: 800 },
  });

  const search = (next: string) => {
    onView({ ...view, query: next });
  };
  return (
    <>
      <div className="px-3 pb-2">
        <Input
          aria-label="Search notes"
          placeholder="Search notes"
          value={view.query}
          onChange={(event) => {
            search(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !view.query || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            search('');
          }}
          leading={<Search aria-hidden="true" className="mr-2 size-icon-sm" />}
          actions={
            view.query ? (
              <Button
                variant="ghost"
                size="sm"
                icon={X}
                aria-label="Clear note search"
                onClick={() => {
                  search('');
                }}
              />
            ) : undefined
          }
        />
        {query && matches.error && (
          <div role="alert" className="flex items-center gap-2 pt-2 text-caption text-danger">
            <span className="min-w-0 flex-1 break-words">
              Couldn&apos;t search: {matches.error}
            </span>
            <Button size="sm" onClick={matches.retry}>
              Retry
            </Button>
          </div>
        )}
        {query && answered && (
          <p role="status" className="pt-2 text-caption text-muted">
            {found.length} {found.length === 1 ? 'note' : 'notes'} found
          </p>
        )}
      </div>
      <div
        ref={listRef}
        role="list"
        aria-label="Notes"
        className="relative"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((entry) => {
          const item = items[entry.index];
          return (
            <div
              key={entry.key}
              ref={virtualizer.measureElement}
              data-index={entry.index}
              role="listitem"
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${String(entry.start - margin)}px)` }}
            >
              {item.note ? (
                <NoteRow
                  note={item.note}
                  onOpen={onOpen}
                  onPin={(path, pinned) => {
                    moved.current = { path, pinned };
                    onPin(path, pinned);
                  }}
                />
              ) : (
                <Row
                  label={item.label}
                  labelClassName="text-body-strong"
                  meta={item.count}
                  trailing={<FoldChevron open={item.open} />}
                  aria-expanded={item.open}
                  onClick={() => {
                    onView({ ...view, open: { ...view.open, [item.fold]: !item.open } });
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      {query && answered && found.length === 0 && (
        <EmptyState
          className="px-3"
          icon={Search}
          title="No matching notes"
          description="Try a word from the title, task, or note."
        />
      )}
      {notes.length === 0 && !query && (
        <PanelText muted>Nothing here. Add a note, or let the team write one.</PanelText>
      )}
    </>
  );
}

/** One note: its title, then the task it came from and when. */
function NoteRow({
  note: { path, title, by, updatedAt, pinned },
  onOpen,
  onPin,
}: {
  note: ProjectContextNote;
  onOpen: (path: string) => void;
  onPin: (path: string, pinned: boolean) => void;
}) {
  return (
    <div
      className={`group flex items-center gap-2.5 py-1.5 pl-3 pr-2 phone:min-h-control-touch ${rowFill(false)}`}
    >
      <button
        type="button"
        data-panel-trigger={`doc:${path}`}
        aria-label={`Open ${title}`}
        onClick={() => {
          onOpen(path);
        }}
        className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      />
      <span className="flex size-icon-md shrink-0 items-center justify-center text-muted group-hover:text-secondary">
        <FileText aria-hidden="true" className="size-icon-sm" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-body-strong text-primary">{title}</p>
        <p className="truncate text-caption text-muted">
          {[by, noteTime(updatedAt)].filter(Boolean).join(' · ')}
        </p>
      </div>
      {path !== PLAN && (
        <span className="relative shrink-0">
          <Tooltip label={pinned ? 'Stop giving it to every task' : 'Give it to every task'}>
            <Button
              variant="ghost"
              size="sm"
              icon={pinned ? PinOff : Pin}
              aria-label={
                pinned ? `Stop giving ${title} to every task` : `Give ${title} to every task`
              }
              data-pin={path}
              onClick={() => {
                onPin(path, !pinned);
              }}
            />
          </Tooltip>
        </span>
      )}
    </div>
  );
}
