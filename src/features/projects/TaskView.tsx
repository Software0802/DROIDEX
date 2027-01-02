import { useCallback, useState, type ReactNode } from 'react';
import { GitPullRequest, Minus } from '@droidex/icons';
import {
  canonicalPrUrl,
  type ArtifactRecord,
  type ProjectPlan,
  type ProjectTaskView,
  type ProjectView,
  type ProjectWorkerView,
} from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { prKind, prKindLabel } from '../../lib/github';
import { openExternal } from '../../lib/onboarding';
import { prWatchOn } from '../../lib/prWatches';
import { checksRollup } from '../../lib/chatMetadata';
import type { ShownPullRequest } from '../../lib/shownPullRequest';
import { formatRelativeTime } from '../../lib/time';
import { ActivityStatusGlyph, type GlyphStatus } from '../../components/ActivityStatusGlyph';
import { PrStateIcon } from '../../components/environment/GithubIcons';
import { MessageBody } from '../../components/MessageBody';
import { shortModelName } from '../../components/ModelIcon';
import { Button } from '../../components/ui/Button';
import { Row, rowFill } from '../../components/ui/Row';
import { DesignSection } from './DesignSection';
import { PanelSection, PanelText } from './PanelSection';
import { PausedWorker } from './PausedWorker';
import { ProjectAgentAvatar } from './ProjectAgentAvatar';
import { leadIsRunning, workerIsRunning } from './projectActivity';
import { acceptProjectTask, readProjectFile } from './projectCommands';
import { handoffPath } from './handoffFile';
import { workerAgent } from './projectNames';
import { workerStatus } from './statusWords';
import { useModelName, useTaskPullRequest } from './TaskBadges';
import { shownTaskState, type ShownTaskState } from './taskGroups';
import type { ContextRead } from './projectContext';
import { StartsWith } from './StartsWith';
import { TaskBasisSection } from './TaskBasisSection';
import { reportLine, taskSteps } from './taskSteps';
import { TaskOutputs } from './TaskOutputs';
import { useProjectRead, type ProjectRead } from './useProjectRead';
import { useAnswers } from './waitingAnswers';
import { useTasksNeedingYou } from './waitingEntries';
import { usePullRequestRead } from './WorkerPullRequestCard';

const briefPath = (taskId: string) => `tasks/${taskId}/BRIEF.md`;

