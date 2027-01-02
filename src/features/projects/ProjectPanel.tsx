import { lazy, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Maximize, PanelRight, Pin, PinOff } from '@droidex/icons';
import type { ArtifactRecord, ProjectPlan, ProjectView } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { BackButton } from '../../components/ui/BackButton';
import { Button } from '../../components/ui/Button';
import { LazyBoundary } from '../../components/ui/LazyBoundary';
import { Tooltip } from '../../components/ui/Tooltip';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { PaneResizeHandle } from '../../components/utility/PaneResizeHandle';
import { Tabs, type Segment } from '../../components/ui/SegmentedControl';
import { composerDraftKey } from '../composer-drafts/composerDrafts';
import { openArtifact } from '../library/openedArtifact';
import { ContextDocView, contextDocTitle } from './ContextDocView';
import { ContextTab } from './ContextTab';
import type { NoteListView } from './NoteList';
import { OutputsPage } from './OutputsPage';
import { pinNote, useProjectContext } from './projectContext';
import { ArtifactView, EvidenceArtifactView, HandoffView } from './PanelPreviews';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { ProjectDetailView, type ProjectDetailSection } from './ProjectDetailView';
import { handoffPath } from './handoffFile';
import { findTask, findWorker, taskName, workerAgent } from './projectNames';
import { outputSource, outputsBySource, withTaskOutputTitles } from './projectOutputs';
import { TasksHome, type FoldedGroups } from './TasksHome';
import { BriefView, TaskView } from './TaskView';
import type { ProjectRead } from './useProjectRead';
import { ownCheckout } from './useWorkerCheckout';
import { WorkerFileDiff } from './WorkerChanges';
import { WorkerDetail } from './WorkerDetail';

const ProjectMemory = lazy(() => import('./ProjectMemory'));

/** What the panel shows over its Tasks home; each leads back to the one under it. */
export type PanelView =
  | { kind: 'task'; taskId: string }
  | { kind: 'brief'; taskId: string }
  | { kind: 'worker'; workerId: string }
  | { kind: 'handoff'; taskId: string; path: string }
  | { kind: 'diff'; workerId: string; path: string }
  | { kind: 'outputs' }
  | { kind: 'doc'; id: string }
  | { kind: 'file'; path: string; title: string }
  | { kind: 'artifact'; artifactId: string; version?: number; artifact?: ArtifactRecord }
  | { kind: 'detail'; section: ProjectDetailSection };

export interface PanelReturnFocus {
  element: HTMLElement | null;
  triggerId: string | null;
}

export type PanelTab = 'tasks' | 'context';

const PANEL_TABS: Segment<PanelTab>[] = [
  { value: 'tasks', label: 'Tasks' },
  { value: 'context', label: 'Context' },
];
const PANEL_BODY_ID = 'project-panel-body';
const panelTabId = (tab: PanelTab) => `project-panel-tab-${tab}`;

export const PANEL_WIDTH = { initial: 480, min: 280, max: 560 };

/* The panel beside the lead's chat: the Project's tasks, and one thing opened
   from them at a time, such as a worker's chat, a handoff, detail view or an output. */
