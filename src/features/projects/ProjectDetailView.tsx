import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  ProjectCleanupPreviewEntry,
  ProjectConditionEvidenceInput,
  ProjectConditionInput,
  ProjectDetailView,
  ProjectMergeProofInput,
  ProjectView,
} from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { Field, Input } from '../../components/ui/Field';
import { Row, RowCaret } from '../../components/ui/Row';
import { Tabs, type Segment } from '../../components/ui/SegmentedControl';
import { Select, type SelectOption } from '../../components/ui/Select';
import { StatusText } from '../../components/ui/StatusText';
import { Tooltip } from '../../components/ui/Tooltip';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { PanelSection } from './PanelSection';
import {
  decideProjectRestriction,
  previewProjectCleanup,
  readProjectDetail,
  recordProjectEvidence,
  recordProjectTaskCommit,
  retryProjectRestrictionSave,
  updateProjectConditions,
  verifyProjectMergeProof,
} from './projectCommands';
import { taskName } from './projectNames';
import type { ProjectDetailSection } from './ProjectOverviewStrip';
import { useProjectRead, type ProjectRead } from './useProjectRead';

export const UNBOUND_TASK_VALUE = '__project_level__';

const PROJECT_SCOPE_FALLBACK_NOTE =
  'Project-level delivery condition (applies to overall project delivery; does not block individual subtasks).';

const SECTION_TABS: readonly Segment<ProjectDetailSection>[] = [
  { value: 'conditions', label: 'Conditions' },
  { value: 'delivery', label: 'Delivery' },
  { value: 'restrictions', label: 'Restrictions' },
  { value: 'cleanup', label: 'Cleanup' },
];

// Four words do not fit a narrow panel in one row, so they take two.
const SECTION_TABS_NARROW =
  '[@container(max-width:340px)]:h-auto [@container(max-width:340px)]:[&_[role=tablist]]:grid [@container(max-width:340px)]:[&_[role=tablist]]:grid-cols-2 [@container(max-width:340px)]:[&_[role=tab]]:h-control-sm';

const CONDITION_KIND_OPTIONS: readonly SelectOption<ProjectConditionInput['kind']>[] = [
  { value: 'reproduction', label: 'Reproduction' },
  { value: 'fix-verification', label: 'Fix verification' },
  { value: 'independent-review', label: 'Independent review' },
  { value: 'merge-proof', label: 'Merge proof' },
  { value: 'report-delivery', label: 'Report delivery' },
  { value: 'custom', label: 'Custom' },
];

type RecordableEvidenceKind = Exclude<
  ProjectConditionEvidenceInput['kind'],
  'verified-merge-proof'
>;

const EVIDENCE_KIND_OPTIONS: readonly SelectOption<RecordableEvidenceKind>[] = [
  { value: 'verified-repro', label: 'Verified reproduction' },
  { value: 'verified-before-after-test', label: 'Verified before/after test' },
  { value: 'independent-review', label: 'Independent review' },
  { value: 'library-report', label: 'Library report' },
  { value: 'check-run', label: 'Check run' },
  { value: 'package-receipt', label: 'Package receipt' },
  { value: 'release-receipt', label: 'Release receipt' },
];

type EvidenceSourceMode = 'git' | 'library';

const EVIDENCE_SOURCE_OPTIONS: readonly SelectOption<EvidenceSourceMode>[] = [
  { value: 'git', label: 'Git commit and tree' },
  { value: 'library', label: 'Library object' },
];

type RealMergeMethod = 'merge-commit' | 'squash' | 'rebase' | 'cherry-pick';

const MERGE_METHOD_OPTIONS: readonly SelectOption<RealMergeMethod>[] = [
  { value: 'merge-commit', label: 'Merge commit' },
  { value: 'squash', label: 'Squash' },
  { value: 'rebase', label: 'Rebase' },
  { value: 'cherry-pick', label: 'Cherry-pick' },
];

type ConditionStatus = ProjectDetailView['conditions'][number]['status'];
type RestrictionStatus = ProjectDetailView['restrictions'][number]['status'];

const CONDITION_STATUS_META: Record<
  ConditionStatus,
  { label: string; tone: 'neutral' | 'warning' | 'danger' }
> = {
  satisfied: { label: 'Verified', tone: 'neutral' },
  pending: { label: 'Pending', tone: 'neutral' },
  stale: { label: 'Stale', tone: 'warning' },
  'needs-check': { label: 'Needs check', tone: 'warning' },
};

const RESTRICTION_STATUS_META: Record<
  RestrictionStatus,
  { label: string; tone: 'neutral' | 'warning' | 'danger' }
> = {
  active: { label: 'Active', tone: 'neutral' },
  'pending-clarification': { label: 'Needs confirmation', tone: 'warning' },
  superseded: { label: 'Superseded', tone: 'neutral' },
  revoked: { label: 'Revoked', tone: 'neutral' },
};

const OUTCOME_LABELS: Record<ProjectDetailView['actionOutcomes'][number]['outcome'], string> = {
  blocked: 'Blocked',
  'already-sent': 'Already sent',
  unknown: 'Unknown',
  'unconfirmed-stop': 'Unconfirmed stop',
};

const VERDICT_META: Record<
  ProjectCleanupPreviewEntry['verdict'],
  { label: string; tone: 'neutral' | 'warning' | 'danger' }
> = {
  'eligible-candidate': { label: 'Eligible candidate', tone: 'neutral' },
  retain: { label: 'Retain', tone: 'warning' },
  'unverifiable-retain': { label: 'Unverifiable — retain', tone: 'warning' },
};

const STAGE_STATUS_LABELS: Record<string, string> = {
  passed: 'Passed',
  verified: 'Verified',
  'needs-check': 'Needs check',
  'pending-verification': 'Needs check',
  stale: 'Stale',
  'stale-not-covering-combination': 'Stale',
  rejected: 'Rejected',
  'invalidated-by-revert': 'Reverted',
};

const RETAIN_REASON_LABELS: Record<string, string> = {
  'external-borrowing-unverified': 'External borrowing unverified (external-borrowing-unverified)',
  'external-package-inbound-link': 'External package inbound link (external-package-inbound-link)',
  'unmerged-to-target': 'Unmerged to target branch (unmerged-to-target)',
  'unpushed-commits-present': 'Unpushed commits present (unpushed-commits-present)',
  'non-origin-device': 'Non-origin device (non-origin-device)',
  'occupancy-probe-incomplete': 'Occupancy probe incomplete (occupancy-probe-incomplete)',
  'dirty-three-version-divergence': 'Uncommitted changes (dirty-three-version-divergence)',
  'untracked-unique-content': 'Untracked files present (untracked-unique-content)',
  'ignored-local-only-files-present':
    'Ignored local files present (ignored-local-only-files-present)',
  'unique-reflog-reachable-only': 'Unique reflog commits (unique-reflog-reachable-only)',
};

const SHA256_HEX = /^[a-f0-9]{64}$/i;

export function isRevisionConflictError(message: string): boolean {
  return message.includes('REVISION_CONFLICT');
}

