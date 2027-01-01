import type { ProjectView } from '@droidex/protocol';
import { Row } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';

type NoticeTone = 'danger' | 'warning' | 'secondary';

/** What holds actions back in the Project, or null when nothing does. */
export function restrictionNotice({
  overview,
  waiting,
}: Pick<ProjectView, 'overview' | 'waiting'>): { text: string; tone: NoticeTone } | null {
  if (!overview) return null;
  const parts: string[] = [];
  // With nothing else waiting on the user, the decision asked for is on a restriction.
  const needsConfirmation = overview.needsUserDecision && waiting.length === 0;
  if (overview.unsavedRestrictionHold) parts.push('Save failed (actions paused)');
  if (needsConfirmation) parts.push('Needs confirmation');
  if (overview.activeRestrictionCount > 0) {
    const count = overview.activeRestrictionCount;
    parts.push(`${String(count)} active ${count === 1 ? 'restriction' : 'restrictions'}`);
  }
  if (parts.length === 0) return null;
  let tone: NoticeTone = 'secondary';
  if (overview.unsavedRestrictionHold) tone = 'danger';
  else if (needsConfirmation) tone = 'warning';
  return { text: parts.join(' · '), tone };
}

const NOTICE_TONE_CLASS: Record<NoticeTone, string> = {
  danger: 'text-danger',
  warning: 'text-warning',
  secondary: 'text-secondary',
};

/* Why actions are held back, above the Tasks home only while something holds them. */
export function RestrictionNotice({
  project,
  onOpen,
}: {
  project: ProjectView;
  onOpen: () => void;
}) {
  const notice = restrictionNotice(project);
  if (!notice) return null;
  return (
    <Tooltip label={notice.text} className="block min-w-0">
      <Row
        data-testid="project-restriction-notice"
        data-panel-trigger="restrictions"
        label="Restrictions"
        value={<span className={NOTICE_TONE_CLASS[notice.tone]}>{notice.text}</span>}
        meta="View"
        aria-label={`Restrictions: ${notice.text}`}
        onClick={onOpen}
      />
    </Tooltip>
  );
}
