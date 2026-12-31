import { useEffect, useState, type ReactNode } from 'react';
import type { ProjectUsage, ProjectView, ProviderKind } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { Button } from '../../components/ui/Button';
import { MeterBar } from '../../components/ui/Meter';
import { modelDisplayName } from '../profile/modelDisplayName';
import { formatTokens } from '../profile/usageFormat';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { readProjectUsage } from './projectCommands';
import { useProjectRead } from './useProjectRead';

const INDEXING_RECHECK_MS = 5_000;
/** A Project can hold hundreds of tasks; the biggest spenders mount first. */
const ROWS = 40;

interface UsageBar {
  id: string;
  label: string;
  icon?: ReactNode;
  tokens: number | null;
}

/** What this Project's chats used, as the local usage ledger counted it. */
export function ProjectUsagePage({ project }: { project: ProjectView }) {
  // Read when the page opens, not on every Project update: it walks the whole ledger.
  const [version, setVersion] = useState(0);
  const { value, error, loading, retry } = useProjectRead(project.id, version, readProjectUsage);
  useEffect(() => {
    if (loading || value?.sync !== 'indexing') return;
    const timer = setTimeout(() => {
      setVersion((current) => current + 1);
    }, INDEXING_RECHECK_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [loading, value]);

  if (error)
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
        <Button size="sm" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  if (!value) return <p className="text-body text-muted">Loading usage…</p>;
  return <Usage project={project} usage={value} />;
}

function Usage({ project, usage }: { project: ProjectView; usage: ProjectUsage }) {
  const agent = (harness: ProviderKind) => (
    <ModelIcon provider={PROVIDER_MARKS[harness]} size={14} />
  );
  const partNames = new Map([
    ['lead', 'Lead'],
    ['earlier', 'Earlier chats'],
    ...project.tasks.map((task) => [task.id, task.title] as const),
  ]);
  const notes = [
    usage.sync === 'indexing' && 'Still reading usage logs, so these numbers may rise.',
    usage.sync === 'error' && 'Some usage logs could not be read, so these numbers may be low.',
    usage.partial && 'Some records have no token count, so real use is higher.',
    usage.total !== null &&
      usage.unrecorded > 0 &&
      `${usage.unrecorded === 1 ? '1 chat has' : `${String(usage.unrecorded)} chats have`} no usage record, so nothing from ${usage.unrecorded === 1 ? 'it' : 'them'} is counted.`,
  ].filter((note) => note !== false);

  if (usage.parts.length === 0)
    return <p className="text-body text-muted">No chat has run for this project yet.</p>;
  return (
    <>
      <div>
        <p className="text-heading tabular-nums text-primary">
          {usage.total === null ? 'Not measured' : formatTokens(usage.total)}
        </p>
        <p className="text-body text-muted">
          {usage.total === null
            ? 'There is no token record for this project’s chats.'
            : 'tokens used by this project’s lead and workers so far'}
        </p>
        {notes.map((note) => (
          <p key={note} className="pt-1 text-caption text-muted">
            {note}
          </p>
        ))}
      </div>
      <Bars
        title="By agent"
        bars={usage.agents.map(({ harness, tokens }) => ({
          id: harness,
          label: PROVIDER_LABELS[harness],
          icon: agent(harness),
          tokens,
        }))}
      />
      <Bars
        title="By model"
        bars={usage.models.map(({ harness, model, tokens }) => ({
          id: `${harness} ${model ?? ''}`,
          label: model ? modelDisplayName(model) : `${PROVIDER_LABELS[harness]}, model not named`,
          icon: agent(harness),
          tokens,
        }))}
      />
      <Bars
        title="By task"
        bars={usage.parts.map(({ part, tokens }) => ({
          id: part,
          label: partNames.get(part) ?? part,
          // Holds the other sections' icon column, so all the bars line up.
          icon: <span className="size-icon-sm shrink-0" />,
          tokens,
        }))}
      />
    </>
  );
}

function Bars({ title, bars }: { title: string; bars: UsageBar[] }) {
  const [all, setAll] = useState(false);
  if (bars.length === 0) return null;
  const sorted = bars.toSorted((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1));
  const most = sorted[0].tokens ?? 0;
  return (
    <section aria-label={title}>
      <h3 className="pb-1 text-body font-medium text-primary">{title}</h3>
      <ul>
        {(all ? sorted : sorted.slice(0, ROWS)).map(({ id, label, icon, tokens }) => (
          <li key={id} className="flex h-control-md items-center gap-2">
            {icon}
            <span className="w-44 min-w-0 truncate text-body text-secondary" title={label}>
              {label}
            </span>
            {tokens === null ? (
              <span className="ml-auto shrink-0 text-caption text-muted">Not measured</span>
            ) : (
              <>
                <span className="min-w-0 flex-1">
                  <MeterBar
                    label={label}
                    usedPercent={most > 0 ? (tokens / most) * 100 : 0}
                    className="bg-elevated"
                  />
                </span>
                <span className="w-14 shrink-0 text-right text-caption tabular-nums text-muted">
                  {formatTokens(tokens)}
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      {!all && sorted.length > ROWS && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setAll(true);
          }}
        >
          Show all {sorted.length}
        </Button>
      )}
    </section>
  );
}