/** Normalizes condition drafts for `updateProjectConditions`, keeping explicit `boundTaskId: null` to unbind. */
export function buildConditionUpdatePayload(
  drafts: readonly ProjectConditionInput[],
): ProjectConditionInput[] {
  return drafts
    .map((item) => {
      const bound = item.boundTaskId?.trim();
      return {
        ...item,
        title: item.title.trim(),
        boundTaskId: bound && bound.length > 0 ? bound : null,
      };
    })
    .filter((item) => item.title.length > 0);
}

/** Validates and builds a real evidence payload (Git commit+tree or Library object+version+SHA-256). */
export function buildEvidenceRecordInput(input: {
  kind: RecordableEvidenceKind;
  sourceMode: EvidenceSourceMode;
  forTaskId?: string;
  forTaskRevision: number;
  forConditionRevision: number;
  sourceCommit?: string;
  candidateTree?: string;
  libraryObjectId?: string;
  libraryObjectVersion?: string;
  contentSha256?: string;
  note?: string;
}): { ok: true; evidence: ProjectConditionEvidenceInput } | { ok: false; error: string } {
  const forTaskRevision = Math.max(1, Math.trunc(input.forTaskRevision || 1));
  const forConditionRevision = Math.max(1, Math.trunc(input.forConditionRevision || 1));
  const note = input.note?.trim();
  const base = {
    kind: input.kind,
    ...(input.forTaskId ? { forTaskId: input.forTaskId } : {}),
    forTaskRevision,
    forConditionRevision,
    ...(note ? { note } : {}),
  };

  if (input.sourceMode === 'git') {
    const sourceCommit = input.sourceCommit?.trim() ?? '';
    const candidateTree = input.candidateTree?.trim() ?? '';
    if (sourceCommit.length < 4) {
      return { ok: false, error: 'Enter a Git commit SHA (at least 4 characters).' };
    }
    return {
      ok: true,
      evidence: {
        ...base,
        sourceCommit,
        ...(candidateTree ? { candidateTree } : {}),
      },
    };
  }

  const libraryObjectId = input.libraryObjectId?.trim() ?? '';
  const versionNum = Number(input.libraryObjectVersion);
  const contentSha256 = input.contentSha256?.trim() ?? '';
  if (!libraryObjectId) {
    return { ok: false, error: 'Enter a Library object ID.' };
  }
  if (!Number.isInteger(versionNum) || versionNum < 1) {
    return { ok: false, error: 'Enter an object version of 1 or higher.' };
  }
  if (!SHA256_HEX.test(contentSha256)) {
    return { ok: false, error: 'Enter a 64-character hex SHA-256 content digest.' };
  }
  return {
    ok: true,
    evidence: {
      ...base,
      libraryObjectId,
      libraryObjectVersion: versionNum,
      contentSha256,
    },
  };
}

/** Validates and builds a real-Git merge proof payload without fabricating package or release receipts. */
export function buildMergeProofVerifyInput(input: {
  conditionId: string;
  repo: string;
  targetRef: string;
  mergeMethod: RealMergeMethod;
  sourceCommit: string;
  targetParent: string;
  mergeCommit: string;
  resultTree: string;
  reconstructedTree?: string;
  checkBaselineCommit?: string;
  forTaskId?: string;
  forTaskRevision: number;
  forConditionRevision: number;
  note?: string;
  expectedRevision?: number;
}):
  | { ok: true; payload: Parameters<typeof verifyProjectMergeProof>[1] }
  | { ok: false; error: string } {
  const repo = input.repo.trim();
  const targetRef = input.targetRef.trim();
  const sourceCommit = input.sourceCommit.trim();
  const targetParent = input.targetParent.trim();
  const mergeCommit = input.mergeCommit.trim();
  const resultTree = input.resultTree.trim();
  const checkBaselineCommit = input.checkBaselineCommit?.trim();
  const note = input.note?.trim();

  if (!input.conditionId) return { ok: false, error: 'Select a condition to verify.' };
  if (!repo || !targetRef) return { ok: false, error: 'Enter both repository and target ref.' };
  if (!sourceCommit || !targetParent || !mergeCommit || !resultTree) {
    return {
      ok: false,
      error: 'Enter source commit, target parent commit, merge commit, and result tree.',
    };
  }

  const trimmedReconstructed = input.reconstructedTree?.trim();
  const reconstructedTree =
    trimmedReconstructed && trimmedReconstructed.length > 0 ? trimmedReconstructed : resultTree;
  const mergeProof: ProjectMergeProofInput = {
    expectedRepo: repo,
    actualRepo: repo,
    expectedTargetRef: targetRef,
    actualTargetRef: targetRef,
    expectedSourceCommit: sourceCommit,
    expectedTargetParent: targetParent,
    mergeMethod: input.mergeMethod,
    actualFirstParent: targetParent,
    actualSecondParent: input.mergeMethod === 'merge-commit' ? sourceCommit : null,
    mergeCommit,
    resultTree,
    ...(input.mergeMethod !== 'merge-commit'
      ? {
          provenanceMapping: {
            sourceCommit,
            targetCommit: mergeCommit,
          },
          reconstructionDiffProof: {
            rebasedOntoActualParent: targetParent,
            reconstructedTree,
            exactTreeMatch: reconstructedTree === resultTree,
          },
        }
      : {}),
    reachableOnCurrentTarget: true,
    revertedOnCurrentTarget: false,
    ...(checkBaselineCommit
      ? {
          checkBaselineCommit,
          checkCoversMergeCommit:
            checkBaselineCommit === mergeCommit ||
            mergeCommit.startsWith(checkBaselineCommit) ||
            checkBaselineCommit.startsWith(mergeCommit),
        }
      : {}),
  };

  return {
    ok: true,
    payload: {
      conditionId: input.conditionId,
      mergeProof,
      ...(input.forTaskId ? { forTaskId: input.forTaskId } : {}),
      forTaskRevision: Math.max(1, Math.trunc(input.forTaskRevision || 1)),
      forConditionRevision: Math.max(1, Math.trunc(input.forConditionRevision || 1)),
      ...(note ? { note } : {}),
      ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
    },
  };
}

