import type { ComponentType } from 'react';
import { BookOpen, Brain, FileText, Pencil } from '@droidex/icons';
import { rowFill } from '../../components/ui/Row';
import { formatRelativeTime } from '../../lib/time';
import { tokenCount } from './projectContext';

export const CONTEXT_ICONS = {
  instructions: Pencil,
  memory: Brain,
  global: Brain,
  note: FileText,
  index: BookOpen,
} satisfies Record<string, ComponentType<{ className?: string }>>;

/** One document: who wrote it and when, and what it weighs. */
export function ContextRow({
  icon: Icon,
  title,
  by,
  updatedAt,
  tokens,

  trigger,
  onOpen,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  by?: string;
  updatedAt?: number;
  tokens?: number;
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
        <span className="shrink-0 text-caption tabular-nums text-muted">{tokenCount(tokens)}</span>
      )}
    </div>
  );
}
