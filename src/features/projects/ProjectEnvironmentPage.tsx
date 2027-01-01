import { useState } from 'react';
import { Folder, GitBranch, X } from '@droidex/icons';
import {
  PROJECT_HARNESSES,
  harnessDefinition,
  type ProjectEnvironment,
  type ProjectPreferenceChange,
  type ProjectView,
} from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Select } from '../../components/ui/Select';
import { useBusyAction } from '../../hooks/useBusyAction';
import { pickDirectory } from '../../lib/desktop';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { readProjectEnvironment, setProjectPreference } from './projectCommands';
import { useProjectRead } from './useProjectRead';

const shortName = (ref: string) => ref.replace(/^refs\/(?:heads|remotes)\//, '');

/** Those DROIDEX cannot hold to the list, because they edit without asking it. */
const UNASKED = PROJECT_HARNESSES.filter(
  (harness) => !harnessDefinition(harness).autonomy.asksBeforeEdits,
).map((harness) => PROVIDER_LABELS[harness]);

/** The branch the Project's tasks start from and the folders its members may change. */
export function ProjectEnvironmentPage({ project }: { project: ProjectView }) {
  const read = useProjectRead(project.id, project.updatedAt, readProjectEnvironment);
  const { busy, run } = useBusyAction();
  const [error, setError] = useState<string>();
  const change = async (next: ProjectPreferenceChange) => {
    await run(async () => {
      setError(undefined);
      try {
        await setProjectPreference(project.id, next);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      }
      // A refused change leaves the Project as it was, and what is on disk may have moved.
      read.retry();
    });
  };
  const addFolder = async () => {
    const path = await pickDirectory();
    if (path) await change({ kind: 'add-folder', path });
  };
  const failure = error ?? read.error;
  return (
    <>
      {failure && (
        <div role="alert" className="flex items-center gap-2 text-caption text-danger">
          <span className="min-w-0 flex-1 break-words">{failure}</span>
          {!error && (
            <Button size="sm" onClick={read.retry}>
              Retry
            </Button>
          )}
        </div>
      )}
      {!read.value ? (
        !read.error && <p className="text-body text-muted">Reading…</p>
      ) : (
        <>
          {read.value.branch && <Branches environment={read.value} busy={busy} change={change} />}
          <Folders
            environment={read.value}
            busy={busy}
            change={change}
            onAdd={() => void addFolder()}
          />
          <Worktrees copies={read.value.copies} />
        </>
      )}
    </>
  );
}

function Branches({
  environment: { branch, base, baseMissing, branches },
  busy,
  change,
}: {
  environment: ProjectEnvironment;
  busy: boolean;
  change: (next: ProjectPreferenceChange) => Promise<void>;
}) {
  const options = [
    { value: '', label: 'The project branch' },
    ...branches.map((ref) => ({ value: ref, label: shortName(ref) })),
    ...(base && baseMissing
      ? [{ value: base, label: shortName(base), disabledReason: 'This branch is gone' }]
      : []),
  ];
  return (
    <section aria-label="Branch">
      <h3 className="text-body font-medium text-primary">Branch</h3>
      <p className="pb-2 text-caption text-muted">
        Tasks open their pull requests against the project branch.
      </p>
      <div className="flex min-w-0 items-center gap-2 pb-3 text-body text-primary">
        <GitBranch className="size-icon-md shrink-0 text-muted" />
        <span className="min-w-0 break-all">{branch}</span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-body text-primary">New tasks start from</span>
        <Select
          label="New tasks start from"
          value={base ?? ''}
          options={options}
          disabled={busy}
          onChange={(value) => void change({ kind: 'base', branch: value || null })}
        />
      </div>
      {baseMissing && base ? (
        <p role="alert" className="pt-2 text-caption text-danger">
          {shortName(base)} no longer exists, so new tasks cannot start. Choose another branch.
        </p>
      ) : (
        <p className="pt-2 text-caption text-muted">
          Tasks already started keep their worktree. A task started from another branch does not
          have what was merged into the project branch unless that branch has it.
        </p>
      )}
    </section>
  );
}

function Folders({
  environment: { folder, folders },
  busy,
  change,
  onAdd,
}: {
  environment: ProjectEnvironment;
  busy: boolean;
  change: (next: ProjectPreferenceChange) => Promise<void>;
  onAdd: () => void;
}) {
  return (
    <section aria-label="Folders it can change">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-body font-medium text-primary">Folders it can change</h3>
        <Button size="sm" disabled={busy} onClick={onAdd}>
          Add folder
        </Button>
      </div>
      <p className="pb-2 text-caption text-muted">
        A task edits its own worktree, temporary folders, its notes and these. An edit anywhere else
        waits for your approval, once per step.
      </p>
      <ul className="flex flex-col gap-1">
        <li className="flex min-h-control-md min-w-0 items-center gap-2">
          <Folder className="size-icon-md shrink-0 text-muted" />
          <span className="min-w-0 flex-1">
            <span className="block break-all text-body text-primary">{folder}</span>
            <span className="block text-caption text-muted">
              The project’s own. Each task works on a copy of it.
            </span>
          </span>
        </li>
        {folders.map(({ path, missing }) => (
          <li key={path} className="flex min-h-control-md min-w-0 items-center gap-2">
            <Folder className="size-icon-md shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block break-all text-body text-primary">{path}</span>
              {missing && (
                <span role="alert" className="block text-caption text-danger">
                  Moved or removed, so new tasks cannot start. Remove it, or put it back.
                </span>
              )}
            </span>
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label={`Remove ${path}`}
              disabled={busy}
              onClick={() => void change({ kind: 'remove-folder', path })}
            />
          </li>
        ))}
      </ul>
      <p className="pt-2 text-caption text-muted">
        A task already working picks up a change the next time it starts. This holds the file edits
        of tasks, not the lead’s, and DROIDEX cannot see what a command writes.
        {UNASKED.length > 0 &&
          ` ${UNASKED.join(', ')} can edit files without asking DROIDEX, so this list may not stop it.`}
      </p>
    </section>
  );
}

function Worktrees({ copies }: { copies: ProjectEnvironment['copies'] }) {
  return (
    <section aria-label="Worktrees">
      <h3 className="text-body font-medium text-primary">Worktrees</h3>
      <p className="pb-2 text-caption text-muted">
        Each task works on its own copy, so two never touch the same file.
      </p>
      {copies.length === 0 ? (
        <p className="text-caption text-muted">None right now. A task gets one when it starts.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {copies.map(({ taskId, title, path }) => (
            <li key={path} className="min-w-0">
              <span className="block truncate text-body text-primary">
                {title === taskId ? taskId : `${taskId} · ${title}`}
              </span>
              <span className="block break-all text-caption text-muted">{path}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