/** Formats worktree cleanup retain reasons while preserving exact diagnostic tokens. */
export function formatCleanupRetainReason(reason: string): string {
  return RETAIN_REASON_LABELS[reason] ?? reason;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortCommit(commit: string): string {
  return commit.length > 10 ? commit.slice(0, 10) : commit;
}

/* Progressive-disclosure secondary view inside ProjectPanel: acceptance
   conditions, four-stage delivery separation, restrictions & verbatim record,
   and read-only worktree cleanup preview. */
export function ProjectDetailView({
  project,
  initialSection = 'conditions',
  focusConditionId,
  detailOverride,
  onOpenArtifactVersion,
}: {
  project: ProjectView;
  initialSection?: ProjectDetailSection;
  focusConditionId?: string;
  /** Optional injected read state for deterministic rendering tests. */
  detailOverride?: ProjectRead<ProjectDetailView>;
  onOpenArtifactVersion: (artifactId: string, version?: number) => void;
}) {
  const [section, setSection] = useState<ProjectDetailSection>(initialSection);
  const liveRead = useProjectRead(project.id, project.updatedAt, readProjectDetail);
  const detailRead = detailOverride ?? liveRead;
  const panelId = useId();
  const tabId = (value: ProjectDetailSection) => `${panelId}-tab-${value}`;

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection, focusConditionId]);

  if (detailRead.error && !detailRead.value) {
    return (
      <div
        role="alert"
        data-testid="project-detail-error"
        className="flex min-w-0 flex-col items-start gap-2 px-5 pt-2 text-body text-danger"
      >
        <span className="break-words">Couldn&apos;t load project details: {detailRead.error}</span>
        <Button size="sm" onClick={detailRead.retry}>
          Retry
        </Button>
      </div>
    );
  }

  if (!detailRead.value) {
    return (
      <p data-testid="project-detail-loading" className="px-5 pt-2 text-body text-muted">
        Loading project details…
      </p>
    );
  }

  const detail = detailRead.value;

  return (
    <div data-testid="project-detail-view" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-4 pb-2 pt-1 [container-type:inline-size]">
        <Tabs
          className={SECTION_TABS_NARROW}
          label="Project details sections"
          options={SECTION_TABS}
          value={section}
          onChange={setSection}
          size="sm"
          fill
          tabId={tabId}
          panelId={panelId}
        />
      </div>
      {detailRead.error && (
        <div
          role="alert"
          className="flex min-w-0 items-center gap-2 px-5 pb-2 text-caption text-danger"
        >
          <span className="min-w-0 flex-1 break-words">Refresh failed: {detailRead.error}</span>
          <Button size="sm" onClick={detailRead.retry}>
            Retry
          </Button>
        </div>
      )}
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(section)}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-2 pb-4"
      >
        {section === 'conditions' && (
          <ConditionsSection
            project={project}
            detail={detail}
            focusConditionId={focusConditionId}
            onRefresh={detailRead.retry}
            onOpenArtifactVersion={onOpenArtifactVersion}
          />
        )}
        {section === 'delivery' && (
          <DeliverySection project={project} detail={detail} onRefresh={detailRead.retry} />
        )}
        {section === 'restrictions' && (
          <RestrictionsSection project={project} detail={detail} onRefresh={detailRead.retry} />
        )}
        {section === 'cleanup' && <CleanupSection project={project} detail={detail} />}
      </div>
    </div>
  );
}

function taskBindingOptionsFor(
  project: ProjectView,
  extraTaskId?: string | null,
): SelectOption<string>[] {
  const options: SelectOption<string>[] = [
    { value: UNBOUND_TASK_VALUE, label: 'Project-level (unbound)' },
    ...project.tasks.map((task) => ({
      value: task.id,
      label: `${task.id} · ${task.title}`,
    })),
  ];
  if (extraTaskId && !options.some((opt) => opt.value === extraTaskId)) {
    options.push({ value: extraTaskId, label: taskName(project, extraTaskId) });
  }
  return options;
}