/** One task from its brief to the lead's check, each step as the records have it. */
export function TaskView({
  project,
  plan,
  task,
  artifacts,
  projectArtifacts,
  outputsLoading = false,
  outputsError = null,
  onRetryOutputs,
  screensOpen,
  onToggleScreens,
  onOpenWorker,
  onOpenTask,
  onOpenBrief,
  onOpenHandoff,
  onOpenArtifact,
  onOpenBasisArtifact,
  onOpenDoc,
  onOpenConditions,
  context,
}: {
  context: ContextRead;
  project: ProjectView;
  plan: ProjectRead<ProjectPlan | null>;
  task: ProjectTaskView;
  /** The Library outputs this task's workers saved. */
  artifacts: readonly ArtifactRecord[];
  /** All live Library outputs in the Project, for resolving explicit task basis links. */
  projectArtifacts?: readonly ArtifactRecord[];
  outputsLoading?: boolean;
  outputsError?: string | null;
  onRetryOutputs?: () => void;
  screensOpen: boolean;
  onToggleScreens: () => void;
  onOpenWorker: (workerId: string) => void;
  onOpenTask: (taskId: string) => void;
  onOpenBrief: () => void;
  onOpenHandoff: (path: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onOpenBasisArtifact?: (artifact: ArtifactRecord, triggerId: string) => void;
  onOpenDoc: (id: string) => void;
  /** Absent for a Project that keeps no acceptance conditions. */
  onOpenConditions?: () => void;
}) {
  const spec = plan.value?.tasks.find(({ id }) => id === task.id);
  const { runs, reviewed, reviews, plannedReviews } = taskSteps(project, plan.value, task);
  const need = useTasksNeedingYou(project).get(task.id);
  const answers = useAnswers();
  const leadRunning = useStoreSelector((state) => leadIsRunning(project, state.sessions));
  const waitsFor = task.waitsFor
    ?.map((id) => project.tasks.find((other) => other.id === id)?.title ?? 'another task')
    .join(', ');
  const state = shownTaskState(task);
  let notStarted = waitsFor ? `Waits for ${waitsFor}` : 'Not started yet';
  if (task.cancelled) notStarted = 'Never started';
  const check = checkStep(task, state, leadRunning);
  const reports = task.workers.filter((worker) => worker.reportedAt !== undefined);
  const cleanups = task.workers.flatMap((worker) => worker.cleanup ?? []);

  return (
    <div data-testid="project-task-view" className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      {plan.error && (
        <div role="alert" className="flex items-center gap-2 px-3 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            Couldn&apos;t read the plan: {plan.error}
          </span>
          <Button size="sm" onClick={plan.retry}>
            Retry
          </Button>
        </div>
      )}
      {need && (
        <div className="flex items-center gap-2 px-3 pt-1 text-body text-warning">
          <span className="min-w-0 flex-1">
            {need.waited === 'approval'
              ? 'Waiting for your approval'
              : need.waited === 'question'
                ? 'Asked you a question'
                : 'Waiting for your decision'}
          </span>
          <Button
            size="sm"
            onClick={() => {
              answers.reveal(need.key);
            }}
          >
            Answer in chat
          </Button>
        </div>
      )}
      {state === 'paused' &&
        task.workers
          .filter((worker) => worker.state === 'paused')
          .map((worker) => (
            <PausedWorker key={worker.id} project={project} task={task} worker={worker} />
          ))}
      <DesignSection key={task.id} project={project} task={task} />
      <TaskBasisSection
        key={`basis:${task.id}`}
        project={project}
        task={task}
        projectArtifacts={projectArtifacts ?? artifacts}
        outputsLoading={outputsLoading}
        outputsError={outputsError}
        onRetryOutputs={onRetryOutputs}
        onOpenArtifact={
          onOpenBasisArtifact ??
          ((artifact) => {
            onOpenArtifact(artifact);
          })
        }
      />
      <TaskOutputs
        task={task}
        artifacts={artifacts}
        screensOpen={screensOpen}
        onToggleScreens={onToggleScreens}
        onOpen={onOpenArtifact}
      />
      <PanelSection title="How it goes">
        <ol className="flex flex-col">
          <BriefStep
            project={project}
            task={task}
            assumptions={spec?.assumptions ?? []}
            onOpen={onOpenBrief}
          />
          {reviews === undefined && !runs.some(({ title }) => title !== 'Review') && (
            <Step mark={<Mark status="ready" />} title="Build" says={notStarted} />
          )}
          {/* In the order they were started, so a rebuild reads after the review that asked for it. */}
          {runs.map(({ title, worker }) => (
            <WorkerStep key={worker.id} title={title} worker={worker} onOpen={onOpenWorker} />
          ))}
          {plannedReviews.map((review) => (
            <Step
              key={review.id}
              mark={<Mark status="ready" />}
              title="Review"
              says={`Planned as “${review.title}”, not started`}
              onOpen={() => {
                onOpenTask(review.id);
              }}
              label={`Open ${review.title}`}
            />
          ))}
          {reviews !== undefined && !reviewed && (
            <Step mark={<Mark status="ready" />} title="Review" says={notStarted} />
          )}
          {reviews === undefined && !reviewed && !plannedReviews.length && (
            <Step
              mark={<Minus aria-hidden="true" className="size-icon-sm text-muted" />}
              title="Review"
              says={plan.value === undefined ? 'Reading the plan…' : 'No review was arranged'}
            />
          )}
          <PullRequestSteps project={project} workers={runs.map(({ worker }) => worker)} />
          <Step
            mark={<Mark status={check.mark} />}
            title={check.title}
            says={check.says}
            warm={task.unaccepted}
          >
            {task.resolvedSummary && (
              <p className="pt-1 text-body text-primary">{task.resolvedSummary}</p>
            )}
            {spec?.doneWhen && (
              <p className="pt-1 text-body text-muted">Done when: {spec.doneWhen}</p>
            )}
            {task.unaccepted && <AcceptButton projectId={project.id} taskId={task.id} />}
            {onOpenConditions && (
              <Button
                variant="ghost"
                size="sm"
                data-panel-trigger="conditions"
                className="-ml-2.5 mt-1"
                onClick={onOpenConditions}
              >
                Conditions and evidence
              </Button>
            )}
          </Step>
        </ol>
      </PanelSection>
      {state !== 'done' && (
        <StartsWith context={context} task={task} onOpenDoc={onOpenDoc} onOpenBrief={onOpenBrief} />
      )}
      {task.workers.map(({ id, title, missingReport }) =>
        missingReport ? <PanelText key={id}>{`${title}\n${missingReport}`}</PanelText> : null,
      )}
      {reports.length > 0 && (
        <PanelSection title="What they left for the next one">
          {reports.map((worker) => (
            <Row
              key={worker.id}
              data-panel-trigger={`handoff:${worker.id}`}
              icon={<ProjectAgentAvatar agent={workerAgent(worker)} />}
              label={`Handoff from ${worker.title}`}
              meta={formatRelativeTime(worker.reportedAt ?? 0)}
              onClick={() => {
                onOpenHandoff(handoffPath(task.id, worker.id));
              }}
            />
          ))}
        </PanelSection>
      )}
      {cleanups.map((cleanup, index) => (
        <PanelText key={index} muted>
          {cleanup.state === 'kept' ? `Worktree kept: ${cleanup.reason}` : 'Worktree removed'}
        </PanelText>
      ))}
      {task.workers.map(({ id, remoteCleanup }) =>
        remoteCleanup ? (
          <PanelText key={id} muted>
            Remote branch{' '}
            {remoteCleanup.state === 'checking' ? 'recovery pending' : remoteCleanup.state}
            {' · '}
            {remoteCleanup.repository} / {remoteCleanup.branch} ({remoteCleanup.head}).{' '}
            {remoteCleanup.reason}
          </PanelText>
        ) : null,
      )}
    </div>
  );
}

/* The last step: the lead's check, or how the task was closed without one. */
function checkStep(
  { cancelled, unaccepted, resolvedAt }: ProjectTaskView,
  state: ShownTaskState,
  leadRunning: boolean,
): { title: string; says: string; mark: GlyphStatus } {
  const when = resolvedAt ? ` ${formatRelativeTime(resolvedAt)}` : '';
  if (cancelled) return { title: 'Outcome', says: `Cancelled${when}`, mark: 'interrupted' };
  if (unaccepted)
    return { title: 'Acceptance', says: `Done${when}, not accepted yet`, mark: 'settled' };
  // The user may have been the one to accept it, so no one is named.
  if (state === 'done') return { title: 'Acceptance', says: `Accepted${when}`, mark: 'settled' };
  const title = 'The lead checks';
  if (state === 'checking' && leadRunning)
    return { title, says: 'The lead is checking the result', mark: 'working' };
  return { title, says: 'Not checked yet', mark: 'ready' };
}

function AcceptButton({ projectId, taskId }: { projectId: string; taskId: string }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 pt-1">
      <Button
        size="sm"
        busy={sending}
        loading={sending}
        onClick={() => {
          setSending(true);
          setError(undefined);
          acceptProjectTask(projectId, taskId)
            .catch((cause: unknown) => {
              setError(cause instanceof Error ? cause.message : String(cause));
            })
            .finally(() => {
              setSending(false);
            });
        }}
      >
        Mark accepted
      </Button>
      {error && (
        <p role="alert" className="break-words text-caption text-danger">
          Couldn&apos;t mark it accepted: {error}
        </p>
      )}
    </div>
  );
}

