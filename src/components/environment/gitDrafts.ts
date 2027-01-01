import { comparablePath } from '../../lib/pathComparison';
import type { GitEnvironment } from '../../types/vcs';

export interface CommitDraft {
  readonly message: string;
  readonly stageAll: boolean;
}

export interface CreatePrDraft {
  readonly title?: string;
  readonly body: string;
  readonly base?: string;
  readonly draft: boolean;
}

const EMPTY_COMMIT_DRAFT: CommitDraft = { message: '', stageAll: true };
const EMPTY_CREATE_PR_DRAFT: CreatePrDraft = { body: '', draft: false };

const commitDrafts = new Map<string, CommitDraft>();
const createPrDrafts = new Map<string, CreatePrDraft>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeGitDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function gitDraftBranch(
  env: Pick<GitEnvironment, 'branch' | 'detached' | 'head'> | null | undefined,
): string | null {
  if (!env) return null;
  // Git ref names cannot contain `:`, so detached keys never collide with branches.
  if (env.detached) return `detached:${env.head ?? ''}`;
  return env.branch?.length ? env.branch : null;
}

export function gitDraftKey(cwd: string, branch?: string | null): string {
  const folder = comparablePath(cwd);
  return branch ? `${folder}\0branch:${branch}` : `${folder}\0none`;
}

export function getCommitDraft(key: string): CommitDraft {
  return commitDrafts.get(key) ?? EMPTY_COMMIT_DRAFT;
}

export function setCommitDraft(key: string, patch: Partial<CommitDraft>): void {
  const prev = commitDrafts.get(key) ?? EMPTY_COMMIT_DRAFT;
  const next: CommitDraft = {
    message: patch.message ?? prev.message,
    stageAll: patch.stageAll ?? prev.stageAll,
  };
  if (next.message === prev.message && next.stageAll === prev.stageAll) return;
  if (next.message === '' && next.stageAll) {
    commitDrafts.delete(key);
  } else {
    commitDrafts.set(key, next);
  }
  notify();
}

export function clearCommitDraft(key: string, expectedMessage?: string): void {
  const current = commitDrafts.get(key);
  if (!current) return;
  if (expectedMessage !== undefined && current.message !== expectedMessage) return;
  commitDrafts.delete(key);
  notify();
}

export function getCreatePrDraft(key: string): CreatePrDraft {
  return createPrDrafts.get(key) ?? EMPTY_CREATE_PR_DRAFT;
}

export function setCreatePrDraft(key: string, patch: Partial<CreatePrDraft>): void {
  const prev = createPrDrafts.get(key) ?? EMPTY_CREATE_PR_DRAFT;
  const next: CreatePrDraft = {
    ...prev,
    ...patch,
  };
  if (
    next.title === prev.title &&
    next.body === prev.body &&
    next.base === prev.base &&
    next.draft === prev.draft
  ) {
    return;
  }
  if (next.title === undefined && next.body === '' && next.base === undefined && !next.draft) {
    createPrDrafts.delete(key);
  } else {
    createPrDrafts.set(key, next);
  }
  notify();
}

export function clearCreatePrDraft(key: string, expected?: CreatePrDraft): void {
  if (expected && getCreatePrDraft(key) !== expected) return;
  if (!createPrDrafts.delete(key)) return;
  notify();
}
