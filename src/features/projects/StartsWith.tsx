import type { ProjectTaskView, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { CONTEXT_ICONS, ContextRow } from './ContextRow';
import { PanelSection, PanelText } from './PanelSection';
import { ESTIMATE_NOTE, tokenCount, useProjectContext } from './projectContext';

/** What a worker of this task would be sent if it started now. */
export function StartsWith({
  project,
  task,
  onOpenDoc,
  onOpenBrief,
}: {
  project: ProjectView;
  task: ProjectTaskView;
  onOpenDoc: (id: string) => void;
  onOpenBrief: () => void;
}) {
  const context = useProjectContext(project);
  const value = context.value;
  const brief = value?.tasks
    .find(({ taskId }) => taskId === task.id)
    ?.files.filter(({ kind }) => kind === 'brief')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .at(0);
  return (
    <PanelSection
      title="What its workers start with"
      action={
        value &&
        !context.error && (
          <Tooltip label={ESTIMATE_NOTE}>
            <span tabIndex={0} className="text-caption tabular-nums text-muted">
              About {tokenCount(value.tokens + (brief?.tokens ?? 0))} tokens
            </span>
          </Tooltip>
        )
      }
    >
      {context.error && (
        <div role="alert" className="flex items-center gap-2 px-3 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">Couldn&apos;t read it: {context.error}</span>
          <Button size="sm" onClick={context.retry}>
            Retry
          </Button>
        </div>
      )}
      {!value && !context.error && <PanelText muted>Reading…</PanelText>}
      {value?.every
        .filter((item) => item.text)
        .map((item) => (
          <ContextRow
            key={item.path ?? item.kind}
            icon={CONTEXT_ICONS[item.kind]}
            title={item.title}
            by={item.by}
            updatedAt={item.updatedAt}
            tokens={item.tokens}
            trigger={`doc:${item.path ?? item.kind}`}
            onOpen={() => {
              onOpenDoc(item.path ?? item.kind);
            }}
          />
        ))}
      {brief && (
        <ContextRow
          icon={CONTEXT_ICONS.note}
          title="Brief"
          updatedAt={brief.updatedAt}
          tokens={brief.tokens}
          trigger="brief-size"
          onOpen={onOpenBrief}
        />
      )}
      {value && !brief && (
        <PanelText muted>Plus the brief the lead writes when it starts.</PanelText>
      )}
    </PanelSection>
  );
}