function ConditionsSection({
  project,
  detail,
  focusConditionId,
  onRefresh,
  onOpenArtifactVersion,
}: {
  project: ProjectView;
  detail: ProjectDetailView;
  focusConditionId?: string;
  onRefresh: () => void;
  onOpenArtifactVersion: (artifactId: string, version?: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<ProjectConditionInput[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  const satisfiedCount = detail.conditions.filter((c) => c.status === 'satisfied').length;
  const projectLevelCount = detail.conditions.filter(
    (c) => !c.boundTaskId || c.scope === 'project',
  ).length;

  // The Edit button leaves while the editor is open, so focus goes back to it by hand.
  const editRef = useRef<HTMLButtonElement>(null);
  const refocusEdit = useRef(false);
  useEffect(() => {
    if (editing || !refocusEdit.current) return;
    refocusEdit.current = false;
    editRef.current?.focus();
  }, [editing]);
  const closeEditor = () => {
    refocusEdit.current = true;
    setEditing(false);
  };

  const startEditing = () => {
    setSaveError(null);
    setDrafts(
      detail.conditions.length > 0
        ? detail.conditions.map((c) => ({
            id: c.id,
            title: c.title,
            kind: c.kind,
            boundTaskId: c.boundTaskId ?? null,
          }))
        : [{ id: `C${String(Date.now())}`, title: '', kind: 'custom', boundTaskId: null }],
    );
    setEditing(true);
  };

  const cancelEditing = () => {
    if (saving) return;
    closeEditor();
    setSaveError(null);
  };

  useEscapeLayer(editing, cancelEditing);
  useEscapeLayer(!editing && evidenceOpen, () => {
    setEvidenceOpen(false);
  });

  const submitConditions = async () => {
    const cleaned = buildConditionUpdatePayload(drafts);
    if (cleaned.length === 0) {
      setSaveError('Keep at least one acceptance condition.');
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await updateProjectConditions(project.id, detail.conditionRevision, cleaned);
      closeEditor();
      onRefresh();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <PanelSection
        title={`Conditions ${String(satisfiedCount)} / ${String(detail.conditions.length)}`}
        action={
          !editing && (
            <Button
              ref={editRef}
              variant="ghost"
              size="sm"
              className="-my-1.5 -mr-2.5"
              onClick={startEditing}
            >
              Edit
            </Button>
          )
        }
      >
        <p className="px-3 pb-2 text-caption tabular-nums text-muted">
          Revision r{detail.conditionRevision}
          {projectLevelCount > 0 ? ` · ${String(projectLevelCount)} project-level` : ''}
          {!detail.hasGit ? ' · No Git repository (Library object evidence)' : ''}
        </p>

        {editing ? (
          <ConditionEditorCard
            project={project}
            drafts={drafts}
            saving={saving}
            saveError={saveError}
            onChangeDrafts={setDrafts}
            onCancel={cancelEditing}
            onSubmit={() => {
              void submitConditions();
            }}
            onRefreshConflict={() => {
              setEditing(false);
              setSaveError(null);
              onRefresh();
            }}
          />
        ) : (
          <ConditionList
            project={project}
            conditions={detail.conditions}
            focusConditionId={focusConditionId}
            onOpenArtifactVersion={onOpenArtifactVersion}
          />
        )}
      </PanelSection>

      {!editing && (
        <section
          aria-label="Record evidence"
          data-testid="record-evidence-panel"
          className="flex min-w-0 flex-col"
        >
          <Row
            label="Record evidence"
            meta={detail.hasGit ? 'Git or Library' : 'Library'}
            trailing={<RowCaret open={evidenceOpen} />}
            aria-expanded={evidenceOpen}
            onClick={() => {
              setEvidenceOpen((open) => !open);
            }}
          />
          <Collapse open={evidenceOpen}>
            <div className="px-1 pt-1">
              <RecordEvidenceCard
                project={project}
                detail={detail}
                focusConditionId={focusConditionId}
                onRecorded={() => {
                  setEvidenceOpen(false);
                  onRefresh();
                }}
                onRefresh={onRefresh}
              />
            </div>
          </Collapse>
        </section>
      )}
    </div>
  );
}

/** Inline condition editor supporting task binding and explicit `Project-level (unbound)`. */
export function ConditionEditorCard({
  project,
  drafts,
  saving,
  saveError,
  onChangeDrafts,
  onCancel,
  onSubmit,
  onRefreshConflict,
}: {
  project: ProjectView;
  drafts: readonly ProjectConditionInput[];
  saving: boolean;
  saveError: string | null;
  onChangeDrafts: (next: ProjectConditionInput[]) => void;
  onCancel: () => void;
  onSubmit: () => void;
  onRefreshConflict: () => void;
}) {
  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    firstInputRef.current?.focus();
  }, []);

  return (
    <div
      data-testid="conditions-editor"
      className="mx-1 flex min-w-0 flex-col gap-3 rounded-lg bg-surface p-3"
    >
      {drafts.map((draft, index) => {
        const bindingOptions = taskBindingOptionsFor(project, draft.boundTaskId);
        const bindingValue = draft.boundTaskId ?? UNBOUND_TASK_VALUE;
        return (
          <div key={draft.id} className="flex min-w-0 flex-col gap-2">
            <Field label={`Condition ${String(index + 1)}`}>
              <Input
                ref={index === 0 ? firstInputRef : undefined}
                value={draft.title}
                placeholder="Enter a verifiable completion condition"
                maxLength={300}
                disabled={saving}
                onChange={(event) => {
                  const title = event.target.value;
                  onChangeDrafts(
                    drafts.map((entry, idx) => (idx === index ? { ...entry, title } : entry)),
                  );
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing && !saving) {
                    event.preventDefault();
                    onSubmit();
                  }
                }}
              />
            </Field>
            <Field label={`Condition ${String(index + 1)} type`}>
              <Select
                label={`Condition ${String(index + 1)} type`}
                value={draft.kind}
                options={CONDITION_KIND_OPTIONS}
                disabled={saving}
                className="w-full min-w-0"
                onChange={(kind) => {
                  onChangeDrafts(
                    drafts.map((entry, idx) => (idx === index ? { ...entry, kind } : entry)),
                  );
                }}
              />
            </Field>
            <Field
              label={`Condition ${String(index + 1)} scope`}
              hint={
                bindingValue === UNBOUND_TASK_VALUE
                  ? 'Project-level conditions apply to overall delivery and do not block subtasks.'
                  : undefined
              }
            >
              <Select
                label={`Condition ${String(index + 1)} scope`}
                value={bindingValue}
                options={bindingOptions}
                disabled={saving}
                className="w-full min-w-0"
                onChange={(selected) => {
                  const boundTaskId = selected === UNBOUND_TASK_VALUE ? null : selected;
                  onChangeDrafts(
                    drafts.map((entry, idx) => (idx === index ? { ...entry, boundTaskId } : entry)),
                  );
                }}
              />
            </Field>
            {drafts.length > 1 && (
              <div className="flex justify-end">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={() => {
                    onChangeDrafts(drafts.filter((_, idx) => idx !== index));
                  }}
                >
                  Remove
                </Button>
              </div>
            )}
          </div>
        );
      })}

      {saveError && (
        <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            {isRevisionConflictError(saveError)
              ? 'Condition revision changed. Refresh and try again.'
              : saveError}
          </span>
          {isRevisionConflictError(saveError) && (
            <Button size="sm" onClick={onRefreshConflict}>
              Refresh
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={() => {
            onChangeDrafts([
              ...drafts,
              {
                id: `C${String(drafts.length + 1)}-${String(Date.now())}`,
                title: '',
                kind: 'custom',
                boundTaskId: null,
              },
            ]);
          }}
        >
          Add condition
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" loading={saving} disabled={saving} onClick={onSubmit}>
          Save
        </Button>
      </div>
    </div>
  );
}

/** Collapsible form calling `recordProjectEvidence` with Git commit+tree or Library object+version+SHA-256. */
export function RecordEvidenceCard({
  project,
  detail,
  focusConditionId,
  onRecorded,
  onRefresh,
}: {
  project: ProjectView;
  detail: ProjectDetailView;
  focusConditionId?: string;
  onRecorded: () => void;
  onRefresh: () => void;
}) {
  const defaultCondition =
    detail.conditions.find((c) => c.id === focusConditionId) ?? detail.conditions.at(0);
  const [conditionId, setConditionId] = useState(defaultCondition?.id ?? '');
  const [kind, setKind] = useState<RecordableEvidenceKind>(
    detail.hasGit ? 'verified-before-after-test' : 'library-report',
  );
  const [sourceMode, setSourceMode] = useState<EvidenceSourceMode>(
    detail.hasGit ? 'git' : 'library',
  );
  const [sourceCommit, setSourceCommit] = useState('');
  const [candidateTree, setCandidateTree] = useState('');
  const [libraryObjectId, setLibraryObjectId] = useState('');
  const [libraryObjectVersion, setLibraryObjectVersion] = useState('1');
  const [contentSha256, setContentSha256] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!detail.conditions.some((c) => c.id === conditionId)) {
      setConditionId(defaultCondition?.id ?? '');
    }
  }, [conditionId, defaultCondition?.id, detail.conditions]);

  if (detail.conditions.length === 0) {
    return (
      <p className="rounded-lg bg-surface p-3 text-caption text-muted">
        Add a condition first before recording evidence.
      </p>
    );
  }

  const selectedCondition =
    detail.conditions.find((c) => c.id === conditionId) ?? detail.conditions[0];
  const conditionOptions: SelectOption<string>[] = detail.conditions.map((c) => ({
    value: c.id,
    label: `${c.id} · ${c.title}`,
  }));
  const activeMode: EvidenceSourceMode = detail.hasGit ? sourceMode : 'library';

  const submit = async () => {
    const built = buildEvidenceRecordInput({
      kind,
      sourceMode: activeMode,
      forTaskId: selectedCondition.boundTaskId,
      forTaskRevision: selectedCondition.boundTaskRevision ?? 1,
      forConditionRevision: selectedCondition.conditionRevision || 1,
      sourceCommit,
      candidateTree,
      libraryObjectId,
      libraryObjectVersion,
      contentSha256,
      note,
    });
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await recordProjectEvidence(project.id, {
        conditionId: selectedCondition.id,
        evidence: built.evidence,
        expectedRevision: detail.ruleRevision,
      });
      setSourceCommit('');
      setCandidateTree('');
      setLibraryObjectId('');
      setContentSha256('');
      setNote('');
      onRecorded();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="record-evidence-form"
      className="flex min-w-0 flex-col gap-3 rounded-lg bg-surface p-3"
    >
      <Field label="Target condition">
        <Select
          label="Target condition"
          value={selectedCondition.id}
          options={conditionOptions}
          disabled={busy}
          className="w-full min-w-0"
          onChange={setConditionId}
        />
      </Field>
      <Field label="Evidence kind">
        <Select
          label="Evidence kind"
          value={kind}
          options={EVIDENCE_KIND_OPTIONS}
          disabled={busy}
          className="w-full min-w-0"
          onChange={(next) => {
            setKind(next);
            if (next === 'library-report') setSourceMode('library');
          }}
        />
      </Field>
      {detail.hasGit && (
        <Field label="Evidence anchor">
          <Select
            label="Evidence anchor"
            value={activeMode}
            options={EVIDENCE_SOURCE_OPTIONS}
            disabled={busy}
            className="w-full min-w-0"
            onChange={setSourceMode}
          />
        </Field>
      )}
      {activeMode === 'git' ? (
        <>
          <Field label="Source commit">
            <Input
              value={sourceCommit}
              placeholder="Git commit SHA"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              disabled={busy}
              onChange={(event) => {
                setSourceCommit(event.target.value);
              }}
            />
          </Field>
          <Field label="Candidate tree (optional)">
            <Input
              value={candidateTree}
              placeholder="Git tree SHA"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              disabled={busy}
              onChange={(event) => {
                setCandidateTree(event.target.value);
              }}
            />
          </Field>
        </>
      ) : (
        <>
          <Field label="Library object ID">
            <Input
              value={libraryObjectId}
              placeholder="Library artifact ID"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              disabled={busy}
              onChange={(event) => {
                setLibraryObjectId(event.target.value);
              }}
            />
          </Field>
          <Field label="Object version">
            <Input
              type="number"
              min={1}
              value={libraryObjectVersion}
              disabled={busy}
              onChange={(event) => {
                setLibraryObjectVersion(event.target.value);
              }}
            />
          </Field>
          <Field label="Content SHA-256">
            <Input
              value={contentSha256}
              placeholder="64-character hex digest"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              disabled={busy}
              onChange={(event) => {
                setContentSha256(event.target.value);
              }}
            />
          </Field>
        </>
      )}
      <Field label="Note (optional)">
        <Input
          value={note}
          placeholder="Verification summary"
          maxLength={1000}
          disabled={busy}
          onChange={(event) => {
            setNote(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !busy) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </Field>

      {error && (
        <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            {isRevisionConflictError(error)
              ? 'Rule revision changed. Refresh and try again.'
              : error}
          </span>
          {isRevisionConflictError(error) && (
            <Button size="sm" onClick={onRefresh}>
              Refresh
            </Button>
          )}
        </div>
      )}

      <div className="flex justify-end">
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={busy}
          onClick={() => {
            void submit();
          }}
        >
          Record evidence
        </Button>
      </div>
    </div>
  );
}

function evidenceCaption(
  evidence: NonNullable<ProjectDetailView['conditions'][number]['latestEvidence']>,
): string {
  const ref =
    evidence.note ??
    (evidence.sourceCommit ? `Commit ${shortCommit(evidence.sourceCommit)}` : undefined) ??
    (evidence.libraryObjectId
      ? `Library ${evidence.libraryObjectId}${evidence.libraryObjectVersion !== undefined ? ` v${String(evidence.libraryObjectVersion)}` : ''}`
      : evidence.kind);
  const when = formatRelativeTime(evidence.recordedAt);
  const rev = `Task r${String(evidence.forTaskRevision)} / Condition r${String(evidence.forConditionRevision)}`;
  return when ? `${ref} · ${rev} · ${when}` : `${ref} · ${rev}`;
}

function ConditionList({
  project,
  conditions,
  focusConditionId,
  onOpenArtifactVersion,
}: {
  project: ProjectView;
  conditions: ProjectDetailView['conditions'];
  focusConditionId?: string;
  onOpenArtifactVersion: (artifactId: string, version?: number) => void;
}) {
  if (conditions.length === 0) {
    return <p className="px-3 py-2 text-body text-muted">No acceptance conditions yet.</p>;
  }
  return (
    <ul className="flex min-w-0 flex-col gap-1">
      {conditions.map((condition) => {
        const meta = CONDITION_STATUS_META[condition.status];
        const focused = focusConditionId === condition.id;
        const evidence = condition.latestEvidence;
        const isProjectScoped = condition.scope === 'project' || !condition.boundTaskId;
        const scopeNote = isProjectScoped
          ? (condition.scopeNote ?? PROJECT_SCOPE_FALLBACK_NOTE)
          : undefined;
        return (
          <li
            key={condition.id}
            data-testid={`condition-item-${condition.id}`}
            data-scope={isProjectScoped ? 'project' : 'task'}
            data-focused={focused || undefined}
            className={`flex min-w-0 flex-col gap-1 rounded-md px-3 py-2 ${focused ? 'bg-active' : ''}`}
          >
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 break-words text-body-strong text-primary">
                {condition.title}
              </span>
              <StatusText tone={meta.tone}>{meta.label}</StatusText>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption tabular-nums text-muted">
              <span>Rev r{condition.conditionRevision}</span>
              {condition.boundTaskId ? (
                <span className="min-w-0 truncate">
                  Task: {taskName(project, condition.boundTaskId)}
                  {condition.boundTaskRevision !== undefined
                    ? ` r${String(condition.boundTaskRevision)}`
                    : ''}
                </span>
              ) : (
                <span>Project-level</span>
              )}
              {condition.staleHistoryCount > 0 && <span>{condition.staleHistoryCount} stale</span>}
            </div>
            {scopeNote && (
              <p
                data-testid={`condition-scope-note-${condition.id}`}
                className="break-words text-caption text-muted"
              >
                {scopeNote}
              </p>
            )}
            {condition.invalidatedReason && (
              <p className="break-words text-caption text-warning">
                Invalidated: {condition.invalidatedReason}
              </p>
            )}
            {condition.revokedEvidencePending && (
              <p className="text-caption text-warning">
                Evidence read access was revoked. Re-verify this condition.
              </p>
            )}
            {evidence && (
              <div className="flex min-w-0 flex-wrap items-center gap-2 pt-1 text-caption text-secondary">
                <span className="min-w-0 flex-1 break-words tabular-nums">
                  {evidenceCaption(evidence)}
                </span>
                {evidence.libraryObjectId && (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-panel-trigger={`condition-evidence:${condition.id}`}
                    className="-my-1"
                    onClick={() => {
                      if (evidence.libraryObjectId) {
                        onOpenArtifactVersion(
                          evidence.libraryObjectId,
                          evidence.libraryObjectVersion,
                        );
                      }
                    }}
                  >
                    {evidence.libraryObjectVersion !== undefined
                      ? `View v${String(evidence.libraryObjectVersion)}`
                      : 'View evidence'}
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface StageDisplay {
  key: string;
  label: string;
  status: string;
  note: string;
  updatedAt?: number;
}

function buildDeliveryStageRows(stages: ProjectDetailView['deliveryStages']): StageDisplay[] {
  const toRow = (
    key: string,
    label: string,
    stage: {
      status: string;
      summary?: string;
      commit?: string;
      targetRef?: string;
      updatedAt: number;
    } | null,
  ): StageDisplay => {
    if (!stage) return { key, label, status: 'Needs check', note: '' };
    const note = [
      stage.targetRef ?? '',
      stage.commit ? shortCommit(stage.commit) : '',
      stage.summary ?? '',
    ]
      .filter(Boolean)
      .join(' · ');
    return {
      key,
      label,
      status: STAGE_STATUS_LABELS[stage.status] ?? stage.status,
      note,
      updatedAt: stage.updatedAt,
    };
  };
  return [
    toRow('check', 'Check', stages.check),
    toRow('merge', 'Merge', stages.merge),
    toRow('package', 'Package', stages.package),
    toRow('release', 'Release', stages.release),
  ];
}

function DeliverySection({
  project,
  detail,
  onRefresh,
}: {
  project: ProjectView;
  detail: ProjectDetailView;
  onRefresh: () => void;
}) {
  const stages = buildDeliveryStageRows(detail.deliveryStages);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [commitOpen, setCommitOpen] = useState(false);

  useEscapeLayer(mergeOpen || commitOpen, () => {
    setMergeOpen(false);
    setCommitOpen(false);
  });

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <PanelSection title="Delivery stages">
        <p className="px-3 pb-1 text-caption text-muted">
          Check, merge, package, and release are verified separately.
        </p>
        <ul data-testid="delivery-stages-list" className="flex min-w-0 flex-col">
          {stages.map((stage) => (
            <li key={stage.key} data-stage={stage.key} className="flex min-w-0 flex-col">
              <Row
                label={stage.label}
                value={stage.status}
                meta={stage.updatedAt ? formatRelativeTime(stage.updatedAt) : undefined}
              />
              {stage.note && (
                <p className="break-words px-3 pb-2 text-caption text-muted">{stage.note}</p>
              )}
            </li>
          ))}
        </ul>
      </PanelSection>

      <section
        aria-label="Verify merge proof"
        data-testid="verify-merge-proof-panel"
        className="flex min-w-0 flex-col"
      >
        <Row
          label="Verify merge proof"
          meta={detail.hasGit ? 'Real Git' : 'No Git'}
          trailing={<RowCaret open={mergeOpen} />}
          aria-expanded={mergeOpen}
          onClick={() => {
            setMergeOpen((open) => !open);
          }}
        />
        <Collapse open={mergeOpen}>
          <div className="px-1 pt-1">
            <VerifyMergeProofCard
              project={project}
              detail={detail}
              onVerified={() => {
                setMergeOpen(false);
                onRefresh();
              }}
              onRefresh={onRefresh}
            />
          </div>
        </Collapse>
      </section>

      <section
        aria-label="Record task commit"
        data-testid="record-task-commit-panel"
        className="flex min-w-0 flex-col"
      >
        <Row
          label="Record task commit"
          meta={detail.hasGit ? 'Git' : 'No Git'}
          trailing={<RowCaret open={commitOpen} />}
          aria-expanded={commitOpen}
          onClick={() => {
            setCommitOpen((open) => !open);
          }}
        />
        <Collapse open={commitOpen}>
          <div className="px-1 pt-1">
            <RecordTaskCommitCard
              project={project}
              detail={detail}
              onRecorded={() => {
                setCommitOpen(false);
                onRefresh();
              }}
              onRefresh={onRefresh}
            />
          </div>
        </Collapse>
      </section>

      {detail.leadDelivery && (
        <PanelSection title="Lead delivery cursor">
          <Row
            label="Delivery status"
            value={detail.leadDelivery.confirmed ? 'Confirmed' : 'Pending'}
            meta={`Compaction #${String(detail.leadDelivery.compactionSeq)}`}
          />
          {detail.leadDelivery.invalidatedReason && (
            <p className="break-words px-3 pb-1 text-caption text-warning">
              {detail.leadDelivery.invalidatedReason}
            </p>
          )}
        </PanelSection>
      )}
    </div>
  );
}

/** Collapsible form calling `verifyProjectMergeProof` against the real local Git repository. */
export function VerifyMergeProofCard({
  project,
  detail,
  onVerified,
  onRefresh,
}: {
  project: ProjectView;
  detail: ProjectDetailView;
  onVerified: () => void;
  onRefresh: () => void;
}) {
  const defaultCondition =
    detail.conditions.find((c) => c.kind === 'merge-proof') ?? detail.conditions.at(0);
  const [conditionId, setConditionId] = useState(defaultCondition?.id ?? '');
  const [mergeMethod, setMergeMethod] = useState<RealMergeMethod>('merge-commit');
  const [repo, setRepo] = useState(project.cwd);
  const [targetRef, setTargetRef] = useState(
    project.integrationBranch ? `refs/heads/${project.integrationBranch}` : 'refs/heads/main',
  );
  const [sourceCommit, setSourceCommit] = useState('');
  const [targetParent, setTargetParent] = useState('');
  const [mergeCommit, setMergeCommit] = useState('');
  const [resultTree, setResultTree] = useState('');
  const [reconstructedTree, setReconstructedTree] = useState('');
  const [checkBaselineCommit, setCheckBaselineCommit] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!detail.hasGit) {
    return (
      <p className="rounded-lg bg-surface p-3 text-caption text-muted">
        Git repository not detected. Record Library object evidence in Conditions instead.
      </p>
    );
  }
  if (detail.conditions.length === 0) {
    return (
      <p className="rounded-lg bg-surface p-3 text-caption text-muted">
        Add a condition first before verifying a merge proof.
      </p>
    );
  }

  const selectedCondition =
    detail.conditions.find((c) => c.id === conditionId) ?? detail.conditions[0];
  const conditionOptions: SelectOption<string>[] = detail.conditions.map((c) => ({
    value: c.id,
    label: `${c.id} · ${c.title}`,
  }));

  const submit = async () => {
    const built = buildMergeProofVerifyInput({
      conditionId: selectedCondition.id,
      repo,
      targetRef,
      mergeMethod,
      sourceCommit,
      targetParent,
      mergeCommit,
      resultTree,
      reconstructedTree,
      checkBaselineCommit,
      forTaskId: selectedCondition.boundTaskId,
      forTaskRevision: selectedCondition.boundTaskRevision ?? 1,
      forConditionRevision: selectedCondition.conditionRevision || 1,
      note,
      expectedRevision: detail.ruleRevision,
    });
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await verifyProjectMergeProof(project.id, built.payload);
      setSourceCommit('');
      setTargetParent('');
      setMergeCommit('');
      setResultTree('');
      setReconstructedTree('');
      setCheckBaselineCommit('');
      setNote('');
      onVerified();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="verify-merge-proof-form"
      className="flex min-w-0 flex-col gap-3 rounded-lg bg-surface p-3"
    >
      <p className="text-caption text-muted">
        Verified against the local Git repository. Package and release stay needs check until
        separately verified.
      </p>
      <Field label="Target condition">
        <Select
          label="Target condition"
          value={selectedCondition.id}
          options={conditionOptions}
          disabled={busy}
          className="w-full min-w-0"
          onChange={setConditionId}
        />
      </Field>
      <Field label="Merge method">
        <Select
          label="Merge method"
          value={mergeMethod}
          options={MERGE_METHOD_OPTIONS}
          disabled={busy}
          className="w-full min-w-0"
          onChange={setMergeMethod}
        />
      </Field>
      <Field label="Repository">
        <Input
          value={repo}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setRepo(event.target.value);
          }}
        />
      </Field>
      <Field label="Target ref">
        <Input
          value={targetRef}
          placeholder="refs/heads/main"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setTargetRef(event.target.value);
          }}
        />
      </Field>
      <Field label="Source commit">
        <Input
          value={sourceCommit}
          placeholder="Source branch commit SHA"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setSourceCommit(event.target.value);
          }}
        />
      </Field>
      <Field label="Target parent commit">
        <Input
          value={targetParent}
          placeholder="Target first-parent commit SHA"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setTargetParent(event.target.value);
          }}
        />
      </Field>
      <Field label="Merge commit">
        <Input
          value={mergeCommit}
          placeholder="Result commit SHA on target ref"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setMergeCommit(event.target.value);
          }}
        />
      </Field>
      <Field label="Result tree">
        <Input
          value={resultTree}
          placeholder="Result Git tree SHA"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setResultTree(event.target.value);
          }}
        />
      </Field>
      {mergeMethod !== 'merge-commit' && (
        <Field label="Reconstructed tree (optional)">
          <Input
            value={reconstructedTree}
            placeholder="Defaults to result tree SHA"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            disabled={busy}
            onChange={(event) => {
              setReconstructedTree(event.target.value);
            }}
          />
        </Field>
      )}
      <Field label="Check baseline commit (optional)">
        <Input
          value={checkBaselineCommit}
          placeholder="Commit covered by CI check"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setCheckBaselineCommit(event.target.value);
          }}
        />
      </Field>
      <Field label="Note (optional)">
        <Input
          value={note}
          placeholder="Merge proof summary"
          maxLength={1000}
          disabled={busy}
          onChange={(event) => {
            setNote(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !busy) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </Field>

      {error && (
        <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            {isRevisionConflictError(error)
              ? 'Rule revision changed. Refresh and try again.'
              : error}
          </span>
          {isRevisionConflictError(error) && (
            <Button size="sm" onClick={onRefresh}>
              Refresh
            </Button>
          )}
        </div>
      )}

      <div className="flex justify-end">
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={busy}
          onClick={() => {
            void submit();
          }}
        >
          Verify merge proof
        </Button>
      </div>
    </div>
  );
}

