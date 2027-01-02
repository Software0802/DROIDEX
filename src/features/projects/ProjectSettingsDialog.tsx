import { lazy, useState } from 'react';
import { Bell, Brain, Gauge, GitBranch, Lock, Settings, X } from '@droidex/icons';
import type { ProjectCleanupPreviewEntry, ProjectDetailView, ProjectView } from '@droidex/protocol';
import { useBusyAction } from '../../hooks/useBusyAction';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { Dialog, DialogActions, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { LazyBoundary } from '../../components/ui/LazyBoundary';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Row, RowCaret } from '../../components/ui/Row';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { useProject } from './client';
import { formatBytes } from './formatBytes';
import {
  previewProjectCleanup,
  readProjectDetail,
  renameProject,
  setProjectCleanup,
  setProjectLook,
  setProjectPreference,
} from './projectCommands';
import { projectMark } from './ProjectMarkBadge';
import { ProjectMarkPicker } from './ProjectMarkPicker';
import { useProjectRead, type ProjectRead } from './useProjectRead';
import { ProjectInstructions } from './ProjectInstructions';
import { ProjectModels } from './ProjectModels';
import { ProjectNotificationsPage } from './ProjectNotificationsPage';

const LIMIT_STATE_LABELS: Record<ProjectDetailView['routingRationale']['limitState'], string> = {
  known: 'Known',
  stale: 'Stale',
  unknown: 'Unknown time',
};

const CLEANUP_VERDICT_LABELS: Record<ProjectCleanupPreviewEntry['verdict'], string> = {
  'eligible-candidate': 'Eligible candidate',
  retain: 'Retain',
  'unverifiable-retain': 'Unverifiable — retain',
};

// It draws the Bots, which nothing else about a Project needs.
const ProjectAccessPage = lazy(async () => ({
  default: (await import('./ProjectAccessPage')).ProjectAccessPage,
}));

const ProjectEnvironmentPage = lazy(async () => ({
  default: (await import('./ProjectEnvironmentPage')).ProjectEnvironmentPage,
}));

const ProjectUsagePage = lazy(async () => ({
  default: (await import('./ProjectUsagePage')).ProjectUsagePage,
}));

const ProjectMemoryPage = lazy(async () => ({
  default: (await import('./ProjectMemoryPage')).ProjectMemoryPage,
}));

const PAGES = {
  general: { label: 'General', icon: Settings, Page: GeneralPage },
  memory: { label: 'Memory', icon: Brain, Page: ProjectMemoryPage },
  access: { label: 'Access', icon: Lock, Page: ProjectAccessPage },
  environment: { label: 'Environment', icon: GitBranch, Page: ProjectEnvironmentPage },
  notifications: { label: 'Notifications', icon: Bell, Page: ProjectNotificationsPage },
  usage: { label: 'Usage', icon: Gauge, Page: ProjectUsagePage },
} as const;

const PAGE_ORDER = [
  'general',
  'memory',
  'access',
  'environment',
  'notifications',
  'usage',
] as const;

/* The Project's own settings. The lead's harness and model remain the
   composer's to pick, and archiving and deleting live in the Project's menu. */
export function ProjectSettingsDialog({
  project: opened,
  page: openedPage = 'general',
  onClose,
}: {
  project: ProjectView;
  page?: keyof typeof PAGES;
  onClose: () => void;
}) {
  // The opener may hold the Project as it was when it opened this.
  const project = useProject(opened.id) ?? opened;
  const [shown, setShown] = useState<keyof typeof PAGES>(openedPage);
  const { label, Page } = PAGES[shown];

  return (
    // One height for every page, so the window does not jump between them.
    <Dialog size="content" onClose={onClose} className="relative h-dialog-expanded">
      <DialogTitle className="truncate pr-10">{project.name} settings</DialogTitle>
      <div className="absolute right-3 top-3">
        <Button variant="ghost" size="sm" icon={X} aria-label="Close" onClick={onClose} />
      </div>
      <div className="mt-4 flex min-h-0 flex-1 gap-6 phone:flex-col phone:gap-3">
        <nav aria-label="Settings" className="-mx-3 flex w-44 shrink-0 flex-col phone:w-auto">
          {PAGE_ORDER.map((page) => {
            const { label: name, icon: Icon } = PAGES[page];
            return (
              <Row
                key={page}
                icon={<Icon className="size-icon-md" />}
                label={name}
                active={page === shown}
                aria-current={page === shown ? 'page' : undefined}
                onClick={() => {
                  setShown(page);
                }}
              />
            );
          })}
        </nav>
        <section
          aria-label={label}
          className="-mr-6 flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto pb-1 pl-3 pr-6"
        >
          <LazyBoundary
            error={
              <p role="alert" className="text-body text-danger">
                This page could not load. Reload the window to try again.
              </p>
            }
          >
            <Page project={project} />
          </LazyBoundary>
        </section>
      </div>
    </Dialog>
  );
}