/** The task's brief as the lead wrote it. */
export function BriefView({ project, taskId }: { project: ProjectView; taskId: string }) {
  const brief = useBrief(project, taskId);
  return (
    <div data-testid="project-brief" className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-1">
      {brief.value ? (
        <MessageBody text={brief.value.content} live={false} />
      ) : brief.error ? (
        <div role="alert" className="flex items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            Couldn&apos;t read the brief: {brief.error}
          </span>
          <Button size="sm" onClick={brief.retry}>
            Retry
          </Button>
        </div>
      ) : (
        <p className="text-body text-muted">Opening the brief…</p>
      )}
    </div>
  );
}

function useBrief(project: ProjectView, taskId: string) {
  const read = useCallback((id: string) => readProjectFile(id, briefPath(taskId)), [taskId]);
  return useProjectRead(project.id, project.updatedAt, read);
}

function BriefStep({
  project,
  task,
  assumptions,
  onOpen,
}: {
  project: ProjectView;
  task: ProjectTaskView;
  assumptions: readonly string[];
  onOpen: () => void;
}) {
  const brief = useBrief(project, task.id);
  // The sidecar's words for a file nobody wrote; any other failure is one to show.
  const missing = brief.error?.endsWith('does not exist yet.');
  const written = brief.value !== undefined;
  const says = written
    ? 'Written by the lead'
    : missing
      ? task.workers.length
        ? 'No brief was saved'
        : 'The lead writes it when the task starts'
      : brief.error
        ? `Couldn't read it: ${brief.error}`
        : 'Reading…';
  return (
    <Step
      mark={<Mark status={written ? 'settled' : 'ready'} />}
      title="Brief"
      says={says}
      // There from the first frame, so coming back from the brief finds it to focus.
      onOpen={task.workers.length && !missing ? onOpen : undefined}
      label="Open the brief"
      trigger="brief"
    >
      {assumptions.length > 0 && (
        <p className="pt-1 text-body text-muted">Assumes: {assumptions.join('; ')}</p>
      )}
    </Step>
  );
}

