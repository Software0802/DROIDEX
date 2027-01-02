import { useState } from 'react';
import {
  MEMORY_BUDGET,
  PROJECT_MEMORY_LAYERS,
  PROJECT_TIDY_DAYS,
  type ProjectContext,
  type ProjectContextChange,
  type ProjectView,
} from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Radios } from '../../components/ui/Radios';
import { useBusyAction } from '../../hooks/useBusyAction';
import { formatRelativeTime } from '../../lib/time';
import { Instructions, TEXTAREA } from './ContextDocView';
import { FirstMateMemorySection } from './FirstMateMemorySection';
import ProjectMemory from './ProjectMemory';
import { changeProjectContext } from './projectCommands';
import { useProjectContext } from './projectContext';
import { ProjectMemoryCleanup } from './ProjectMemoryCleanup';

type Save = (change: ProjectContextChange, saved?: () => void) => Promise<void>;

const RHYTHM = { 0: 'Never', 1: 'Every day', 3: 'Every 3 days', 7: 'Every week' } as const;
const RHYTHMS = ['1', '3', '7', '0'] as const;

/** What the Project remembers, how often the lead tidies it, and what that took out. */
export function ProjectMemoryPage({ project }: { project: ProjectView }) {
  const context = useProjectContext(project, true);
  const { busy, run } = useBusyAction();
  const [error, setError] = useState<string>();
  const save: Save = async (change, saved) => {
    await run(async () => {
      setError(undefined);
      try {
        await changeProjectContext(project.id, change);
        saved?.();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
      context.retry();
    });
  };
  const value = context.value;
  const failure = error ?? context.error;
  return (
    <>
      {failure && (
        <div role="alert" className="flex items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">{failure}</span>
          {!error && (
            <Button size="sm" onClick={context.retry}>
              Retry
            </Button>
          )}
        </div>
      )}
      {/* Keyed, so a goal changed elsewhere replaces an untouched field. */}
      <Goal key={project.goal} goal={project.goal} busy={busy} save={save} />
      {!value ? (
        !context.error && <p className="text-caption text-muted">Reading…</p>
      ) : (
        <>
          <MemoryUsage usage={value.memoryBudget} />
          {value.firstMateMemory && (
            <FirstMateMemorySection
              key={project.id}
              projectId={project.id}
              memory={value.firstMateMemory}
              busy={busy}
              save={save}
              onMigrated={context.retry}
            />
          )}
          {Boolean(value.memoryProblems?.length) && (
            <p role="status" className="text-caption text-warning">
              {value.memoryProblems?.join(' ')}
            </p>
          )}
          {value.memoryCleanup && (
            <ProjectMemoryCleanup
              projectId={project.id}
              context={value}
              cleanup={value.memoryCleanup}
              busy={busy}
              save={save}
            />
          )}
          {value.teamVersion && (
            <div className="space-y-4">
              <section aria-label="Project rules">
                <h3 className="text-body font-medium text-primary">Project rules</h3>
                <p className="text-caption text-muted">
                  The lead reads these at startup. Members can look them up in Project tools.
                </p>
                <Instructions
                  text={value.instructions}
                  version={value.teamVersion}
                  busy={busy}
                  save={save}
                />
              </section>
              {Boolean(value.leadInstructions) && (
                <section aria-label="Lead rules">
                  <h3 className="text-body font-medium text-primary">Legacy lead rules</h3>
                  <p className="text-caption text-muted">
                    Legacy TEAM.md lead rules (migrate into FirstMateMemory.md above).
                  </p>
                  <Instructions
                    text={value.leadInstructions ?? ''}
                    version={value.teamVersion}
                    layer="lead-instructions"
                    busy={busy}
                    save={save}
                  />
                </section>
              )}
            </div>
          )}
          {value.memoryProposal && (
            <section aria-label="Pending memory proposal" className="space-y-2">
              <h3 className="text-body font-medium text-primary">
                Lead proposal · {PROJECT_MEMORY_LAYERS[value.memoryProposal.layer].label}
              </h3>
              {value.memoryProposal.replaces && (
                <p className="break-words text-caption text-muted">
                  Replaces {value.memoryProposal.replaces}
                </p>
              )}
              <p className="break-words text-body text-primary">{value.memoryProposal.text}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (value.memoryProposal)
                      void save({
                        kind: 'memory-proposal',
                        id: value.memoryProposal.id,
                        approve: false,
                      });
                  }}
                >
                  Dismiss
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    if (value.memoryProposal)
                      void save({
                        kind: 'memory-proposal',
                        id: value.memoryProposal.id,
                        approve: true,
                      });
                  }}
                >
                  Approve and save
                </Button>
              </div>
            </section>
          )}
          <section aria-label="Feature decisions" className="-mx-5">
            <ProjectMemory project={project} context={context} />
          </section>
          <Tidying tidy={value.tidy} busy={busy} save={save} />
          <Removed removed={value.tidy.removed} busy={busy} save={save} />
        </>
      )}
    </>
  );
}