function GeneralPage({ project }: { project: ProjectView }) {
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [name, setName] = useState(project.name);
  const { busy, run } = useBusyAction();
  const [error, setError] = useState<string>();
  const [rationaleOpen, setRationaleOpen] = useState(true);
  const detail = useProjectRead(project.id, project.updatedAt, readProjectDetail);
  const cleanup = useProjectRead(project.id, project.updatedAt, previewProjectCleanup);

  const change = async (request: () => Promise<void>) => {
    setError(undefined);
    try {
      await request();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <>
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => change(() => renameProject(project.id, name.trim())));
        }}
      >
        <Field label="Name" className="min-w-0 flex-1">
          <Input
            value={name}
            maxLength={200}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </Field>
        <Button
          type="submit"
          loading={busy}
          disabled={busy || !name.trim() || name.trim() === project.name}
        >
          Save
        </Button>
      </form>
      <ProjectMarkPicker
        value={projectMark(project)}
        onChange={(mark) => {
          void change(() => setProjectLook(project.id, { mark }));
        }}
      />
      <div className="-mx-4">
        <SettingRow
          label="Bypass permissions"
          description="Workers do routine steps without asking. Merging to main, releases, changes outside their folders, payments, messages and sign-ins wait for you. DROIDEX can’t stop what a script, a remote command or a browser click does. When off, the lead answers what workers ask."
          switchControl
        >
          <Switch
            label="Bypass permissions"
            checked={project.autoApprove !== false}
            disabled={busy}
            onChange={(enabled) => {
              void run(() =>
                change(() => setProjectPreference(project.id, { kind: 'auto-approve', enabled })),
              );
            }}
          />
        </SettingRow>
        <SettingRow
          label="Unattended mode"
          description="Keep working through usage resets and turn down changes outside the workers’ folders. Decisions that need you wait here."
          switchControl
        >
          <Switch
            label="Unattended mode"
            checked={
              !!project.unattended &&
              project.unattended.endedAt === undefined &&
              project.archivedAt === undefined
            }
            disabled={busy || project.archivedAt !== undefined}
            onChange={(enabled) => {
              void run(() =>
                change(() => setProjectPreference(project.id, { kind: 'unattended', enabled })),
              );
            }}
          />
        </SettingRow>
      </div>
      {project.unattended && <UnattendedActivity project={project} period={project.unattended} />}
      <ProjectInstructions project={project} />
      <ProjectModels project={project} />
      {error && (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      )}
      {/* The row brings its own inset, which the page already has. */}
      <div className="-mx-4">
        <SettingRow
          label="Automatically clean up merged tasks"
          description={
            project.cleanupAuthorized && !project.cleanupRemoteAuthorized
              ? 'Turn cleanup off and authorize it again to include remote task branches.'
              : 'Starts in preview mode. Authorization includes deleting eligible remote task branches.'
          }
          switchControl
        >
          <Switch
            label="Automatically clean up merged tasks"
            checked={project.cleanupAuthorized === true}
            onChange={(enabled) => {
              if (enabled) setConfirmCleanup(true);
              else void change(() => setProjectCleanup(project.id, false));
            }}
          />
        </SettingRow>
      </div>
      {confirmCleanup && (
        <Dialog
          role="alertdialog"
          onClose={() => {
            setConfirmCleanup(false);
          }}
          aria-describedby="project-cleanup-description"
        >
          <DialogTitle>Authorize automatic cleanup?</DialogTitle>
          <p id="project-cleanup-description" className="mt-3 text-body text-secondary">
            After a task merges into this Project’s integration branch or main, DROIDEX can clean up
            eligible registered worktrees, dependency copies, build outputs, and temporary
            directories. It can delete eligible local and GitHub remote task branches and stop
            isolated tests that their launchers still own. You can revoke this permission in Project
            settings.
          </p>
          <DialogActions>
            <Button
              variant="ghost"
              onClick={() => {
                setConfirmCleanup(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmCleanup(false);
                void change(() => setProjectCleanup(project.id, true));
              }}
            >
              Authorize cleanup
            </Button>
          </DialogActions>
        </Dialog>
      )}
      <RoutingRationaleSection
        project={project}
        detail={detail}
        cleanup={cleanup}
        open={rationaleOpen}
        onToggle={() => {
          setRationaleOpen((current) => !current);
        }}
      />
    </>
  );
}

