import type { ComponentType, ReactNode } from 'react';
import { BookOpen, Brain, FileText, Pencil } from '@droidex/icons';
import { rowFill } from '../../components/ui/Row';
import { formatRelativeTime } from '../../lib/time';
import { tokenCount } from './projectContext';

export const CONTEXT_ICONS = {
  instructions: Pencil,
  memory: Brain,
  note: FileText,
  index: BookOpen,
} satisfies Record<string, ComponentType<{ className?: string }>>;

/** One document: who wrote it and when, what it weighs, and one action on it. */
export function ContextRow({
  icon: Icon,
  title,
  by,
  updatedAt,
  tokens,
  swatch,
  action,
  trigger,
  onOpen,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  by?: string;
  updatedAt?: number;
  tokens?: number;
  /** How strongly its part of the meter is drawn. */
  swatch?: number;
  /** Takes the size's place while the row is under the pointer or has focus. */
  action?: ReactNode;
  trigger: string;
  onOpen: () => void;
}) {
  const from = [by, updatedAt !== undefined && formatRelativeTime(updatedAt)]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className={`group flex items-center gap-2 px-3 py-1.5 ${rowFill(false)}`}>
      <button
        type="button"
        data-panel-trigger={trigger}
        aria-label={`Open ${title}`}
        onClick={onOpen}
        className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      />
      <Icon className="size-icon-sm shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-body text-primary">{title}</p>
        {from && <p className="truncate text-caption text-muted">{from}</p>}
      </div>
      {tokens !== undefined && (
        <span className="flex shrink-0 items-center gap-2 text-caption tabular-nums text-muted">
          {tokenCount(tokens)}
          {swatch !== undefined && (
            <span
              aria-hidden="true"
              className="size-2 rounded-full bg-secondary"
              style={{ opacity: swatch }}
            />
          )}
        </span>
      )}
      {action && <span className="relative shrink-0">{action}</span>}
    </div>
  );
}
