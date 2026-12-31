import { useRef, useState } from 'react';
import type { ProjectDetailView, ProjectView } from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { Row, RowCaret } from '../../components/ui/Row';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { readProjectDetail, renameProject } from './projectCommands';
import { useProjectRead, type ProjectRead } from './useProjectRead';

const LIMIT_STATE_LABELS: Record<ProjectDetailView['routingRationale']['limitState'], string> = {
  known: '已读取',
  stale: '读数偏旧',
  unknown: '时间未知',
};

/* The Project's name and a quiet read-only routing rationale section.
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

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await renameProject(project.id, name.trim());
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
          if (!busy && name.trim() && renamed) void save();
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
            disabled={busy || !name.trim() || !renamed}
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
      ? `${formatRelativeTime(value.routingRationale.limitReadAt)}（${LIMIT_STATE_LABELS[value.routingRationale.limitState]}）`
      : '时间未知';

  return (
    <section
      aria-label="调度依据"
      data-testid="project-routing-rationale"
      className="flex flex-col rounded-lg bg-surface p-2"
    >
      <Row
        label="调度依据"
        meta="只读"
        trailing={<RowCaret open={open} />}
        aria-expanded={open}
        onClick={onToggle}
      />
      <p className="px-3 pb-1 text-caption text-muted">首批只读展示，不自动切换模型。</p>
      <Collapse open={open}>
        <div className="flex flex-col gap-2 px-3 pb-2 pt-1">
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
      <div role="alert" className="flex items-center gap-2 text-caption text-danger">
        <span className="min-w-0 flex-1 break-words">无法读取调度依据：{detail.error}</span>
        <Button size="sm" onClick={detail.retry}>
          Retry
        </Button>
      </div>
    );
  }
  if (!value) return <p className="text-body text-muted">正在加载调度依据…</p>;
  return (
    <>
      {detail.error && (
        <div role="alert" className="flex items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">刷新失败：{detail.error}</span>
          <Button size="sm" onClick={detail.retry}>
            Retry
          </Button>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <p className="text-body text-primary">当前主聊：{leadLabel}</p>
        <p className="break-words text-caption text-secondary">
          {value.routingRationale.summary || '暂无额外调度说明。'}
        </p>
        <p className="text-caption tabular-nums text-muted">额度读数：{limitTime}</p>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-label tabular-nums text-muted">
          当前有效限制与排除理由（{activeRestrictions.length}）
        </p>
        {activeRestrictions.length === 0 ? (
          <p className="text-caption text-muted">暂无有效限制或排除项。</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {activeRestrictions.map((item) => (
              <li key={item.id} className="break-words text-caption text-secondary">
                {item.verbatim}（范围 {item.scope} · r{item.ruleRevision}）
              </li>
            ))}
          </ul>
        )}
      </div>
      {pendingRestrictions.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-label tabular-nums text-warning">
            待确认限制（{pendingRestrictions.length}）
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