function UnattendedActivity({
  project,
  period,
}: {
  project: ProjectView;
  period: NonNullable<ProjectView['unattended']>;
}) {
  const reports = project.tasks
    .flatMap(({ title, workers }) =>
      workers.flatMap((worker) =>
        worker.lastReport &&
        worker.reportedAt !== undefined &&
        worker.reportedAt >= period.startedAt &&
        worker.reportedAt <= (period.endedAt ?? Infinity)
          ? [{ title, text: worker.lastReport, at: worker.reportedAt }]
          : [],
      ),
    )
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);
  return (
    <section aria-label="Unattended activity" className="flex flex-col gap-2 text-body">
      <h3 className="text-body-strong">Unattended activity</h3>
      <p className="text-text-muted">
        {period.approvalCount > 0 && `${String(period.approvalCount)} approved by the lead · `}
        {project.waiting.length} waiting for you
      </p>
      {reports.map(({ title, text, at }, index) => (
        <p key={`${String(at)}-${String(index)}`} className="line-clamp-2">
          {title} · {text}
        </p>
      ))}
      {period.approved.map((description, index) => (
        <p key={index}>Approved · {description}</p>
      ))}
      {project.waiting.slice(0, 5).map(({ id, text }) => (
        <p key={id} className="line-clamp-2">
          Waiting · {text}
        </p>
      ))}
    </section>
  );
}

/** Quiet, strictly read-only routing rationale for Project settings. */
export function RoutingRationaleSection({
  project,
  detail,
  cleanup,
  open,
  onToggle,
}: {
  project: ProjectView;
  detail: ProjectRead<ProjectDetailView>;
  cleanup: ProjectRead<ProjectCleanupPreviewEntry[]>;
  open: boolean;
  onToggle: () => void;
}) {
  const leadLabel = `${PROVIDER_LABELS[project.lead.provider]}${
    project.lead.modelId ? ` · ${project.lead.modelId}` : ''
  }`;
  const value = detail.value;
  const activeRestrictions = value
    ? value.restrictions.filter((item) => item.status === 'active')
    : [];
  const pendingRestrictions = value
    ? value.restrictions.filter((item) => item.status === 'pending-clarification')
    : [];
  const limitTime =
    value?.routingRationale.limitReadAt !== null &&
    value?.routingRationale.limitReadAt !== undefined
      ? `${formatRelativeTime(value.routingRationale.limitReadAt)} (${LIMIT_STATE_LABELS[value.routingRationale.limitState]})`
      : 'Unknown time';

  return (
    <section
      aria-label="Routing rationale"
      data-testid="project-routing-rationale"
      className="-mx-3 flex min-w-0 flex-col"
    >
      <Row
        label="Routing rationale"
        meta="Read-only"
        trailing={<RowCaret open={open} />}
        aria-expanded={open}
        onClick={onToggle}
      />
      <p className="px-3 pb-1 text-caption text-muted">
        Read-only. For Project worker assignments, if the assigned model runs out of allowance,
        DROIDEX automatically hands the assignment to an eligible candidate when one is available.
        If you name a model, DROIDEX asks before switching. After two consecutive crashes, DROIDEX
        can retry at a higher tier if an eligible candidate is available. If no eligible candidate
        is available, the assignment waits.
      </p>
      <Collapse open={open}>
        <div className="flex min-w-0 flex-col gap-3 px-3 pb-2 pt-1">
          <RoutingRationaleBody
            leadLabel={leadLabel}
            project={project}
            detail={detail}
            limitTime={limitTime}
            activeRestrictions={activeRestrictions}
            pendingRestrictions={pendingRestrictions}
          />
          <CleanupSummary cleanup={cleanup} />
        </div>
      </Collapse>
    </section>
  );
}

