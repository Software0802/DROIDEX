import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  ProjectCleanupPreviewEntry,
  ProjectConditionInput,
  ProjectDetailView,
  ProjectView,
} from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { Row } from '../../components/ui/Row';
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
  retryProjectRestrictionSave,
  updateProjectConditions,
} from './projectCommands';
import { taskName } from './projectNames';
import type { ProjectDetailSection } from './ProjectOverviewStrip';
import { useProjectRead, type ProjectRead } from './useProjectRead';

const SECTION_TABS: readonly Segment<ProjectDetailSection>[] = [
  { value: 'conditions', label: '条件' },
  { value: 'delivery', label: '交付' },
  { value: 'restrictions', label: '限制' },
  { value: 'cleanup', label: '预演' },
];

const CONDITION_KIND_OPTIONS: readonly SelectOption<ProjectConditionInput['kind']>[] = [
  { value: 'reproduction', label: '复现证明' },
  { value: 'fix-verification', label: '修复验证' },
  { value: 'independent-review', label: '独立复审' },
  { value: 'merge-proof', label: '合入证明' },
  { value: 'report-delivery', label: '报告交付' },
  { value: 'custom', label: '自定义' },
];

type ConditionStatus = ProjectDetailView['conditions'][number]['status'];
type RestrictionStatus = ProjectDetailView['restrictions'][number]['status'];

const CONDITION_STATUS_META: Record<
  ConditionStatus,
  { label: string; tone: 'neutral' | 'warning' | 'danger' }
> = {
  satisfied: { label: '已满足', tone: 'neutral' },
  pending: { label: '待验证', tone: 'neutral' },
  stale: { label: '已失效', tone: 'warning' },
  'needs-check': { label: '待重核', tone: 'warning' },
};

const RESTRICTION_STATUS_META: Record<
  RestrictionStatus,
  { label: string; tone: 'neutral' | 'warning' | 'danger' }
> = {
  active: { label: '生效中', tone: 'neutral' },
  'pending-clarification': { label: '待确认', tone: 'warning' },
  superseded: { label: '已替代', tone: 'neutral' },
  revoked: { label: '已撤销', tone: 'neutral' },
};

const OUTCOME_LABELS: Record<ProjectDetailView['actionOutcomes'][number]['outcome'], string> = {
  blocked: '已阻止',
  'already-sent': '已发出',
  unknown: '未知',
  'unconfirmed-stop': '未确认停止',
};

const VERDICT_META: Record<
  ProjectCleanupPreviewEntry['verdict'],
  { label: string; tone: 'neutral' | 'warning' | 'danger' }
> = {
  'eligible-candidate': { label: '可清理候选', tone: 'neutral' },
  retain: { label: '必须保留', tone: 'warning' },
  'unverifiable-retain': { label: '无法核验·保留', tone: 'warning' },
};