function WorkerStep({
  title,
  worker,
  onOpen,
}: {
  title: string;
  worker: ProjectWorkerView;
  onOpen: (workerId: string) => void;
}) {
  const session = useStoreSelector((state) => {
    const id = worker.appSessionId;
    return id && id in state.sessions ? state.sessions[id] : undefined;
  });
  const running = useStoreSelector((state) => workerIsRunning(worker, state.sessions));
  const model = useModelName(
    session?.provider ?? worker.harness,
    session?.modelId ?? worker.modelId,
  );
  const status = workerStatus(worker, running);
  const report = reportLine(worker);
  return (
    <Step
      mark={<Mark status={status.glyph} />}
      title={title}
      says={status.text}
      warm={status.tone === 'warning'}
      trailing={
        <span className="flex min-w-0 items-center gap-2 text-caption text-muted">
          <ProjectAgentAvatar agent={workerAgent(worker)} />
          {model && <span className="truncate">{shortModelName(model)}</span>}
        </span>
      }
      onOpen={
        worker.appSessionId
          ? () => {
              onOpen(worker.id);
            }
          : undefined
      }
      label={`Open ${worker.title}`}
      trigger={`worker:${worker.id}`}
    >
      {report && <p className="line-clamp-2 break-words pt-0.5 text-body text-muted">{report}</p>}
    </Step>
  );
}

/* The task's pull requests as DROIDEX knows them, then as GitHub answers when
   the task is opened, which alone tells of conflicts and review decisions. */
function PullRequestSteps({
  project,
  workers,
}: {
  project: ProjectView;
  workers: readonly ProjectWorkerView[];
}) {
  const { pullRequests } = useTaskPullRequest(workers);
  if (!pullRequests.length)
    return (
      <Step
        mark={<Minus aria-hidden="true" className="size-icon-sm text-muted" />}
        title="Pull request"
        says="No pull request recorded"
      />
    );
  return pullRequests.map((pr) => (
    <PullRequestStep key={canonicalPrUrl(pr.url)} cwd={project.cwd} pr={pr} />
  ));
}

