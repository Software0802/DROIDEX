import type { ProjectOverviewView, ProjectView } from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Tooltip } from '../../components/ui/Tooltip';

export type ProjectDetailSection = 'conditions' | 'delivery' | 'restrictions' | 'cleanup';

type NextWaitTarget = ProjectOverviewView['nextWaitTarget'];
type LatestEvidence = NonNullable<ProjectOverviewView['latestVerifiedEvidence']>;

const WAIT_ROLE_LABELS: Record<Exclude<NextWaitTarget['kind'], 'none'>, string> = {
  user: '等待你',
  reviewer: '等待复审',
  worker: '等待执行',
  wake: '计划唤醒',
};

/** Formats the next wait target without ever fabricating an ETA or implying recovery. */
export function formatNextWait(target: NextWaitTarget, now: number = Date.now()): string {
  if (target.kind === 'none') return '暂无等待';
  const role = WAIT_ROLE_LABELS[target.kind];
  const detail = target.label.trim();
  const base = detail ? `${role}：${detail}` : role;
  if (target.etaUnknown || target.etaMs === null) return `${base} · 时间未知`;
  const remainingMs = target.etaMs - now;
  if (remainingMs <= 0) return `${base} · 即将触发`;
  const mins = Math.ceil(remainingMs / 60_000);
  if (mins < 60) return `${base} · 约 ${String(mins)}m`;
  const hours = Math.ceil(mins / 60);
  return `${base} · 约 ${String(hours)}h`;
}

/** One quiet line summarising active restrictions, save holds, or quarantined entries. */
export function formatRestrictionNotice(overview: ProjectOverviewView): {
  text: string;
  tone: 'danger' | 'warning' | 'secondary';
} | null {
  const parts: string[] = [];
  if (overview.unsavedRestrictionHold) parts.push('限制保存失败（已暂停动作）');
  if (overview.activeRestrictionCount > 0)
    parts.push(`${String(overview.activeRestrictionCount)} 条有效限制`);
  if (overview.quarantinedCount > 0)
    parts.push(`${String(overview.quarantinedCount)} 项受损已隔离`);
  if (parts.length === 0) return null;
  let tone: 'danger' | 'warning' | 'secondary' = 'secondary';
  if (overview.unsavedRestrictionHold) tone = 'danger';
  else if (overview.quarantinedCount > 0) tone = 'warning';
  return { text: parts.join(' · '), tone };
}

const NOTICE_TONE_CLASS: Record<'danger' | 'warning' | 'secondary', string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  secondary: 'text-secondary',
};

/* Quiet three-line summary on the Tasks home: satisfied ratio, latest verified
   evidence, next wait target, and whether the user needs to act. Details stay
   one click away in the secondary panel view. */
export function ProjectOverviewStrip({
  project,
  onOpenDetail,
  onOpenEvidence,
  onOpenNeedsYou,
}: {
  project: ProjectView;
  onOpenDetail: (section?: ProjectDetailSection) => void;
  onOpenEvidence: (evidence: LatestEvidence) => void;
  onOpenNeedsYou: () => void;
}) {
  const { overview } = project;
  if (!overview) return null;

  const evidence = overview.latestVerifiedEvidence;
  const evidenceTime = evidence ? formatRelativeTime(evidence.recordedAt) : '';
  const nextWait = formatNextWait(overview.nextWaitTarget);
  const restrictionNotice = formatRestrictionNotice(overview);
  const waitingCount = project.waiting.length;
  let needsYouText = '暂无';
  if (overview.needsUserDecision) {
    needsYouText = waitingCount > 0 ? `${String(waitingCount)} 项待处理` : '有待确认限制';
  }

  return (
    <section
      aria-label="项目进度摘要"
      data-testid="project-overview-strip"
      className="flex flex-col"
    >
      <SectionHeader
        inset
        title={
          <span className="inline-flex min-w-0 items-baseline gap-2">
            <span className="tabular-nums text-primary">
              已满足 {overview.conditionsSatisfied} / {overview.conditionsTotal} 项
            </span>
            {overview.hasNewCommitsAfterVerification && (
              <span
                data-testid="project-new-commits-note"
                className="truncate text-caption text-warning"
              >
                验收后有新提交
              </span>
            )}
          </span>
        }
        action={
          <Button
            variant="ghost"
            size="sm"
            className="-my-1.5 -mr-2.5"
            onClick={() => {
              onOpenDetail('conditions');
            }}
          >
            详情
          </Button>
        }
      />

      {evidence ? (
        <Tooltip
          label={evidenceTime ? `${evidence.summary} · ${evidenceTime}` : evidence.summary}
          className="block min-w-0"
        >
          <Row
            data-testid="overview-latest-evidence"
            label="最近证实"
            value={<span className="text-secondary">{evidence.summary}</span>}
            meta={evidenceTime || undefined}
            aria-label={`最近证实：${evidence.summary}`}
            onClick={() => {
              onOpenEvidence(evidence);
            }}
          />
        </Tooltip>
      ) : (
        <Row data-testid="overview-latest-evidence" label="最近证实" value="暂无" />
      )}

      <Tooltip label={nextWait} className="block min-w-0">
        <Row
          data-testid="overview-next-wait"
          label="下一步"
          value={
            <span
              className={
                overview.nextWaitTarget.kind === 'user' ? 'text-warning' : 'text-secondary'
              }
            >
              {nextWait}
            </span>
          }
        />
      </Tooltip>

      {overview.needsUserDecision ? (
        <Tooltip label={needsYouText} className="block min-w-0">
          <Row
            data-testid="overview-needs-you"
            label="需要你"
            value={<span className="text-warning">{needsYouText}</span>}
            aria-label={`需要你：${needsYouText}`}
            onClick={() => {
              if (waitingCount > 0) onOpenNeedsYou();
              else onOpenDetail('restrictions');
            }}
          />
        </Tooltip>
      ) : (
        <Row data-testid="overview-needs-you" label="需要你" value="暂无" />
      )}

      {restrictionNotice && (
        <Tooltip label={restrictionNotice.text} className="block min-w-0">
          <Row
            data-testid="overview-restriction-notice"
            label="限制提示"
            value={
              <span className={NOTICE_TONE_CLASS[restrictionNotice.tone]}>
                {restrictionNotice.text}
              </span>
            }
            meta="查看"
            aria-label={`限制提示：${restrictionNotice.text}`}
            onClick={() => {
              onOpenDetail('restrictions');
            }}
          />
        </Tooltip>
      )}
    </section>
  );
}