export function isRevisionConflictError(message: string): boolean {
  return message.includes('REVISION_CONFLICT');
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
        className="flex flex-col items-start gap-2 px-5 pt-2 text-body text-danger"
      >
        <span className="break-words">无法读取项目详情：{detailRead.error}</span>
        <Button size="sm" onClick={detailRead.retry}>
          Retry
        </Button>
      </div>
    );
  }

  if (!detailRead.value) {
    return (
      <p data-testid="project-detail-loading" className="px-5 pt-2 text-body text-muted">
        正在加载项目详情…
      </p>
    );
  }

  const detail = detailRead.value;

  return (
    <div data-testid="project-detail-view" className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-4 pb-2 pt-1">
        <Tabs
          label="项目详情分区"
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
        <div role="alert" className="flex items-center gap-2 px-5 pb-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">刷新失败：{detailRead.error}</span>
          <Button size="sm" onClick={detailRead.retry}>
            Retry
          </Button>
        </div>
      )}
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(section)}
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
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
        {section === 'delivery' && <DeliverySection detail={detail} />}
        {section === 'restrictions' && (
          <RestrictionsSection project={project} detail={detail} onRefresh={detailRead.retry} />
        )}
        {section === 'cleanup' && <CleanupSection project={project} detail={detail} />}
      </div>
    </div>
  );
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
  const firstInputRef = useRef<HTMLInputElement>(null);

  const satisfiedCount = detail.conditions.filter((c) => c.status === 'satisfied').length;

  const startEditing = () => {
    setSaveError(null);
    setDrafts(
      detail.conditions.length > 0
        ? detail.conditions.map((c) => ({
            id: c.id,
            title: c.title,
            kind: c.kind,
            ...(c.boundTaskId ? { boundTaskId: c.boundTaskId } : {}),
          }))
        : [{ id: `C${String(Date.now())}`, title: '', kind: 'custom' }],
    );
    setEditing(true);
  };

  const cancelEditing = () => {
    if (saving) return;
    setEditing(false);
    setSaveError(null);
  };

  useEscapeLayer(editing, cancelEditing);

  useEffect(() => {
    if (editing) firstInputRef.current?.focus();
  }, [editing]);

  const submitConditions = async () => {
    const cleaned = drafts
      .map((item) => ({ ...item, title: item.title.trim() }))
      .filter((item) => item.title.length > 0);
    if (cleaned.length === 0) {
      setSaveError('至少保留一条验收条件。');
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await updateProjectConditions(project.id, detail.conditionRevision, cleaned);
      setEditing(false);
      onRefresh();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PanelSection
      title={`验收条件 ${String(satisfiedCount)} / ${String(detail.conditions.length)}`}
      action={
        !editing && (
          <Button variant="ghost" size="sm" className="-my-1.5 -mr-2.5" onClick={startEditing}>
            编辑条件
          </Button>
        )
      }
    >
      <p className="px-3 pb-2 text-caption tabular-nums text-muted">
        当前修订 r{detail.conditionRevision}
        {!detail.hasGit ? ' · 无 Git 仓库（库对象版本验收）' : ''}
      </p>

      {editing ? (
        <div
          data-testid="conditions-editor"
          className="mx-1 flex flex-col gap-3 rounded-lg bg-surface p-3"
        >
          {drafts.map((draft, index) => (
            <div key={draft.id} className="flex flex-col gap-2">
              <Field label={`条件 ${String(index + 1)}`}>
                <Input
                  ref={index === 0 ? firstInputRef : undefined}
                  value={draft.title}
                  placeholder="输入可验证的完成条件"
                  maxLength={300}
                  disabled={saving}
                  onChange={(event) => {
                    const title = event.target.value;
                    setDrafts((current) =>
                      current.map((entry, idx) => (idx === index ? { ...entry, title } : entry)),
                    );
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && !saving) {
                      event.preventDefault();
                      void submitConditions();
                    }
                  }}
                />
              </Field>
              <div className="flex items-center gap-2">
                <Select
                  label={`条件 ${String(index + 1)} 类型`}
                  value={draft.kind}
                  options={CONDITION_KIND_OPTIONS}
                  disabled={saving}
                  className="min-w-0 flex-1"
                  onChange={(kind) => {
                    setDrafts((current) =>
                      current.map((entry, idx) => (idx === index ? { ...entry, kind } : entry)),
                    );
                  }}
                />
                {drafts.length > 1 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={saving}
                    onClick={() => {
                      setDrafts((current) => current.filter((_, idx) => idx !== index));
                    }}
                  >
                    移除
                  </Button>
                )}
              </div>
            </div>
          ))}

          {saveError && (
            <div role="alert" className="flex items-center gap-2 text-caption text-danger">
              <span className="min-w-0 flex-1 break-words">
                {isRevisionConflictError(saveError)
                  ? '条件修订已变更，刷新最新修订后重试。'
                  : saveError}
              </span>
              {isRevisionConflictError(saveError) && (
                <Button
                  size="sm"
                  onClick={() => {
                    setEditing(false);
                    setSaveError(null);
                    onRefresh();
                  }}
                >
                  刷新
                </Button>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setDrafts((current) => [
                  ...current,
                  {
                    id: `C${String(current.length + 1)}-${String(Date.now())}`,
                    title: '',
                    kind: 'custom',
                  },
                ]);
              }}
            >
              新增一条
            </Button>
            <span className="flex-1" />
            <Button variant="ghost" size="sm" disabled={saving} onClick={cancelEditing}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              disabled={saving}
              onClick={() => {
                void submitConditions();
              }}
            >
              保存
            </Button>
          </div>
        </div>
      ) : (
        <ConditionList
          project={project}
          conditions={detail.conditions}
          focusConditionId={focusConditionId}
          onOpenArtifactVersion={onOpenArtifactVersion}
        />
      )}
    </PanelSection>
  );
}