function MemoryUsage({ usage }: { usage: ProjectContext['memoryBudget'] }) {
  if (!usage) return <p className="text-caption text-muted">Memory use is unknown.</p>;
  return (
    <section aria-label="Memory usage" className="space-y-1 rounded-lg bg-raised p-3">
      <p className="text-body font-medium text-primary">Memory usage</p>
      <p className="text-caption text-secondary">
        {usage.total.toLocaleString()} / {MEMORY_BUDGET.total.toLocaleString()} B total
        {' · '}
        {usage.global.toLocaleString()} / {MEMORY_BUDGET.global.toLocaleString()} B global
        {' · '}
        {usage.project.toLocaleString()} / {MEMORY_BUDGET.project.toLocaleString()} B project
      </p>
      <p className="text-caption text-muted">
        {usage.rules.bytes} / {PROJECT_MEMORY_LAYERS.rules.bytes} B rules
        {' · '}
        {usage.leadRules.bytes} / {PROJECT_MEMORY_LAYERS.leadRules.bytes} B lead rules
        {' · '}
        {usage.decisions.bytes} / {PROJECT_MEMORY_LAYERS.decisions.bytes} B decisions
        {usage.projectLibrary > 0 && ` · ${String(usage.projectLibrary)} B in Project Library`}
      </p>
    </section>
  );
}

function Goal({ goal, busy, save }: { goal: string; busy: boolean; save: Save }) {
  const [draft, setDraft] = useState(goal);
  const text = draft.trim();
  return (
    <section aria-label="Goal">
      <h3 className="text-body font-medium text-primary">Goal</h3>
      <p className="pb-2 text-caption text-muted">What should be true when this project is done.</p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save({ kind: 'goal', text });
        }}
      >
        <textarea
          aria-label="Goal"
          rows={3}
          maxLength={20_000}
          className={TEXTAREA}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
        {text !== goal.trim() && (
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || !text}>
              Save goal
            </Button>
          </div>
        )}
      </form>
    </section>
  );
}

function Tidying({
  tidy,
  busy,
  save,
}: {
  tidy: ProjectContext['tidy'];
  busy: boolean;
  save: Save;
}) {
  const picked = RHYTHMS.find((days) => Number(days) === (tidy.everyDays ?? 0)) ?? '0';
  return (
    <section aria-label="Tidying">
      <h3 className="text-body font-medium text-primary">Tidying</h3>
      <p className="pb-2 text-caption text-muted">
        The lead merges repeats and drops what is out of date, using its allowance. Only lines the
        team wrote on its own change. A scheduled tidy-up waits for 20 new lines.
      </p>
      <Radios
        label="Tidy up"
        className="-mx-3 gap-1"
        options={RHYTHMS}
        named
        value={picked}
        onPick={(days) => {
          void save({
            kind: 'tidy-every',
            days: PROJECT_TIDY_DAYS.find((known) => known === Number(days)) ?? null,
          });
        }}
      >
        {(days, checked) => (
          <span
            className={`block rounded-lg px-3 py-2 text-body text-primary ${
              checked ? 'bg-elevated' : 'group-hover:bg-elevated'
            }`}
          >
            {RHYTHM[Number(days) as keyof typeof RHYTHM]}
          </span>
        )}
      </Radios>
      <p role="status" className="py-2 text-caption text-muted">
        {tidyStatus(tidy)}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy || tidy.askedAt !== undefined}
          onClick={() => {
            void save({ kind: 'tidy-now' });
          }}
        >
          Tidy up now
        </Button>
        {tidy.canUndo && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              void save({ kind: 'tidy-undo' });
            }}
          >
            Undo last tidy-up
          </Button>
        )}
      </div>
    </section>
  );
}

function tidyStatus({ askedAt, unanswered, lastAt }: ProjectContext['tidy']): string {
  if (askedAt !== undefined)
    return `Asked the lead ${formatRelativeTime(askedAt)}. Memory stays as it is until it answers.`;
  if (unanswered) return 'The last tidy-up did not finish, and memory is as it was.';
  return lastAt === undefined ? 'Not tidied yet.' : `Last tidied ${formatRelativeTime(lastAt)}.`;
}

function Removed({
  removed,
  busy,
  save,
}: {
  removed: ProjectContext['tidy']['removed'];
  busy: boolean;
  save: Save;
}) {
  if (!removed.length) return null;
  return (
    <section aria-label="Removed">
      <h3 className="text-body font-medium text-primary">Removed</h3>
      <ul className="flex flex-col">
        {removed.map(({ text, at }) => (
          <li key={text} className="flex items-start gap-2 py-2">
            <div className="min-w-0 flex-1">
              <p className="whitespace-pre-wrap break-words text-body text-secondary">{text}</p>
              <p className="text-caption text-muted">{formatRelativeTime(at)}</p>
            </div>
            <Button
              size="sm"
              disabled={busy}
              aria-label={`Bring back: ${text}`}
              onClick={() => {
                void save({ kind: 'restore', text });
              }}
            >
              Bring back
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