/** Collapsible form calling `recordProjectTaskCommit` for a planned task. */
export function RecordTaskCommitCard({
  project,
  detail,
  onRecorded,
  onRefresh,
}: {
  project: ProjectView;
  detail: ProjectDetailView;
  onRecorded: () => void;
  onRefresh: () => void;
}) {
  const [taskId, setTaskId] = useState(project.tasks[0]?.id ?? '');
  const [commit, setCommit] = useState('');
  const [actorId, setActorId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!detail.hasGit) {
    return (
      <p className="rounded-lg bg-surface p-3 text-caption text-muted">
        Git repository not detected.
      </p>
    );
  }
  if (project.tasks.length === 0) {
    return (
      <p className="rounded-lg bg-surface p-3 text-caption text-muted">No tasks in the plan yet.</p>
    );
  }

  const selectedTaskId = project.tasks.some((t) => t.id === taskId) ? taskId : project.tasks[0].id;
  const taskOptions: SelectOption<string>[] = project.tasks.map((task) => ({
    value: task.id,
    label: `${task.id} · ${task.title}`,
  }));

  const submit = async () => {
    const trimmedCommit = commit.trim();
    if (trimmedCommit.length < 4) {
      setError('Enter a Git commit SHA (at least 4 characters).');
      return;
    }
    const trimmedActor = actorId.trim();
    setBusy(true);
    setError(null);
    try {
      await recordProjectTaskCommit(project.id, {
        taskId: selectedTaskId,
        commit: trimmedCommit,
        ...(trimmedActor
          ? {
              contributor: {
                actorId: trimmedActor,
                role: 'author',
                tool: project.lead.provider,
                ...(project.lead.modelId ? { model: project.lead.modelId } : {}),
              },
            }
          : {}),
        expectedRevision: detail.ruleRevision,
      });
      setCommit('');
      setActorId('');
      onRecorded();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="record-task-commit-form"
      className="flex min-w-0 flex-col gap-3 rounded-lg bg-surface p-3"
    >
      <Field label="Task">
        <Select
          label="Task"
          value={selectedTaskId}
          options={taskOptions}
          disabled={busy}
          className="w-full min-w-0"
          onChange={setTaskId}
        />
      </Field>
      <Field label="Commit SHA">
        <Input
          value={commit}
          placeholder="Git commit SHA"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setCommit(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !busy) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </Field>
      <Field label="Contributor actor ID (optional)">
        <Input
          value={actorId}
          placeholder="e.g. W1"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={busy}
          onChange={(event) => {
            setActorId(event.target.value);
          }}
        />
      </Field>

      {error && (
        <div role="alert" className="flex min-w-0 items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            {isRevisionConflictError(error)
              ? 'Rule revision changed. Refresh and try again.'
              : error}
          </span>
          {isRevisionConflictError(error) && (
            <Button size="sm" onClick={onRefresh}>
              Refresh
            </Button>
          )}
        </div>
      )}

      <div className="flex justify-end">
        <Button
          variant="primary"
          size="sm"
          loading={busy}
          disabled={busy}
          onClick={() => {
            void submit();
          }}
        >
          Record commit
        </Button>
      </div>
    </div>
  );
}