function PullRequestStep({ cwd, pr }: { cwd: string; pr: ShownPullRequest }) {
  const watch = useStoreSelector((state) => prWatchOn(state.prWatches, pr.url));
  const { pr: detail, loading } = usePullRequestRead(cwd, pr);
  // Merged is final, so a later word from the chat or watch outranks an older read.
  const state = pr.state?.toUpperCase() === 'MERGED' ? pr.state : (detail?.state ?? pr.state);
  const kind = state ? prKind({ state, isDraft: detail?.isDraft ?? pr.isDraft }) : undefined;
  const checks = detail?.checks ?? checksRollup(watch?.checks) ?? pr.checks;
  const open = kind === 'open' || kind === 'draft';
  const conflicted = open && detail?.mergeable === 'conflicting';
  const changes = open && detail?.reviewDecision === 'changes_requested';
  const words = [
    kind ? prKindLabel(kind) : loading ? 'Reading from GitHub…' : 'State not read yet',
    detail?.baseRefName &&
      (kind === 'merged' ? `into ${detail.baseRefName}` : `onto ${detail.baseRefName}`),
    open && checks && CHECK_WORDS[checks],
    changes && 'Changes requested',
    conflicted && 'Has merge conflicts',
  ].filter(Boolean);
  return (
    <Step
      mark={
        kind ? (
          <PrStateIcon kind={kind} size={14} checks={checks} plain />
        ) : (
          <GitPullRequest aria-hidden="true" className="size-icon-sm text-muted" />
        )
      }
      title={pr.number ? `Pull request #${String(pr.number)}` : 'Pull request'}
      says={words.join(' · ')}
      warm={conflicted || changes || (open && checks === 'fail')}
      onOpen={() => {
        void openExternal(pr.url);
      }}
      label={`Open pull request #${String(pr.number)}`}
    />
  );
}

const CHECK_WORDS = {
  pass: 'Checks passing',
  fail: 'Checks failing',
  pending: 'Checks running',
} as const;

function Mark({ status }: { status: GlyphStatus }) {
  return <ActivityStatusGlyph status={status} decorative />;
}

function Step({
  mark,
  title,
  says,
  warm = false,
  trailing,
  onOpen,
  label,
  trigger,
  children,
}: {
  mark: ReactNode;
  title: string;
  says: string;
  /** It waits on someone. */
  warm?: boolean;
  trailing?: ReactNode;
  onOpen?: () => void;
  /** What opening it does, for a step that opens something. */
  label?: string;
  trigger?: string;
  children?: ReactNode;
}) {
  return (
    <li className="group/step relative flex flex-col">
      {/* The steps stand on one line, from each mark to the next. */}
      <span
        aria-hidden="true"
        className="absolute w-px bg-divider-strong group-last/step:hidden"
        style={{ left: 19.5, top: 28, bottom: -4 }}
      />
      <div className={`flex gap-2 px-3 py-1.5 ${onOpen ? `group ${rowFill(false)}` : ''}`}>
        {onOpen && (
          <button
            type="button"
            data-panel-trigger={trigger}
            aria-label={`${label ?? title}, ${says}`}
            onClick={onOpen}
            className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          />
        )}
        <span className="flex h-5 w-icon-md shrink-0 items-center justify-center">{mark}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3">
            <span className="shrink-0 text-body-strong text-primary">{title}</span>
            {trailing}
          </div>
          <p className={`break-words text-body ${warm ? 'text-warning' : 'text-muted'}`}>{says}</p>
        </div>
      </div>
      {/* Outside the button's row, so what a step adds can hold its own controls. */}
      {children && <div className="pl-9 pr-3">{children}</div>}
    </li>
  );
}