function RecentRoutes({ project }: { project: ProjectView }) {
  const routes = project.tasks
    .flatMap((task) =>
      task.workers.flatMap((worker) => (worker.route ? [{ worker, route: worker.route }] : [])),
    )
    .sort((a, b) => b.route.at - a.route.at)
    .slice(0, 5);
  if (!routes.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-label text-muted">Recent dispatches</p>
      <ul className="flex flex-col gap-3">
        {routes.map(({ worker, route }) => (
          <li key={worker.id} className="min-w-0 text-body text-secondary">
            <p className="break-words text-primary">
              {worker.title} · {route.model}
            </p>
            <p className="break-words">{route.modelWhy}</p>
            {route.allowance &&
              (route.allowance.left !== undefined || route.allowance.resetsAt !== undefined) && (
                <p className="break-words tabular-nums text-muted">
                  {route.allowance.left !== undefined && `${String(route.allowance.left)}% left`}
                  {route.allowance.left !== undefined &&
                    route.allowance.resetsAt !== undefined &&
                    ' · '}
                  {route.allowance.resetsAt !== undefined &&
                    `Resets ${new Date(route.allowance.resetsAt).toLocaleString()}`}
                </p>
              )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RoutingRationaleBody({
  leadLabel,
  project,
  detail,
  limitTime,
  activeRestrictions,
  pendingRestrictions,
}: {
  leadLabel: string;
  project: ProjectView;
  detail: ProjectRead<ProjectDetailView>;
  limitTime: string;
  activeRestrictions: ProjectDetailView['restrictions'];
  pendingRestrictions: ProjectDetailView['restrictions'];
}) {
  const { value } = detail;
  if (detail.error && !value) {
    return (
      <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
        <span className="min-w-0 flex-1 break-words">
          Couldn&apos;t load routing rationale: {detail.error} Try again.
        </span>
        <Button size="sm" onClick={detail.retry}>
          Retry
        </Button>
      </div>
    );
  }
  if (!value) return <p className="text-body text-muted">Loading routing rationale…</p>;

  return (
    <>
      {detail.error && (
        <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            Couldn&apos;t refresh routing rationale: {detail.error} Try again.
          </span>
          <Button size="sm" onClick={detail.retry}>
            Retry
          </Button>
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <p className="truncate text-body text-primary">Current lead: {leadLabel}</p>
        <p className="break-words text-caption text-secondary">
          {value.routingRationale.summary || 'No additional routing notes.'}
        </p>
        <p className="text-caption tabular-nums text-muted">Limit reading: {limitTime}</p>
      </div>
      <RecentRoutes project={project} />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-label tabular-nums text-muted">
          Active restrictions ({activeRestrictions.length})
        </p>
        {activeRestrictions.length === 0 ? (
          <p className="text-caption text-muted">No active restrictions or exclusions.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {activeRestrictions.map((item) => (
              <li key={item.id} className="break-words text-caption text-secondary">
                {item.verbatim} (Scope {item.scope} · r{item.ruleRevision})
              </li>
            ))}
          </ul>
        )}
      </div>
      {pendingRestrictions.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-label tabular-nums text-warning">
            Pending confirmation ({pendingRestrictions.length})
          </p>
          <ul className="flex flex-col gap-1">
            {pendingRestrictions.map((item) => (
              <li key={item.id} className="break-words text-caption text-warning">
                {item.verbatim}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function CleanupSummary({ cleanup }: { cleanup: ProjectRead<ProjectCleanupPreviewEntry[]> }) {
  const cleanupEntries = cleanup.value;
  const eligibleCount = cleanupEntries?.filter((e) => e.verdict === 'eligible-candidate').length;
  const retainCount = cleanupEntries?.filter((e) => e.verdict === 'retain').length;
  const unverifiableCount = cleanupEntries?.filter(
    (e) => e.verdict === 'unverifiable-retain',
  ).length;

  return (
    <div data-testid="settings-cleanup-summary" className="flex min-w-0 flex-col gap-1">
      <p className="text-label tabular-nums text-muted">
        Cleanup preview{cleanupEntries && <> ({cleanupEntries.length})</>}
      </p>
      <p className="text-caption text-muted">Read-only preview (no files deleted).</p>
      {cleanup.loading && <p className="text-caption text-muted">Loading cleanup preview…</p>}
      {cleanup.error && (
        <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            Couldn&apos;t load cleanup preview: {cleanup.error} Try again, or use Run preview on the
            Cleanup page.
          </span>
          <Button size="sm" onClick={cleanup.retry} disabled={cleanup.loading}>
            Retry
          </Button>
        </div>
      )}
      {!cleanupEntries ? null : cleanupEntries.length === 0 ? (
        <p className="text-caption text-muted">No task resources found.</p>
      ) : (
        <>
          <p className="text-caption tabular-nums text-secondary">
            Eligible {eligibleCount} · Retain {retainCount} · Unverifiable {unverifiableCount}
          </p>
          <ul className="flex flex-col gap-1">
            {cleanupEntries.map((entry) => (
              <li
                key={`${entry.resourceKind ?? 'worktree'}:${entry.canonicalPath}:${entry.branch}`}
                data-verdict={entry.verdict}
                className="flex min-w-0 flex-col text-caption"
              >
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-secondary">{entry.branch}</span>
                  <span
                    className={
                      entry.verdict === 'eligible-candidate'
                        ? 'shrink-0 text-muted'
                        : 'shrink-0 text-warning'
                    }
                  >
                    {CLEANUP_VERDICT_LABELS[entry.verdict]}
                  </span>
                </div>
                <span className="break-words tabular-nums text-muted">
                  Est. {formatBytes(entry.estimatedLogicalBytes)}
                  {entry.retainReasons.length > 0 ? ` · ${entry.retainReasons.join('; ')}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
