import { useRef, useState } from 'react';
import type { ProjectDetailView, ProjectView } from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Row, RowCaret } from '../../components/ui/Row';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { formatBytes } from './formatBytes';
import {
  readProjectDetail,
  renameProject,
  setProjectCleanup,
  setProjectLook,
} from './projectCommands';
import { projectMark } from './ProjectMarkBadge';
import { ProjectMarkPicker } from './ProjectMarkPicker';
import { useProjectRead, type ProjectRead } from './useProjectRead';

const LIMIT_STATE_LABELS: Record<ProjectDetailView['routingRationale']['limitState'], string> = {
  known: 'Known',
  stale: 'Stale',
  unknown: 'Unknown time',
};

const CLEANUP_VERDICT_LABELS: Record<
  ProjectDetailView['cleanupPreview'][number]['verdict'],
  string
> = {
  'eligible-candidate': 'Eligible candidate',
  retain: 'Retain',
  'unverifiable-retain': 'Unverifiable — retain',
};

/* The Project's name and mark, and a quiet read-only routing rationale section.
   The lead's harness and model remain the composer's to pick, and archiving
   and deleting live in the Project's menu. */
export function ProjectSettingsDialog({
  project,
  onClose,
  detailOverride,
}: {
  project: ProjectView;
  onClose: () => void;
  /** Optional injected read state for deterministic rendering tests. */
  detailOverride?: ProjectRead<ProjectDetailView>;
}) {
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [rationaleOpen, setRationaleOpen] = useState(true);
  const nameRef = useRef<HTMLInputElement>(null);
  const liveDetail = useProjectRead(project.id, project.updatedAt, readProjectDetail);
  const detail = detailOverride ?? liveDetail;
  const renamed = name.trim() !== project.name;
  const worn = projectMark(project);
  const [mark, setMark] = useState(worn);
  const remarked = mark.icon !== worn.icon || mark.hue !== worn.hue;
  const changed = renamed || remarked;
  const [cleanup, setCleanup] = useState(project.autoCleanup !== false);

  const toggleCleanup = (enabled: boolean) => {
    setCleanup(enabled);
    setError(undefined);
    setProjectCleanup(project.id, enabled).catch((toggleError: unknown) => {
      setCleanup(!enabled);
      setError(toggleError instanceof Error ? toggleError.message : String(toggleError));
    });
  };

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (renamed) await renameProject(project.id, name.trim());
      if (remarked) await setProjectLook(project.id, { mark });
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
      setBusy(false);
    }
  };

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={!busy}
      initialFocusRef={nameRef}
      aria-busy={busy}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && name.trim() && changed) void save();
        }}
      >
        <DialogTitle>Project settings</DialogTitle>
        <DialogBody className="flex flex-col gap-4">
          <Field label="Name">
            <Input
              ref={nameRef}
              value={name}
              maxLength={200}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          <ProjectMarkPicker value={mark} onChange={setMark} />
          {/* The row brings its own inset, which the dialog body already has. */}
          <div className="-mx-4">
            <SettingRow
              label="Remove merged worktrees"
              description="Frees their disk space once a finished task’s work is in the Project branch. Anything unsaved keeps them."
              switchControl
            >
              <Switch label="Remove merged worktrees" checked={cleanup} onChange={toggleCleanup} />
            </SettingRow>
          </div>
          {error && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
          <RoutingRationaleSection
            project={project}
            detail={detail}
            open={rationaleOpen}
            onToggle={() => {
              setRationaleOpen((current) => !current);
            }}
          />
        </DialogBody>
        <DialogActions>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={busy || !name.trim() || !changed}
          >
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** Quiet, strictly read-only routing rationale for Project settings. */
export function RoutingRationaleSection({
  project,
  detail,
  open,
  onToggle,
}: {
  project: ProjectView;
  detail: ProjectRead<ProjectDetailView>;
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
      className="flex min-w-0 flex-col rounded-lg bg-surface p-2"
    >
      <Row
        label="Routing rationale"
        meta="Read-only"
        trailing={<RowCaret open={open} />}
        aria-expanded={open}
        onClick={onToggle}
      />
      <p className="px-3 pb-1 text-caption text-muted">
        Read-only. Models do not switch automatically.
      </p>
      <Collapse open={open}>
        <div className="flex min-w-0 flex-col gap-3 px-3 pb-2 pt-1">
          <RoutingRationaleBody
            leadLabel={leadLabel}
            detail={detail}
            limitTime={limitTime}
            activeRestrictions={activeRestrictions}
            pendingRestrictions={pendingRestrictions}
          />
        </div>
      </Collapse>
    </section>
  );
}

function RoutingRationaleBody({
  leadLabel,
  detail,
  limitTime,
  activeRestrictions,
  pendingRestrictions,
}: {
  leadLabel: string;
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
          Couldn&apos;t load routing rationale: {detail.error}
        </span>
        <Button size="sm" onClick={detail.retry}>
          Retry
        </Button>
      </div>
    );
  }
  if (!value) return <p className="text-body text-muted">Loading routing rationale…</p>;

  const cleanupEntries = value.cleanupPreview;
  const eligibleCount = cleanupEntries.filter((e) => e.verdict === 'eligible-candidate').length;
  const retainCount = cleanupEntries.filter((e) => e.verdict === 'retain').length;
  const unverifiableCount = cleanupEntries.filter(
    (e) => e.verdict === 'unverifiable-retain',
  ).length;

  return (
    <>
      {detail.error && (
        <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">Refresh failed: {detail.error}</span>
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
      <div data-testid="settings-cleanup-summary" className="flex min-w-0 flex-col gap-1">
        <p className="text-label tabular-nums text-muted">
          Worktree preview ({cleanupEntries.length})
        </p>
        <p className="text-caption text-muted">Read-only preview (no files deleted).</p>
        {cleanupEntries.length === 0 ? (
          <p className="text-caption text-muted">No registered worktrees.</p>
        ) : (
          <>
            <p className="text-caption tabular-nums text-secondary">
              Eligible {eligibleCount} · Retain {retainCount} · Unverifiable {unverifiableCount}
            </p>
            <ul className="flex flex-col gap-1">
              {cleanupEntries.map((entry) => (
                <li
                  key={`${entry.canonicalPath}:${entry.branch}`}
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
    </>
  );
}
