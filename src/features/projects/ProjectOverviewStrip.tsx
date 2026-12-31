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
  user: 'Waiting on you',
  reviewer: 'Waiting on review',
  worker: 'Waiting on worker',
  wake: 'Scheduled wake',
};

/** Formats the next wait target without ever fabricating an ETA or implying recovery. */
export function formatNextWait(target: NextWaitTarget, now: number = Date.now()): string {
  if (target.kind === 'none') return 'Nothing waiting';
  const role = WAIT_ROLE_LABELS[target.kind];
  const detail = target.label.trim();
  const base = detail ? `${role}: ${detail}` : role;
  if (target.etaUnknown || target.etaMs === null) return `${base} · Unknown time`;
  const remainingMs = target.etaMs - now;
  if (remainingMs <= 0) return `${base} · Due now`;
  const mins = Math.ceil(remainingMs / 60_000);
  if (mins < 60) return `${base} · ~${String(mins)}m`;
  const hours = Math.ceil(mins / 60);
  return `${base} · ~${String(hours)}h`;
}

/** One quiet line summarising active restrictions, save holds, or quarantined entries. */
export function formatRestrictionNotice(overview: ProjectOverviewView): {
  text: string;
  tone: 'danger' | 'warning' | 'secondary';
} | null {
  const parts: string[] = [];
  if (overview.unsavedRestrictionHold) parts.push('Restriction save failed (actions paused)');
  if (overview.activeRestrictionCount > 0) {
    const count = overview.activeRestrictionCount;
    parts.push(`${String(count)} active ${count === 1 ? 'restriction' : 'restrictions'}`);
  }
  if (overview.quarantinedCount > 0)
    parts.push(`${String(overview.quarantinedCount)} quarantined`);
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
  onOpenDetail: (section?: ProjectDetailSection, triggerId?: string) => void;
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
  let needsYouText = 'None';
  if (overview.needsUserDecision) {
    needsYouText =
      waitingCount > 0 ? `${String(waitingCount)} pending` : 'Restriction needs confirmation';
  }

  return (
    <section
      aria-label="Project progress summary"
      data-testid="project-overview-strip"
      className="flex min-w-0 flex-col"
    >
      <SectionHeader
        inset
        title={
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="shrink-0 tabular-nums text-primary">
              Verified {overview.conditionsSatisfied} / {overview.conditionsTotal}
            </span>
            {overview.hasNewCommitsAfterVerification && (
              <span
                data-testid="project-new-commits-note"
                title="New commits after verification"
                className="min-w-0 truncate text-caption text-warning"
              >
                New commits after verification
              </span>
            )}
          </span>
        }
        action={
          <Button
            variant="ghost"
            size="sm"
            data-panel-trigger="detail"
            className="-my-1.5 -mr-2.5"
            onClick={() => {
              onOpenDetail('conditions', 'detail');
            }}
          >
            Details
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
            data-panel-trigger="evidence"
            label="Latest proof"
            value={<span className="text-secondary">{evidence.summary}</span>}
            meta={evidenceTime || undefined}
            aria-label={`Latest proof: ${evidence.summary}`}
            onClick={() => {
              onOpenEvidence(evidence);
            }}
          />
        </Tooltip>
      ) : (
        <Row data-testid="overview-latest-evidence" label="Latest proof" value="None" />
      )}

      <Tooltip label={nextWait} className="block min-w-0">
        <Row
          data-testid="overview-next-wait"
          label="Next"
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
            data-panel-trigger="needs-you"
            label="Needs you"
            value={<span className="text-warning">{needsYouText}</span>}
            aria-label={`Needs you: ${needsYouText}`}
            onClick={() => {
              if (waitingCount > 0) onOpenNeedsYou();
              else onOpenDetail('restrictions', 'needs-you');
            }}
          />
        </Tooltip>
      ) : (
        <Row data-testid="overview-needs-you" label="Needs you" value="None" />
      )}

      {restrictionNotice && (
        <Tooltip label={restrictionNotice.text} className="block min-w-0">
          <Row
            data-testid="overview-restriction-notice"
            data-panel-trigger="restrictions"
            label="Restrictions"
            value={
              <span className={NOTICE_TONE_CLASS[restrictionNotice.tone]}>
                {restrictionNotice.text}
              </span>
            }
            meta="View"
            aria-label={`Restrictions: ${restrictionNotice.text}`}
            onClick={() => {
              onOpenDetail('restrictions', 'restrictions');
            }}
          />
        </Tooltip>
      )}
    </section>
  );
}
