import { useCallback, useEffect, useState } from 'react';
import { useReviewDiff } from '../../hooks/useReviewDiff';
import { isDesktop } from '../../lib/desktop';
import { getGitDiffFiles, getGitEnvironment, getGitFileDiff } from '../../lib/git';
import type { ProjectView, ProjectWorkerView } from '@droidex/protocol';
import type { DiffFile, DiffScope, FileDiffOptions } from '../../types/vcs';
import { readProjectWorkerDiff } from './projectCommands';

/** A worker's own checkout: the folder its chat runs in and the commit it started from. */
export interface OwnCheckout {
  cwd: string;
  baseCommit: string;
  projectId: string;
  workerId: string;
  reportedCount?: number;
}

/** None for a worker in the Project's folder: the changes there are the user's. */
export function ownCheckout(
  project: Pick<ProjectView, 'id' | 'cwd'>,
  session: { cwd: string } | undefined,
  worker: ProjectWorkerView | undefined,
): OwnCheckout | undefined {
  if (!worker?.baseCommit) return undefined;
  const cwd = worker.cleanup?.state === 'removed' ? project.cwd : session?.cwd;
  if (!cwd) return undefined;
  return {
    cwd,
    baseCommit: worker.baseCommit,
    projectId: project.id,
    workerId: worker.id,
    reportedCount: worker.changedFiles,
  };
}

export interface WorkerCheckout {
  files: DiffFile[];
  /** The checkout's folder is no longer a Git checkout, such as a removed worktree. */
  gone: boolean;
  reportedCount?: number;
}

export function useWorkerDiffReaders(own: OwnCheckout | undefined) {
  const projectId = own?.projectId;
  const workerId = own?.workerId;
  const resolve = useCallback(async () => {
    const diff = projectId && workerId && (await readProjectWorkerDiff(projectId, workerId));
    if (!diff) throw new Error('The worker’s changes are unavailable.');
    return diff;
  }, [projectId, workerId]);
  const readFiles = useCallback(
    async (_cwd: string, mode: DiffScope) => {
      const diff = await resolve();
      return 'range' in diff
        ? getGitDiffFiles(diff.cwd, mode, undefined, undefined, diff.range)
        : getGitDiffFiles(diff.cwd, mode, undefined, diff.since);
    },
    [resolve],
  );
  const readFile = useCallback(
    async (_cwd: string, options: FileDiffOptions) => {
      const diff = await resolve();
      return 'range' in diff
        ? getGitFileDiff(diff.cwd, { ...options, range: diff.range })
        : getGitFileDiff(diff.cwd, { ...options, since: diff.since });
    },
    [resolve],
  );
  return { readFiles, readFile };
}

/** The file list and report use the same Project change range. */
export function useWorkerCheckout(own: OwnCheckout | undefined): WorkerCheckout {
  const cwd = own?.cwd;
  const { readFiles } = useWorkerDiffReaders(own);
  const { files, loadingList, failed } = useReviewDiff(
    cwd ?? '',
    'worktree',
    own !== undefined && isDesktop(),
    { since: own?.baseCommit, readFiles },
  );
  const empty = own !== undefined && !loadingList && files.length === 0;
  const [goneAt, setGoneAt] = useState<string>();
  useEffect(() => {
    // Git lists nothing for a checkout that is gone, so only an empty list asks whether it is there.
    if (!cwd || !empty || !isDesktop()) return;
    let current = true;
    void getGitEnvironment(cwd).then((environment) => {
      if (current) setGoneAt(environment.isRepo ? undefined : cwd);
    });
    return () => {
      current = false;
    };
  }, [cwd, empty]);
  return {
    files,
    gone: empty && goneAt === cwd,
    reportedCount: failed && empty ? own.reportedCount : undefined,
  };
}
