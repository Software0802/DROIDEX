import {
  Book,
  Boxes,
  ConnectedNodes,
  Globe,
  Lightbulb,
  Monitor,
  ShieldCheck,
  Zap,
  type IconComponent,
} from '@droidex/icons';
import { PROJECT_HUES, PROJECT_ICONS, type ProjectMark, type ProjectView } from '@droidex/protocol';

export const MARK_ICONS: Record<ProjectMark['icon'], IconComponent> = {
  'connected-nodes': ConnectedNodes,
  zap: Zap,
  book: Book,
  monitor: Monitor,
  boxes: Boxes,
  lightbulb: Lightbulb,
  globe: Globe,
  'shield-check': ShieldCheck,
};

// Theme tokens, set as styles so six colours add nothing to the stylesheet.
export const MARK_COLOURS: Record<ProjectMark['hue'], string> = {
  blue: 'var(--link)',
  green: 'var(--success)',
  amber: 'var(--warning)',
  violet: 'var(--ultra)',
  orange: 'var(--brand-orange)',
  red: 'var(--danger)',
};

/** The mark a Project wears: the one picked, or else one that follows from its id. */
export function projectMark({ id, mark }: Pick<ProjectView, 'id' | 'mark'>): ProjectMark {
  if (mark) return mark;
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return {
    icon: PROJECT_ICONS[hash % PROJECT_ICONS.length],
    hue: PROJECT_HUES[Math.floor(hash / PROJECT_ICONS.length) % PROJECT_HUES.length],
  };
}

export function ProjectMarkBadge({ project }: { project: Pick<ProjectView, 'id' | 'mark'> }) {
  const { icon, hue } = projectMark(project);
  const Glyph = MARK_ICONS[icon];
  const colour = MARK_COLOURS[hue];
  return (
    <span
      aria-hidden="true"
      data-project-mark={`${icon} ${hue}`}
      className="flex size-icon-lg shrink-0 items-center justify-center rounded-md"
      style={{ color: colour, background: `color-mix(in srgb, ${colour} 14%, transparent)` }}
    >
      <Glyph className="size-icon-sm" />
    </span>
  );
}