function RestrictionsSection({
  project,
  detail,
  onRefresh,
}: {
  project: ProjectView;
  detail: ProjectDetailView;
  onRefresh: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [retryingSave, setRetryingSave] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const outcomeCounts = useMemo(() => {
    const counts = { blocked: 0, 'already-sent': 0, unknown: 0, 'unconfirmed-stop': 0 };
    for (const item of detail.actionOutcomes) counts[item.outcome] += 1;
    return counts;
  }, [detail.actionOutcomes]);

  const decide = async (
    restrictionId: string,
    verbatim: string,
    decision: 'confirm-block' | 'revoke',
  ) => {
    setBusyId(restrictionId);
    setActionError(null);
    try {
      await decideProjectRestriction(project.id, {
        expectedRevision: detail.ruleRevision,
        restrictionId,
        decision,
        verbatim,
      });
      onRefresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyId(null);
    }
  };

  const retrySave = async () => {
    setRetryingSave(true);
    setActionError(null);
    try {
      await retryProjectRestrictionSave(project.id, detail.ruleRevision);
      onRefresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setRetryingSave(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {detail.diagnostics.unsavedRestrictionHold && (
        <div
          role="alert"
          data-testid="restriction-save-hold"
          className="mx-1 flex min-w-0 flex-col gap-2 rounded-lg bg-danger-soft p-3 text-body text-danger"
        >
          <span className="break-words">{detail.diagnostics.unsavedRestrictionHold}</span>
          <div>
            <Button
              size="sm"
              loading={retryingSave}
              disabled={retryingSave}
              onClick={() => {
                void retrySave();
              }}
            >
              Retry save
            </Button>
          </div>
        </div>
      )}

      {(detail.diagnostics.quarantinedCount > 0 || detail.diagnostics.downgradeProtected) && (
        <p className="px-3 text-caption text-warning">
          {[
            detail.diagnostics.quarantinedCount > 0
              ? `${String(detail.diagnostics.quarantinedCount)} quarantined`
              : '',
            detail.diagnostics.downgradeProtected ? 'Downgrade write protection enabled' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}

      {actionError && (
        <div role="alert" className="flex min-w-0 items-center gap-2 px-3 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            {isRevisionConflictError(actionError)
              ? 'Rule revision changed. Refresh and try again.'
              : actionError}
          </span>
          {isRevisionConflictError(actionError) && (
            <Button
              size="sm"
              onClick={() => {
                setActionError(null);
                onRefresh();
              }}
            >
              Refresh
            </Button>
          )}
        </div>
      )}

      <PanelSection title={`Restrictions (rev r${String(detail.ruleRevision)})`}>
        {detail.restrictions.length === 0 ? (
          <p className="px-3 py-1 text-body text-muted">No active restrictions.</p>
        ) : (
          <ul className="flex min-w-0 flex-col gap-2">
            {detail.restrictions.map((item) => {
              const meta = RESTRICTION_STATUS_META[item.status];
              const pending = item.status === 'pending-clarification';
              const active = item.status === 'active';
              const busy = busyId === item.id;
              return (
                <li
                  key={item.id}
                  data-testid={`restriction-item-${item.id}`}
                  data-status={item.status}
                  className="flex min-w-0 flex-col gap-1 px-3 py-1"
                >
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="min-w-0 flex-1 break-words text-body text-primary">
                      {item.verbatim}
                    </span>
                    <StatusText tone={meta.tone}>{meta.label}</StatusText>
                  </div>
                  <p className="text-caption tabular-nums text-muted">
                    Scope {item.scope} · Rev r{item.ruleRevision}
                  </p>
                  {item.clarificationPrompt && pending && (
                    <p className="break-words text-caption text-warning">
                      {item.clarificationPrompt}
                    </p>
                  )}
                  {pending && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busy}
                        disabled={busyId !== null}
                        onClick={() => {
                          void decide(item.id, item.verbatim, 'confirm-block');
                        }}
                      >
                        Confirm block
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`revoke-restriction-${item.id}`}
                        disabled={busyId !== null}
                        onClick={() => {
                          void decide(item.id, item.verbatim, 'revoke');
                        }}
                      >
                        Revoke
                      </Button>
                    </div>
                  )}
                  {active && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid={`revoke-restriction-${item.id}`}
                        loading={busy}
                        disabled={busyId !== null}
                        onClick={() => {
                          void decide(item.id, item.verbatim, 'revoke');
                        }}
                      >
                        Revoke
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PanelSection>

      <PanelSection title="Controlled actions">
        <Row label="Blocked" meta={outcomeCounts.blocked} />
        <Row label="Already sent" meta={outcomeCounts['already-sent']} />
        <Row label="Unknown" meta={outcomeCounts.unknown} />
        {outcomeCounts['unconfirmed-stop'] > 0 && (
          <Row label="Unconfirmed stop" meta={outcomeCounts['unconfirmed-stop']} />
        )}
        {detail.actionOutcomes.length > 0 && (
          <ul className="flex min-w-0 flex-col gap-1 pt-1">
            {detail.actionOutcomes.slice(-5).map((entry) => (
              <li key={entry.id} className="flex min-w-0 flex-col px-3 py-1">
                <div className="flex min-w-0 items-baseline gap-2 text-caption">
                  <span className="min-w-0 flex-1 truncate text-secondary">{entry.action}</span>
                  <span className="shrink-0 text-muted">{OUTCOME_LABELS[entry.outcome]}</span>
                </div>
                <p className="break-words text-caption text-muted">{entry.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </PanelSection>
    </div>
  );
}

function CleanupSection({ project, detail }: { project: ProjectView; detail: ProjectDetailView }) {
  const [previews, setPreviews] = useState<readonly ProjectCleanupPreviewEntry[]>(
    detail.cleanupPreview,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ranOnce, setRanOnce] = useState(detail.cleanupPreview.length > 0);

  useEffect(() => {
    setPreviews(detail.cleanupPreview);
  }, [detail.cleanupPreview]);

  const runPreview = async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await previewProjectCleanup(project.id);
      setPreviews(next);
      setRanOnce(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(false);
    }
  };

  const eligibleCount = previews.filter((e) => e.verdict === 'eligible-candidate').length;
  const retainCount = previews.filter((e) => e.verdict === 'retain').length;
  const unverifiableCount = previews.filter((e) => e.verdict === 'unverifiable-retain').length;

  return (
    <PanelSection
      title="Worktree cleanup preview"
      action={
        <Button
          variant="ghost"
          size="sm"
          className="-my-1.5 -mr-2.5"
          loading={loading}
          disabled={loading}
          onClick={() => {
            void runPreview();
          }}
        >
          Run preview
        </Button>
      }
    >
      <p data-testid="cleanup-readonly-notice" className="px-3 pb-2 text-caption text-muted">
        Read-only preview (no files deleted). Never moves, deletes, prunes, or stops processes.
      </p>

      {error && (
        <div
          role="alert"
          className="flex min-w-0 items-center gap-2 px-3 pb-2 text-caption text-danger"
        >
          <span className="min-w-0 flex-1 break-words">Preview failed: {error}</span>
          <Button
            size="sm"
            onClick={() => {
              void runPreview();
            }}
          >
            Retry
          </Button>
        </div>
      )}

      {previews.length === 0 ? (
        <p className="px-3 py-1 text-body text-muted">
          {ranOnce
            ? 'No registered worktrees.'
            : 'Run preview to inspect registered worktrees and retention reasons.'}
        </p>
      ) : (
        <>
          <p className="px-3 pb-1 text-caption tabular-nums text-secondary">
            Eligible {eligibleCount} · Retain {retainCount} · Unverifiable {unverifiableCount}
          </p>
          <ul data-testid="cleanup-preview-list" className="flex min-w-0 flex-col gap-2">
            {previews.map((entry) => {
              const verdict = VERDICT_META[entry.verdict];
              return (
                <li
                  key={`${entry.canonicalPath}:${entry.branch}`}
                  data-verdict={entry.verdict}
                  className="flex min-w-0 flex-col gap-1 px-3 py-1"
                >
                  <div className="flex min-w-0 items-baseline gap-2">
                    <Tooltip label={entry.canonicalPath} className="min-w-0 flex-1">
                      <span className="block truncate text-body-strong text-primary">
                        {entry.branch}
                      </span>
                    </Tooltip>
                    <StatusText tone={verdict.tone}>{verdict.label}</StatusText>
                  </div>
                  <Tooltip label={entry.canonicalPath} className="block min-w-0">
                    <p className="truncate text-caption text-muted">{entry.canonicalPath}</p>
                  </Tooltip>
                  <p className="text-caption tabular-nums text-muted">
                    Estimated logical size {formatBytes(entry.estimatedLogicalBytes)} · Reclaimed
                    bytes not reported (preview only)
                    {entry.fingerprintsUnchanged ? ' · Fingerprints unchanged' : ''}
                  </p>
                  {entry.missingPermission && (
                    <p className="text-caption text-muted">
                      Deletion requires separate authorization; preview only.
                    </p>
                  )}
                  {entry.retainReasons.length > 0 && (
                    <p className="break-words text-caption text-secondary">
                      Retain reasons:{' '}
                      {entry.retainReasons.map(formatCleanupRetainReason).join('; ')}
                    </p>
                  )}
                  {entry.evidenceLocations.length > 0 && (
                    <p className="break-words text-caption text-muted">
                      Evidence: {entry.evidenceLocations.join(', ')}
                    </p>
                  )}
                  {entry.errorCode && (
                    <p className="break-words text-caption text-warning">
                      Probe note: {entry.errorCode}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </PanelSection>
  );
}
