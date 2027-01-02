import type { PullRequestListResult } from '../../../types/vcs';
import { comparablePath } from '../../../lib/pathComparison';
import { workspaceName } from '../../../lib/workspaces';
import { prBacklogId } from './prBacklog';
import type { InboxPullRequest } from './prInbox';

export const DEFAULT_PR_LIST_ERROR = "Couldn't refresh pull requests";

export interface InboxRepoError {
  cwd: string;
  repoName: string;
  message: string;
  reason?: string;
}

export interface PrListState {
  generation: number;
  prs: InboxPullRequest[];
  viewerLogin: string | null;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  repoErrors: InboxRepoError[];
}

export const initialPrListState: PrListState = {
  generation: 0,
  prs: [],
  viewerLogin: null,
  loading: false,
  loaded: false,
  error: null,
  repoErrors: [],
};

export type PrListEvent =
  | { type: 'bind'; cwds?: readonly string[] }
  | { type: 'load-start'; generation: number }
  | {
      type: 'load-success';
      generation: number;
      prs: InboxPullRequest[];
      viewerLogin: string | null;
      repoErrors: InboxRepoError[];
      error: string | null;
      cwds?: readonly string[];
    };

function allowedCwdSet(cwds?: readonly string[]): Set<string> | null {
  return cwds ? new Set(cwds.map((cwd) => comparablePath(cwd))) : null;
}

function prListErrorMessage(message: string | undefined): string {
  const trimmed = message?.trim();
  if (!trimmed) return DEFAULT_PR_LIST_ERROR;
  return trimmed;
}

function preservePullRequestsOnFailure(
  previous: InboxPullRequest[],
  event: Extract<PrListEvent, { type: 'load-success' }>,
  allowed: Set<string> | null,
  repoErrors: InboxRepoError[],
): InboxPullRequest[] {
  const incoming = allowed
    ? event.prs.filter((pr) => allowed.has(comparablePath(pr.cwd)))
    : event.prs;
  const globalFailure = event.error !== null && incoming.length === 0 && repoErrors.length === 0;
  if (globalFailure) {
    return allowed ? previous.filter((pr) => allowed.has(comparablePath(pr.cwd))) : previous;
  }
  if (repoErrors.length === 0) return incoming;
  const failed = new Set(repoErrors.map((item) => comparablePath(item.cwd)));
  const preserved = previous.filter((pr) => {
    const key = comparablePath(pr.cwd);
    return failed.has(key) && (!allowed || allowed.has(key));
  });
  if (preserved.length === 0) return incoming;
  const seen = new Set(incoming.map((pr) => prBacklogId(pr)));
  return [...incoming, ...preserved.filter((pr) => !seen.has(prBacklogId(pr)))];
}

export function reducePrList(state: PrListState, event: PrListEvent): PrListState {
  if (event.type === 'bind') {
    const allowed = allowedCwdSet(event.cwds);
    if (!allowed) {
      return { ...initialPrListState, generation: state.generation + 1 };
    }
    const prs = state.prs.filter((pr) => allowed.has(comparablePath(pr.cwd)));
    const repoErrors = state.repoErrors.filter((item) => allowed.has(comparablePath(item.cwd)));
    return {
      ...initialPrListState,
      generation: state.generation + 1,
      prs,
      repoErrors,
      viewerLogin: prs.length > 0 ? state.viewerLogin : null,
    };
  }
  // load-start may adopt a newer generation so a load can begin without bind.
  if (event.type === 'load-start') {
    if (event.generation < state.generation) return state;
    return { ...state, generation: event.generation, loading: true };
  }
  if (event.generation !== state.generation) return state;
  const allowed = allowedCwdSet(event.cwds);
  const repoErrors = allowed
    ? event.repoErrors.filter((item) => allowed.has(comparablePath(item.cwd)))
    : event.repoErrors;
  const prs = preservePullRequestsOnFailure(state.prs, event, allowed, repoErrors);
  return {
    ...state,
    loading: false,
    loaded: true,
    error: event.error,
    repoErrors,
    prs,
    viewerLogin: event.viewerLogin ?? (prs.length > 0 ? state.viewerLogin : null),
  };
}

export function mergePullRequestLists(entries: { cwd: string; result: PullRequestListResult }[]): {
  prs: InboxPullRequest[];
  viewerLogin: string | null;
  repoErrors: InboxRepoError[];
  error: string | null;
} {
  const prs: InboxPullRequest[] = [];
  const repoErrors: InboxRepoError[] = [];
  const seen = new Set<string>();
  let viewerLogin: string | null = null;
  let globalError: string | null = null;

  for (const { cwd, result } of entries) {
    const repoName = workspaceName(cwd);
    if (result.ok) {
      viewerLogin ??= result.viewerLogin;
      for (const pr of result.prs) {
        const item: InboxPullRequest = { ...pr, cwd, repoName };
        const id = prBacklogId(item);
        if (seen.has(id)) continue;
        seen.add(id);
        prs.push(item);
      }
      continue;
    }
    if (result.reason === 'gh_unavailable' || result.reason === 'not_desktop') {
      globalError = prListErrorMessage(result.message);
      continue;
    }
    repoErrors.push({
      cwd,
      repoName,
      message: prListErrorMessage(result.message),
      reason: result.reason,
    });
  }

  return {
    prs,
    viewerLogin,
    repoErrors,
    error: prs.length === 0 && repoErrors.length === 0 ? globalError : null,
  };
}