function evidenceCaption(
  evidence: NonNullable<ProjectDetailView['conditions'][number]['latestEvidence']>,
): string {
  const ref =
    evidence.note ??
    (evidence.sourceCommit ? `提交 ${shortCommit(evidence.sourceCommit)}` : undefined) ??
    (evidence.libraryObjectId
      ? `库对象 ${evidence.libraryObjectId}${evidence.libraryObjectVersion !== undefined ? ` v${String(evidence.libraryObjectVersion)}` : ''}`
      : evidence.kind);
  const when = formatRelativeTime(evidence.recordedAt);
  const rev = `任务 r${String(evidence.forTaskRevision)} / 条件 r${String(evidence.forConditionRevision)}`;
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
    return <p className="px-3 py-2 text-body text-muted">尚未设定验收条件。</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {conditions.map((condition) => {
        const meta = CONDITION_STATUS_META[condition.status];
        const focused = focusConditionId === condition.id;
        const evidence = condition.latestEvidence;
        return (
          <li
            key={condition.id}
            data-testid={`condition-item-${condition.id}`}
            data-focused={focused || undefined}
            className={`flex flex-col gap-1 rounded-md px-3 py-2 ${focused ? 'bg-active' : ''}`}
          >
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="min-w-0 flex-1 break-words text-body-strong text-primary">
                {condition.title}
              </span>
              <StatusText tone={meta.tone}>{meta.label}</StatusText>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption tabular-nums text-muted">
              <span>修订 r{condition.conditionRevision}</span>
              {condition.boundTaskId && (
                <span>
                  关联 {taskName(project, condition.boundTaskId)}
                  {condition.boundTaskRevision !== undefined
                    ? ` r${String(condition.boundTaskRevision)}`
                    : ''}
                </span>
              )}
              {condition.staleHistoryCount > 0 && (
                <span>历史失效 {condition.staleHistoryCount} 条</span>
              )}
            </div>
            {condition.invalidatedReason && (
              <p className="break-words text-caption text-warning">
                失效原因：{condition.invalidatedReason}
              </p>
            )}
            {condition.revokedEvidencePending && (
              <p className="text-caption text-warning">证据读取权限已撤回，需重新核验。</p>
            )}
            {evidence && (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-caption text-secondary">
                <span className="min-w-0 flex-1 break-words tabular-nums">
                  {evidenceCaption(evidence)}
                </span>
                {evidence.libraryObjectId && (
                  <Button
                    variant="ghost"
                    size="sm"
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
                      ? `查看 v${String(evidence.libraryObjectVersion)}`
                      : '查看证据'}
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
    if (!stage) return { key, label, status: '待核', note: '' };
    const note = [
      stage.targetRef ?? '',
      stage.commit ? shortCommit(stage.commit) : '',
      stage.summary ?? '',
    ]
      .filter(Boolean)
      .join(' · ');
    return { key, label, status: stage.status, note, updatedAt: stage.updatedAt };
  };
  return [
    toRow('check', '检查', stages.check),
    toRow('merge', '合入', stages.merge),
    toRow('package', '候选包', stages.package),
    toRow('release', '发布', stages.release),
  ];
}

function DeliverySection({ detail }: { detail: ProjectDetailView }) {
  const stages = buildDeliveryStageRows(detail.deliveryStages);

  return (
    <div className="flex flex-col gap-3">
      <PanelSection title="交付四态">
        <p className="px-3 pb-1 text-caption text-muted">
          检查、合入、候选包与发布分列核验，互不替代。
        </p>
        <ul data-testid="delivery-stages-list" className="flex flex-col">
          {stages.map((stage) => (
            <li key={stage.key} className="flex flex-col">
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

      {detail.leadDelivery && (
        <PanelSection title="主聊送达游标">
          <Row
            label="送达状态"
            value={detail.leadDelivery.confirmed ? '已确认' : '待确认'}
            meta={`压缩 #${String(detail.leadDelivery.compactionSeq)}`}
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
    <div className="flex flex-col gap-3">
      {detail.diagnostics.unsavedRestrictionHold && (
        <div
          role="alert"
          data-testid="restriction-save-hold"
          className="mx-1 flex flex-col gap-2 rounded-lg bg-danger-soft p-3 text-body text-danger"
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
              重试保存
            </Button>
          </div>
        </div>
      )}

      {(detail.diagnostics.quarantinedCount > 0 || detail.diagnostics.downgradeProtected) && (
        <p className="px-3 text-caption text-warning">
          {[
            detail.diagnostics.quarantinedCount > 0
              ? `受损记录已隔离 ${String(detail.diagnostics.quarantinedCount)} 项`
              : '',
            detail.diagnostics.downgradeProtected ? '已开启降级写保护' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}

      {actionError && (
        <div role="alert" className="flex items-center gap-2 px-3 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">
            {isRevisionConflictError(actionError) ? '规则修订已更新，刷新后重试。' : actionError}
          </span>
          {isRevisionConflictError(actionError) && (
            <Button
              size="sm"
              onClick={() => {
                setActionError(null);
                onRefresh();
              }}
            >
              刷新
            </Button>
          )}
        </div>
      )}

      <PanelSection title={`限制与原话（修订 r${String(detail.ruleRevision)}）`}>
        {detail.restrictions.length === 0 ? (
          <p className="px-3 py-1 text-body text-muted">当前无有效限制。</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {detail.restrictions.map((item) => {
              const meta = RESTRICTION_STATUS_META[item.status];
              const pending = item.status === 'pending-clarification';
              const busy = busyId === item.id;
              return (
                <li
                  key={item.id}
                  data-testid={`restriction-item-${item.id}`}
                  className="flex flex-col gap-1 px-3 py-1"
                >
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="min-w-0 flex-1 break-words text-body text-primary">
                      {item.verbatim}
                    </span>
                    <StatusText tone={meta.tone}>{meta.label}</StatusText>
                  </div>
                  <p className="text-caption tabular-nums text-muted">
                    范围 {item.scope} · 修订 r{item.ruleRevision}
                  </p>
                  {item.clarificationPrompt && pending && (
                    <p className="break-words text-caption text-warning">
                      {item.clarificationPrompt}
                    </p>
                  )}
                  {pending && (
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busy}
                        disabled={busyId !== null}
                        onClick={() => {
                          void decide(item.id, item.verbatim, 'confirm-block');
                        }}
                      >
                        确认拦截
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busyId !== null}
                        onClick={() => {
                          void decide(item.id, item.verbatim, 'revoke');
                        }}
                      >
                        作废
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PanelSection>

      <PanelSection title="受控动作统计">
        <Row label="已阻止" meta={outcomeCounts.blocked} />
        <Row label="已发出" meta={outcomeCounts['already-sent']} />
        <Row label="未知" meta={outcomeCounts.unknown} />
        {outcomeCounts['unconfirmed-stop'] > 0 && (
          <Row label="未确认停止" meta={outcomeCounts['unconfirmed-stop']} />
        )}
        {detail.actionOutcomes.length > 0 && (
          <ul className="flex flex-col gap-1 pt-1">
            {detail.actionOutcomes.slice(-5).map((entry) => (
              <li key={entry.id} className="flex flex-col px-3 py-1">
                <div className="flex items-baseline gap-2 text-caption">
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

  return (
    <PanelSection
      title="工作树清理预演"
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
          运行只读预演
        </Button>
      }
    >
      <p data-testid="cleanup-readonly-notice" className="px-3 pb-2 text-caption text-muted">
        仅只读预演，首批不执行删除、移动、prune 或终止进程。
      </p>

      {error && (
        <div role="alert" className="flex items-center gap-2 px-3 pb-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">预演失败：{error}</span>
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
          {ranOnce ? '当前没有登记的关联工作树。' : '点击“运行只读预演”查看工作树保留理由。'}
        </p>
      ) : (
        <ul data-testid="cleanup-preview-list" className="flex flex-col gap-2">
          {previews.map((entry) => {
            const verdict = VERDICT_META[entry.verdict];
            return (
              <li
                key={`${entry.canonicalPath}:${entry.branch}`}
                className="flex flex-col gap-1 px-3 py-1"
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
                  预估逻辑体积 {formatBytes(entry.estimatedLogicalBytes)} · 实际回收 0（仅预演）
                  {entry.fingerprintsUnchanged ? ' · 目录指纹未变化' : ''}
                </p>
                {entry.missingPermission && (
                  <p className="text-caption text-muted">删除需单独授权，本批不执行删除。</p>
                )}
                {entry.retainReasons.length > 0 && (
                  <p className="break-words text-caption text-secondary">
                    保留理由：{entry.retainReasons.join('；')}
                  </p>
                )}
                {entry.errorCode && (
                  <p className="break-words text-caption text-warning">
                    探针说明：{entry.errorCode}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </PanelSection>
  );
}
