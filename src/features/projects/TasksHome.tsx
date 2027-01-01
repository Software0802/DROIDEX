import { useEffect, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { GitBranch, Search } from '@droidex/icons';
import type {
  ArtifactRecord,
  ProjectOverviewView,
  ProjectPlan,
  ProjectTaskView,
  ProjectView,
} from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { usePlaceInScroller } from '../../hooks/usePlaceInScroller';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { digestTranscriptMemo } from '../../lib/activityDigest';
import { formatRelativeTime } from '../../lib/time';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { Caret } from '../../components/transcript/primitives';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { Input } from '../../components/ui/Field';
import { Row, rowFill } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { ARTIFACT_KIND_META } from '../library/libraryFormat';
import { OutputStrip } from './OutputStrip';
import { OutputsError } from './OutputsPage';
import { ProjectAgentStack } from './ProjectAgentAvatar';
import { ProjectOverviewStrip, type ProjectDetailSection } from './ProjectOverviewStrip';
import { leadIsRunning, workerIsRunning } from './projectActivity';
import { workerAgent } from './projectNames';
import { outputsBySource } from './projectOutputs';
import { SENDING, SENT, taskStatus } from './statusWords';
import { FilesChip, PullRequestChip, StatusLine, useTaskPullRequest } from './TaskBadges';
import { groupTasks } from './taskGroups';
import type { ProjectRead } from './useProjectRead';
import { useAnswers } from './waitingAnswers';
import { useTasksNeedingYou, type NeedingYou } from './waitingEntries';

const GROUPS = [
  { key: 'needsYou', title: 'Needs you' },
  { key: 'inProgress', title: 'In progress' },
  { key: 'upNext', title: 'Up next' },
  { key: 'done', title: 'Done' },
] as const;
export type TaskGroupKey = (typeof GROUPS)[number]['key'];

/** What the user set on the Tasks home, kept while a task is open over it. */
export interface TasksHomeState {
  search: string;
  folded: Partial<Record<TaskGroupKey, boolean>>;
}
export const TASKS_HOME_START: TasksHomeState = { search: '', folded: {} };

type ListItem =
  | { key: string; group: TaskGroupKey; title: string; count: number; task?: undefined }
  | { key: string; task: ProjectTaskView };

/* The panel's home: the goal and the branch the work lands on, what was made,
   then the tasks by what they need: the user, time, or nothing more. What a
   task made hangs off its row; opening the row shows where it stands. Only the
   rows near the window are mounted. */
export function TasksHome({
  project,
  plan,
  artifacts,
  outputsError,
  state,
  onState,
  offsetRef,
  needsYouRef,
  onOpenTask,
  onOpenWorker,
  onOpenArtifact,
  onShowOutputs,
  onRetryOutputs,
  onOpenDetail,
  onOpenEvidence,
  onOpenNeedsYou,
}: {
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
  /** What the Project saved to the Library for the user. */
  artifacts: readonly ArtifactRecord[];
  outputsError?: string | null;
  state: TasksHomeState;
  onState: (state: TasksHomeState) => void;
  /** How far the list is scrolled, so coming back lands where it was left. */
  offsetRef: RefObject<number>;
  /** The Needs you heading, which the header's bell scrolls to. */
  needsYouRef: Ref<HTMLElement>;
  onOpenTask: (taskId: string) => void;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onShowOutputs: () => void;
  onRetryOutputs?: () => void;
  onOpenDetail?: (section?: ProjectDetailSection, triggerId?: string) => void;
  onOpenEvidence?: (evidence: NonNullable<ProjectOverviewView['latestVerifiedEvidence']>) => void;
  onOpenNeedsYou?: () => void;
}) {
  const needsYou = useTasksNeedingYou(project);
  const leadRunning = useStoreSelector((store) => leadIsRunning(project, store.sessions));
  const order = new Map(plan.value?.tasks.map((task) => [task.id, task.order]) ?? []);
  const words = state.search.trim().toLowerCase();
  const found = project.tasks
    .filter((task) => `${task.title} ${task.resolvedSummary ?? ''}`.toLowerCase().includes(words))
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const groups = groupTasks(found, needsYou);
  groups.done.sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0));
  const made = new Map(
    outputsBySource(project, artifacts).map((group) => [group.key, group.artifacts]),
  );
  const items: ListItem[] = GROUPS.flatMap(({ key, title }) => {
    const tasks = groups[key];
    if (!tasks.length) return [];
    return [
      { key, group: key, title, count: tasks.length },
      // A search shows what it found, folded or not.
      ...(state.folded[key] && !words ? [] : tasks.map((task) => ({ key: task.id, task }))),
    ];
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { margin } = usePlaceInScroller(listRef, scrollRef);
  const [startOffset] = useState(() => offsetRef.current);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => items[index].key,
    estimateSize: (index) => (items[index].task ? 64 : 36),
    // The first heading is Needs you when there is one, which the bell reaches however far down the list is.
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range);
      return shown[0] === 0 ? shown : [0, ...shown];
    },
    overscan: 6,
    scrollMargin: margin,
    initialOffset: startOffset,
    initialRect: { width: 480, height: 800 },
  });
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = startOffset;
  }, [startOffset]);
  // A search starts from its first find.
  useEffect(() => {
    if (words) scrollRef.current?.scrollTo({ top: 0 });
  }, [words]);

  return (
    <div
      ref={scrollRef}
      data-testid="project-tasks"
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
      onScroll={(event) => {
        offsetRef.current = event.currentTarget.scrollTop;
      }}
    >
      <div className="flex flex-col">
        <Tooltip label={project.goal} className="block min-w-0 px-3 pb-1">
          <p className="line-clamp-2 text-body text-muted">{project.goal}</p>
        </Tooltip>
        {project.integrationBranch && (
          <Tooltip label={project.integrationBranch} className="block min-w-0">
            <Row
              icon={<GitBranch aria-hidden="true" className="size-icon-sm" />}
              label={<span className="text-secondary">{project.integrationBranch}</span>}
            />
          </Tooltip>
        )}
        {project.tasks.length > 0 && (
          <div className="relative px-1 pt-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 top-1/2 mt-0.5 size-icon-sm -translate-y-1/2 text-muted"
            />
            <Input
              variant="compact"
              aria-label="Search tasks"
              placeholder="Search tasks"
              className="w-full pl-8"
              value={state.search}
              onChange={(event) => {
                onState({ ...state, search: event.target.value });
              }}
            />
          </div>
        )}
        {project.overview && (
          <ProjectOverviewStrip
            project={project}
            onOpenDetail={(section, triggerId) => {
              onOpenDetail?.(section, triggerId);
            }}
            onOpenEvidence={(evidence) => {
              onOpenEvidence?.(evidence);
            }}
            onOpenNeedsYou={() => {
              onOpenNeedsYou?.();
            }}
          />
        )}
        {plan.error && (
          <div
            role="alert"
            className="flex min-w-0 items-center gap-2 px-3 pt-4 text-caption text-danger"
          >
            <span className="min-w-0 flex-1 break-words">
              Couldn&apos;t read the plan: {plan.error}
            </span>
            <Button size="sm" onClick={plan.retry}>
              Retry
            </Button>
          </div>
        )}
        {outputsError && <OutputsError error={outputsError} onRetry={onRetryOutputs} />}
        {!words && artifacts.length > 0 && (
          <OutputStrip
            artifacts={artifacts}
            onOpenArtifact={onOpenArtifact}
            onShowAll={onShowOutputs}
          />
        )}
      </div>
      <div
        ref={listRef}
        role="list"
        aria-label="Tasks"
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
              {item.task ? (
                <TaskRow
                  task={item.task}
                  project={project}
                  need={needsYou.get(item.task.id)}
                  leadRunning={leadRunning}
                  artifacts={made.get(item.task.id)}
                  onOpenTask={onOpenTask}
                  onOpenWorker={onOpenWorker}
                  onOpenArtifact={onOpenArtifact}
                />
              ) : (
                <GroupHeading
                  ref={item.group === 'needsYou' ? needsYouRef : undefined}
                  title={item.title}
                  count={item.count}
                  open={!state.folded[item.group]}
                  onToggle={() => {
                    onState({
                      ...state,
                      folded: { ...state.folded, [item.group]: !state.folded[item.group] },
                    });
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
      {project.tasks.length === 0 && plan.value !== undefined && (
        <p className="px-3 pt-4 text-body text-muted">
          No tasks yet. The lead writes the plan once it has read the goal.
        </p>
      )}
      {words && found.length === 0 && (
        <p className="break-words px-3 pt-4 text-body text-muted">
          No task matches “{state.search}”.
        </p>
      )}
    </div>
  );
}

function GroupHeading({
  ref,
  title,
  count,
  open,
  onToggle,
}: {
  ref?: Ref<HTMLElement>;
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <h3
      ref={ref as Ref<HTMLHeadingElement>}
      tabIndex={ref ? -1 : undefined}
      className="flex px-3 pb-1 pt-4 focus:outline-none"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="group flex items-center gap-2 rounded-md text-label text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        {title} <span className="tabular-nums">{count}</span>
        <Caret open={open} />
      </button>
    </h3>
  );
}

/* A task in two lines, its state's mark, name and workers, then where it
   stands, with what it made hanging off the mark. A task that waits on the
   user also shows its card in the lead's chat, where it is answered. */
function TaskRow({
  task,
  project,
  need,
  leadRunning,
  artifacts = [],
  onOpenTask,
  onOpenWorker,
  onOpenArtifact,
}: {
  task: ProjectTaskView;
  project: ProjectView;
  /** What the task waits on the user for, asked in the lead's chat. */
  need: NeedingYou | undefined;
  leadRunning: boolean;
  /** The Library outputs its workers saved. */
  artifacts: readonly ArtifactRecord[] | undefined;
  onOpenTask: (taskId: string) => void;
  onOpenWorker: (workerId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const { shown, current } = rowWorkers(task);
  const reporters = task.workers.filter((worker) => worker.pullRequestUrl);
  // With none reported, the current worker's chat may still link one.
  if (!reporters.length && current) reporters.push(current);
  const { pullRequests, pullRequestOpen } = useTaskPullRequest(reporters);
  const { status, open, opens } = useRowAction({
    task,
    need,
    leadRunning,
    pullRequestOpen,
    onOpenTask,
  });
  const done = !need && task.state === 'done';
  const filesWorker = task.workers.findLast((worker) => worker.changedFiles);
  const files = pullRequests.length ? undefined : filesWorker;
  const at = task.resolvedAt ?? Math.max(0, ...task.workers.map((w) => w.reportedAt ?? 0));
  const waitsFor = task.waitsFor
    ?.map((id) => project.tasks.find((other) => other.id === id)?.title ?? 'another task')
    .join(', ');
  const line = waitsFor && !need ? { ...status, text: `After ${waitsFor}` } : status;
  const hasMade = pullRequests.length > 0 || files !== undefined || artifacts.length > 0;

  return (
    <div data-testid="project-task" className={`group px-3 py-2 ${rowFill(false)}`}>
      <button
        type="button"
        data-panel-trigger={`task:${task.id}`}
        aria-label={`${opens} ${task.title}, ${line.text}`}
        onClick={open}
        className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      />
      <div className="pointer-events-none flex gap-2">
        <span className="flex h-5 w-icon-md shrink-0 items-center justify-center">
          <ActivityStatusGlyph status={status.glyph} decorative />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`min-w-0 flex-1 truncate text-body-strong ${done ? 'text-secondary' : 'text-primary'}`}
            >
              {task.title}
            </span>
            {!done && shown.length > 0 && (
              <span className="pointer-events-auto relative">
                <ProjectAgentStack
                  agents={shown.map((worker) => workerAgent(worker))}
                  onOpen={(agent) => {
                    onOpenWorker(agent.key);
                  }}
                />
              </span>
            )}
            {at > 0 && (
              <span className="shrink-0 text-caption tabular-nums text-muted">
                {formatRelativeTime(at)}
              </span>
            )}
          </div>
          <span className="flex min-w-0 text-body">
            <StatusLine status={line} />
          </span>
        </div>
      </div>
      {hasMade && (
        <div className="relative ml-7 flex min-w-0 flex-wrap gap-1 pt-1">
          {/* What the task made hangs off its mark. */}
          <span
            aria-hidden="true"
            // eslint-disable-next-line design-policy/design-tokens -- a connector from a task to what it made, not a surface edge
            className="absolute w-3 rounded-bl-md border-b border-l border-divider-strong"
            style={{ top: -14, bottom: 'calc(100% - 14px)', left: -18 }}
          />
          {pullRequests.map((read) => (
            <PullRequestChip key={read.url} url={read.url} read={read} />
          ))}
          {files?.changedFiles && (
            <FilesChip
              count={files.changedFiles}
              onOpen={() => {
                onOpenWorker(files.id);
              }}
            />
          )}
          {artifacts.map((artifact) => (
            <Chip
              key={artifact.id}
              data-panel-trigger={`artifact:${artifact.id}`}
              icon={ARTIFACT_KIND_META[artifact.kind].icon}
              aria-label={`Open ${artifact.title}`}
              onClick={() => {
                onOpenArtifact(artifact);
              }}
              className="max-w-full"
            >
              <span className="min-w-0 truncate">{artifact.title}</span>
            </Chip>
          ))}
        </div>
      )}
    </div>
  );
}

/* Who has the task now: its running workers, else its latest. The current one
   is the newest of them with a chat, else the newest worker that has one. */
function rowWorkers(task: ProjectTaskView) {
  const running = task.workers.filter(
    (worker) =>
      worker.state === 'working' || worker.state === 'queued' || worker.state === 'waiting on you',
  );
  const shown = running.length ? running : task.workers.slice(-1);
  const current =
    shown.findLast((worker) => worker.appSessionId) ??
    task.workers.findLast((worker) => worker.appSessionId);
  return { shown, current };
}

/* What a row says and what opening it does. A task that waits on the user says
   the same as its card while the answer is on its way, and shows that card:
   beside the task on a desktop, with focus on the reply. */
function useRowAction({
  task,
  need,
  leadRunning,
  pullRequestOpen,
  onOpenTask,
}: {
  task: ProjectTaskView;
  need: NeedingYou | undefined;
  leadRunning: boolean;
  pullRequestOpen: boolean;
  onOpenTask: (taskId: string) => void;
}) {
  const answers = useAnswers();
  const { phone } = useViewportLayout();
  const runner = useStoreSelector((state) =>
    task.workers.findLast((worker) => workerIsRunning(worker, state.sessions)),
  );
  const activity = useStoreSelector((state) => {
    const id = runner?.appSessionId;
    return id && id in state.transcripts
      ? digestTranscriptMemo(state.transcripts[id])?.activity
      : undefined;
  });
  let status = taskStatus(task, need?.waited, { runner, activity, leadRunning, pullRequestOpen });
  const openTask = () => {
    onOpenTask(task.id);
  };
  if (!need) return { status, open: openTask, opens: 'Open' };
  const { busy, sent } = answers.answering(need.key);
  if (busy) status = SENDING;
  else if (sent) status = SENT;
  return {
    status,
    open: () => {
      if (!phone) openTask();
      answers.reveal(need.key);
    },
    opens: sent ? 'Open' : 'Answer',
  };
}