export function ProjectPanel({
  project,
  plan,
  artifacts,
  outputsLoading = false,
  outputsError,
  tab,
  onTab,
  views,
  width,
  minWidth,
  maxWidth,
  headingRef,
  needsYouRef,
  onOpen,
  onBack,
  onClose,
  onResize,
  onResizeEnd,
  onRetryOutputs,
  returnTriggerId,
}: {
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
  artifacts: readonly ArtifactRecord[];
  outputsLoading?: boolean;
  outputsError?: string | null;
  /** Which of the two homes the panel is on. */
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  views: readonly PanelView[];
  /** As shown, within the room the window leaves. */
  width: number;
  minWidth: number;
  maxWidth: number;
  headingRef: RefObject<HTMLHeadingElement | null>;
  needsYouRef: RefObject<HTMLElement | null>;
  onOpen: (view: PanelView) => void;
  onBack: () => void;
  onClose: () => void;
  onResize: (width: number) => void;
  onResizeEnd: (width: number) => void;
  onRetryOutputs?: () => void;
  returnTriggerId?: string;
}) {
  const { phone } = useViewportLayout();
  const panelRef = useRef<HTMLElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const returnFocusStack = useRef<PanelReturnFocus[]>([]);
  const view = views.at(-1);
  const memory = view?.kind === 'doc' && view.id === 'memory';
  const depth = views.length;
  const [unfolded, setUnfolded] = useState<string>();
  const [openScreens, setOpenScreens] = useState<Record<string, boolean>>({});
  const context = useProjectContext(
    project,
    view ? view.kind === 'doc' || view.kind === 'task' : tab === 'context',
  );
  const [notesView, setNotesView] = useState<NoteListView>({ query: '', open: {} });
  const contextOffset = useRef(0);
  // Kept here, so the home comes back as it was left.
  const [folded, setFolded] = useState<FoldedGroups>({});
  const homeOffset = useRef(0);

  // Settings opens over the panel, and Escape is then its own.
  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  useEscapeLayer(depth > 0 && !memory && !settingsOpen, onBack);

  const openWithReturnFocus = (nextView: PanelView, fallbackTriggerId?: string) => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const withinPanel =
      active instanceof HTMLElement && panelRef.current?.contains(active) ? active : null;
    const activeTrigger =
      withinPanel?.closest('[data-panel-trigger]')?.getAttribute('data-panel-trigger') ?? null;
    returnFocusStack.current.push({
      element: withinPanel,
      triggerId: activeTrigger ?? fallbackTriggerId ?? null,
    });
    onOpen(nextView);
  };

  const openWorker = (workerId: string) => {
    openWithReturnFocus({ kind: 'worker', workerId });
  };
  const openTask = (taskId: string) => {
    openWithReturnFocus({ kind: 'task', taskId }, `task:${taskId}`);
  };
  const previewArtifact = ({ id }: ArtifactRecord) => {
    openWithReturnFocus({ kind: 'artifact', artifactId: id }, `artifact:${id}`);
  };
  const previewBasisArtifact = (artifact: ArtifactRecord, triggerId: string) => {
    openWithReturnFocus({ kind: 'artifact', artifactId: artifact.id, artifact }, triggerId);
  };
  // Pull requests are on their tasks. A change a worker saved itself is an output.
  const outputs = withTaskOutputTitles(
    project,
    artifacts.filter(({ changeLink }) => !changeLink),
  );
  const shown = shownWorker(project, view);
  // Its chat as it runs now: the harness the worker view's header names, and its checkout.
  const shownSession = useStoreSelector((state) => {
    const id = shown?.worker.appSessionId;
    return id && id in state.sessions ? state.sessions[id] : undefined;
  });
  const checkout = ownCheckout(project, shownSession, shown?.worker);
  const openFile = (path: string) => {
    if (shown) openWithReturnFocus({ kind: 'diff', workerId: shown.worker.id, path });
  };

  // Opening a view puts focus on the way back; coming back restores the trigger
  // that opened it, falling back to the panel heading.
  const shownDepth = useRef(depth);
  useEffect(() => {
    if (!returnTriggerId) return;
    restorePanelFocus([{ element: null, triggerId: returnTriggerId }], 0, {
      container: panelRef.current,
      back: backRef.current,
      heading: headingRef.current,
    });
  }, [headingRef, returnTriggerId]);
  useEffect(() => {
    if (depth > shownDepth.current) {
      // A task that waits on the user opens beside its card, which keeps the focus.
      if (!document.activeElement?.closest('[data-testid="project-waiting"]'))
        backRef.current?.focus({ preventScroll: true });
    } else if (depth < shownDepth.current) {
      restorePanelFocus(returnFocusStack.current, depth, {
        container: panelRef.current,
        back: backRef.current,
        heading: headingRef.current,
      });
    }
    shownDepth.current = depth;
  }, [depth, headingRef]);

  const hidePanel = !phone && (
    <Tooltip label="Hide tasks">
      <Button
        variant="ghost"
        size="md"
        icon={PanelRight}
        aria-label="Hide tasks"
        aria-pressed
        onClick={onClose}
      />
    </Tooltip>
  );
  let title: string;
  let body: ReactNode;
  let action: ReactNode = null;
  let face: ReactNode = null;
  /** A note's view gives the header to its own action. */
  let hides = true;
  if (!view && tab === 'context') {
    title = 'Context';
    body = (
      <ContextTab
        project={project}
        context={context}
        unfolded={unfolded}
        onUnfold={setUnfolded}
        notesView={notesView}
        onNotesView={setNotesView}
        offsetRef={contextOffset}
        onOpenDoc={(id) => {
          openWithReturnFocus({ kind: 'doc', id }, `doc:${id}`);
        }}
        onOpenFile={(path, title) => {
          openWithReturnFocus({ kind: 'file', path, title }, `file:${path}`);
        }}
      />
    );
  } else if (!view) {
    title = 'Tasks';
    body = (
      <TasksHome
        project={project}
        plan={plan}
        artifacts={outputs}
        outputsError={outputsError}
        folded={folded}
        onFolded={setFolded}
        offsetRef={homeOffset}
        needsYouRef={needsYouRef}
        onOpenTask={openTask}
        onOpenWorker={openWorker}
        onOpenArtifact={previewArtifact}
        onShowOutputs={() => {
          openWithReturnFocus({ kind: 'outputs' }, 'outputs');
        }}
        onRetryOutputs={onRetryOutputs}
        onOpenRestrictions={() => {
          openWithReturnFocus({ kind: 'detail', section: 'restrictions' }, 'restrictions');
        }}
      />
    );
  } else if (memory) {
    title = 'Memory';
    body = (
      <LazyBoundary
        loading={<BackButton ref={backRef} to="Context" onClick={onBack} />}
        error={
          <>
            <BackButton to="Context" onClick={onBack} />
            <p role="alert" className="px-5 text-body text-danger">
              Memory could not load. Reload the window to try again.
            </p>
          </>
        }
      >
        <ProjectMemory
          project={project}
          context={context}
          onClose={onBack}
          hidePanel={hidePanel}
          backRef={backRef}
        />
      </LazyBoundary>
    );
  } else if (view.kind === 'doc') {
    title = contextDocTitle(view.id);
    const note = context.value?.notes.find(({ path }) => path === view.id);
    if (note) hides = false;
    if (note && note.path !== 'PLAN.md')
      action = (
        <Tooltip label={note.pinned ? 'Unpin note' : 'Pin note'}>
          <Button
            variant="ghost"
            size="sm"
            icon={note.pinned ? PinOff : Pin}
            aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
            onClick={() => {
              pinNote(project.id, context, note.path, !note.pinned);
            }}
          />
        </Tooltip>
      );
    body = (
      <ContextDocView
        key={view.id}
        project={project}
        context={context}
        id={view.id}
        onDone={onBack}
      />
    );
  } else if (view.kind === 'file') {
    title = view.title;
    body = (
      <HandoffView
        key={view.path}
        projectId={project.id}
        version={project.updatedAt}
        path={view.path}
        checkout={undefined}
        onOpenFile={openFile}
      />
    );
  } else if (view.kind === 'task') {
    const task = findTask(project, view.taskId);
    title = task?.title ?? 'Task';
    body = task ? (
      <TaskView
        key={task.id}
        project={project}
        plan={plan}
        task={task}
        context={context}
        artifacts={
          outputsBySource(project, outputs).find(({ key }) => key === task.id)?.artifacts ?? []
        }
        projectArtifacts={outputs}
        outputsLoading={outputsLoading}
        outputsError={outputsError}
        onRetryOutputs={onRetryOutputs}
        screensOpen={openScreens[task.id] ?? false}
        onToggleScreens={() => {
          setOpenScreens((open) => ({ ...open, [task.id]: !open[task.id] }));
        }}
        onOpenWorker={openWorker}
        onOpenTask={openTask}
        onOpenBrief={() => {
          openWithReturnFocus({ kind: 'brief', taskId: task.id }, 'brief');
        }}
        onOpenHandoff={(path) => {
          openWithReturnFocus({ kind: 'handoff', taskId: task.id, path });
        }}
        onOpenArtifact={previewArtifact}
        onOpenBasisArtifact={previewBasisArtifact}
        onOpenDoc={(id) => {
          openWithReturnFocus({ kind: 'doc', id }, `doc:${id}`);
        }}
        onOpenConditions={
          project.overview
            ? () => {
                openWithReturnFocus({ kind: 'detail', section: 'conditions' }, 'conditions');
              }
            : undefined
        }
      />
    ) : (
      <Gone>This task is no longer in the plan.</Gone>
    );
  } else if (view.kind === 'brief') {
    title = `Brief for ${taskName(project, view.taskId)}`;
    body = <BriefView key={view.taskId} project={project} taskId={view.taskId} />;
  } else if (view.kind === 'detail') {
    title = 'Project details';
    body = (
      <ProjectDetailView
        project={project}
        initialSection={view.section}
        onOpenArtifactVersion={(artifactId, version) => {
          openWithReturnFocus({ kind: 'artifact', artifactId, version });
        }}
      />
    );
  } else if (view.kind === 'worker') {
    const found = shown;
    title = found?.worker.title ?? 'Worker';
    if (found)
      face = (
        <ProjectAgentAvatar
          size="lg"
          agent={workerAgent(found.worker, shownSession?.provider ?? found.worker.harness)}
        />
      );
    body = found ? (
      <WorkerDetail
        key={found.worker.id}
        project={project}
        taskId={found.task.id}
        worker={found.worker}
        onOpenHandoff={() => {
          openWithReturnFocus({
            kind: 'handoff',
            taskId: found.task.id,
            path: handoffPath(found.task.id, found.worker.id),
          });
        }}
        onOpenFile={openFile}
      />
    ) : (
      <Gone>This worker is no longer in the plan.</Gone>
    );
  } else if (view.kind === 'handoff') {
    title = `Handoff for ${taskName(project, view.taskId)}`;
    body = (
      <HandoffView
        key={view.path}
        projectId={project.id}
        version={project.updatedAt}
        path={view.path}
        checkout={checkout}
        onOpenFile={openFile}
      />
    );
  } else if (view.kind === 'diff') {
    title = view.path.slice(view.path.lastIndexOf('/') + 1);
    body = checkout ? (
      <WorkerFileDiff key={view.path} checkout={checkout} path={view.path} />
    ) : (
      <Gone>This worker is no longer in the plan.</Gone>
    );
  } else if (view.kind === 'outputs') {
    title = 'Outputs';
    body = (
      <OutputsPage
        project={project}
        artifacts={outputs}
        error={outputsError}
        onRetry={onRetryOutputs}
        onOpenArtifact={previewArtifact}
      />
    );
  } else {
    const artifact = artifacts.find(({ id }) => id === view.artifactId) ?? view.artifact;
    const output = outputs.find(({ id }) => id === view.artifactId) ?? artifact;
    title =
      output?.title ??
      (view.version !== undefined ? `Evidence v${String(view.version)}` : 'Output');
    if (output) {
      body = (
        <ArtifactView
          key={`${output.id}:${String(view.version ?? 'latest')}`}
          artifact={output}
          source={outputSource(project, output)}
          version={view.version}
        />
      );
    } else if (view.version !== undefined) {
      body = (
        <EvidenceArtifactView
          key={`${view.artifactId}:${String(view.version)}`}
          artifactId={view.artifactId}
          version={view.version}
        />
      );
    } else {
      body = <Gone>This output was archived or deleted.</Gone>;
    }
    action = artifact && (
      <Tooltip label="Open full size">
        <Button
          variant="ghost"
          size="md"
          icon={Maximize}
          aria-label="Open full size"
          onClick={() => {
            openArtifact({
              artifact,
              draftKey: composerDraftKey(project.lead.appSessionId ?? null, null),
            });
          }}
        />
      </Tooltip>
    );
  }

  return (
    <aside
      ref={panelRef}
      aria-label="Tasks"
      data-testid="project-panel"
      className={`relative isolate flex min-h-0 flex-col overflow-hidden ${phone ? 'flex-1' : 'shrink-0 bg-sidebar'}`}
      // The phone's Tasks pane is the whole column; only the desktop panel resizes.
      style={phone ? { width: '100%' } : { width }}
    >
      {!phone && (
        <PaneResizeHandle
          label="Resize tasks panel"
          quiet
          width={width}
          min={minWidth}
          max={maxWidth}
          onResize={onResize}
          onResizeEnd={onResizeEnd}
        />
      )}
      {!memory && (
        <header
          data-electron-drag-region
          className={`window-strip flex items-center gap-1 pr-2 ${view ? 'pl-2' : 'pl-5'}`}
        >
          {view && <BackButton ref={backRef} keys="Esc" onClick={onBack} />}
          {face}
          <h2
            ref={headingRef}
            tabIndex={-1}
            className={
              view
                ? 'min-w-0 flex-1 truncate text-body-strong text-primary focus:outline-none'
                : 'sr-only'
            }
          >
            {title}
          </h2>
          {!view && (
            <div className="min-w-0 flex-1">
              <Tabs
                label="Project panel"
                options={PANEL_TABS}
                value={tab}
                onChange={onTab}
                tabId={panelTabId}
                panelId={PANEL_BODY_ID}
              />
            </div>
          )}
          {action}
          {hides && hidePanel}
        </header>
      )}
      {view ? (
        body
      ) : (
        <div
          id={PANEL_BODY_ID}
          role="tabpanel"
          aria-labelledby={panelTabId(tab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          {body}
        </div>
      )}
    </aside>
  );
}

/** Restores focus to the triggering panel control on Back, re-querying after remount before falling back. */
export function restorePanelFocus(
  returnStack: PanelReturnFocus[],
  depth: number,
  fallback: {
    container?: Pick<ParentNode, 'querySelectorAll'> | null;
    back: HTMLElement | null;
    heading: HTMLElement | null;
  },
): HTMLElement | null {
  let entry: PanelReturnFocus | undefined;
  while (returnStack.length > depth) {
    entry = returnStack.pop();
  }
  let next: HTMLElement | null = null;
  if (entry?.element?.isConnected) {
    next = entry.element;
  } else if (entry?.triggerId && fallback.container) {
    next = findPanelTrigger(fallback.container, entry.triggerId);
  }
  next ??= depth > 0 ? fallback.back : fallback.heading;
  next?.focus({ preventScroll: true });
  return next;
}

function findPanelTrigger(
  container: Pick<ParentNode, 'querySelectorAll'>,
  triggerId: string,
): HTMLElement | null {
  const candidates = container.querySelectorAll('[data-panel-trigger]');
  for (const node of candidates) {
    if (node.getAttribute('data-panel-trigger') === triggerId) {
      return node as HTMLElement;
    }
  }
  return null;
}

/** The worker a view is about: the one opened, or the one whose handoff or file it shows. */
function shownWorker(project: ProjectView, view: PanelView | undefined) {
  if (view?.kind === 'worker' || view?.kind === 'diff') return findWorker(project, view.workerId);
  const workerId = view?.kind === 'handoff' && /\/workers\/(W[1-9][0-9]*)\//.exec(view.path)?.[1];
  return workerId ? findWorker(project, workerId) : undefined;
}

function Gone({ children }: { children: string }) {
  return <p className="px-5 pt-1 text-body text-muted">{children}</p>;
}
