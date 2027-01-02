import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PR_LIST_ERROR,
  initialPrListState,
  mergePullRequestLists,
  reducePrList,
} from './prListState';
import type { InboxPullRequest } from './prInbox';
import type { PullRequestListResult } from '../../../types/vcs';

function makePr(overrides: Partial<InboxPullRequest> = {}): InboxPullRequest {
  const number = overrides.number ?? 1;
  const repoName = overrides.repoName ?? 'repo';
  return {
    number,
    title: 'A',
    state: 'open',
    url: `https://github.com/acme/${repoName}/pull/${String(number)}`,
    isDraft: false,
    headRefName: 'f',
    baseRefName: 'main',
    mergeable: null,
    reviewDecision: null,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    createdAt: null,
    updatedAt: null,
    author: 'ana',
    reviewRequests: [],
    reviews: [],
    cwd: '/repo',
    repoName,
    ...overrides,
  };
}

const sample: InboxPullRequest = makePr();

function listResult(overrides: Partial<PullRequestListResult> = {}): PullRequestListResult {
  return {
    ok: true,
    viewerLogin: 'ana',
    prs: [],
    ...overrides,
  };
}

test('bind increments generation and drops rows', () => {
  const loaded = reducePrList(initialPrListState, {
    type: 'load-success',
    generation: 0,
    prs: [sample],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
  });
  const bound = reducePrList(loaded, { type: 'bind' });
  assert.equal(bound.prs.length, 0);
  assert.equal(bound.generation, 1);
  assert.equal(bound.loaded, false);
});

test('a stale result is ignored and the current result ends loading', () => {
  const start = reducePrList(initialPrListState, { type: 'load-start', generation: 1 });
  const stale = reducePrList(start, {
    type: 'load-success',
    generation: 0,
    prs: [sample],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
  });
  assert.equal(stale, start);
  const ok = reducePrList(start, {
    type: 'load-success',
    generation: 1,
    prs: [sample],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
  });
  assert.equal(ok.loading, false);
  assert.equal(ok.loaded, true);
  assert.deepEqual(ok.prs, [sample]);
});

test('a global GitHub CLI failure stays a full inbox error when nothing loaded', () => {
  const merged = mergePullRequestLists([
    {
      cwd: '/repos/app',
      result: listResult({
        ok: false,
        reason: 'gh_unavailable',
        message: 'GitHub CLI was not found.',
        viewerLogin: null,
      }),
    },
  ]);
  assert.equal(merged.prs.length, 0);
  assert.equal(merged.error, 'GitHub CLI was not found.');
  assert.equal(merged.repoErrors.length, 0);
});

test('a failed repo refresh keeps previous rows for that repo and tracks its error', () => {
  const repoAPr = makePr({ cwd: '/repos/a', repoName: 'a', number: 1, title: 'Old A' });
  const repoBPr = makePr({ cwd: '/repos/b', repoName: 'b', number: 2, title: 'Keep B' });
  const repoAPrUpdated = makePr({ cwd: '/repos/a', repoName: 'a', number: 3, title: 'New A' });
  const initial = reducePrList(initialPrListState, {
    type: 'load-success',
    generation: 0,
    prs: [repoAPr, repoBPr],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
    cwds: ['/repos/a', '/repos/b'],
  });

  const refreshed = reducePrList(initial, {
    type: 'load-success',
    generation: 0,
    prs: [repoAPrUpdated],
    viewerLogin: null,
    repoErrors: [{ cwd: '/repos/b', repoName: 'b', message: 'Timed out', reason: 'error' }],
    error: null,
    cwds: ['/repos/a', '/repos/b'],
  });

  assert.deepEqual(refreshed.prs, [repoAPrUpdated, repoBPr]);
  assert.equal(refreshed.viewerLogin, 'ana');
  assert.deepEqual(refreshed.repoErrors, [
    { cwd: '/repos/b', repoName: 'b', message: 'Timed out', reason: 'error' },
  ]);
});

test('a global refresh failure preserves previous rows and viewerLogin', () => {
  const repoAPr = makePr({ cwd: '/repos/a', repoName: 'a', number: 1 });
  const initial = reducePrList(initialPrListState, {
    type: 'load-success',
    generation: 0,
    prs: [repoAPr],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
    cwds: ['/repos/a'],
  });

  const failed = reducePrList(initial, {
    type: 'load-success',
    generation: 0,
    prs: [],
    viewerLogin: null,
    repoErrors: [],
    error: DEFAULT_PR_LIST_ERROR,
    cwds: ['/repos/a'],
  });

  assert.deepEqual(failed.prs, [repoAPr]);
  assert.equal(failed.viewerLogin, 'ana');
  assert.equal(failed.error, DEFAULT_PR_LIST_ERROR);
});

test('removed repositories drop their rows and errors on bind and load-success', () => {
  const repoAPr = makePr({ cwd: '/repos/a', repoName: 'a', number: 1 });
  const repoBPr = makePr({ cwd: '/repos/b', repoName: 'b', number: 2 });
  const loaded = reducePrList(initialPrListState, {
    type: 'load-success',
    generation: 0,
    prs: [repoAPr, repoBPr],
    viewerLogin: 'ana',
    repoErrors: [{ cwd: '/repos/b', repoName: 'b', message: 'Failed', reason: 'error' }],
    error: null,
    cwds: ['/repos/a', '/repos/b'],
  });

  const rebound = reducePrList(loaded, { type: 'bind', cwds: ['/repos/a'] });
  assert.deepEqual(rebound.prs, [repoAPr]);
  assert.deepEqual(rebound.repoErrors, []);
  assert.equal(rebound.viewerLogin, 'ana');
  assert.equal(rebound.loaded, false);

  const narrowed = reducePrList(loaded, {
    type: 'load-success',
    generation: 0,
    prs: [],
    viewerLogin: null,
    repoErrors: [{ cwd: '/repos/b', repoName: 'b', message: 'Failed', reason: 'error' }],
    error: DEFAULT_PR_LIST_ERROR,
    cwds: ['/repos/a'],
  });
  assert.deepEqual(narrowed.prs, [repoAPr]);
  assert.deepEqual(narrowed.repoErrors, []);
});

test('a subsequent successful refresh replaces preserved rows and clears errors', () => {
  const oldB = makePr({ cwd: '/repos/b', repoName: 'b', number: 2 });
  const newB = makePr({ cwd: '/repos/b', repoName: 'b', number: 5, title: 'Updated' });
  const loaded = reducePrList(initialPrListState, {
    type: 'load-success',
    generation: 0,
    prs: [oldB],
    viewerLogin: 'ana',
    repoErrors: [{ cwd: '/repos/b', repoName: 'b', message: 'Failed', reason: 'error' }],
    error: null,
    cwds: ['/repos/b'],
  });

  const replaced = reducePrList(loaded, {
    type: 'load-success',
    generation: 0,
    prs: [newB],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
    cwds: ['/repos/b'],
  });
  assert.deepEqual(replaced.prs, [newB]);
  assert.deepEqual(replaced.repoErrors, []);
  assert.equal(replaced.error, null);

  const emptied = reducePrList(replaced, {
    type: 'load-success',
    generation: 0,
    prs: [],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
    cwds: ['/repos/b'],
  });
  assert.deepEqual(emptied.prs, []);
  assert.equal(emptied.error, null);
});

test('empty, whitespace, and missing error messages fall back to default copy', () => {
  for (const message of ['', '   \n\t  ', undefined]) {
    const repoMerged = mergePullRequestLists([
      {
        cwd: '/repos/app',
        result: listResult({ ok: false, reason: 'error', message, viewerLogin: null }),
      },
    ]);
    assert.equal(repoMerged.repoErrors[0]?.message, DEFAULT_PR_LIST_ERROR);

    const globalMerged = mergePullRequestLists([
      {
        cwd: '/repos/app',
        result: listResult({ ok: false, reason: 'gh_unavailable', message, viewerLogin: null }),
      },
    ]);
    assert.equal(globalMerged.error, DEFAULT_PR_LIST_ERROR);
  }
});

test('a stale failure from an earlier generation is ignored', () => {
  const start = reducePrList(initialPrListState, { type: 'load-start', generation: 2 });
  const loaded = reducePrList(start, {
    type: 'load-success',
    generation: 2,
    prs: [sample],
    viewerLogin: 'ana',
    repoErrors: [],
    error: null,
    cwds: ['/repo'],
  });
  const staleFailure = reducePrList(loaded, {
    type: 'load-success',
    generation: 1,
    prs: [],
    viewerLogin: null,
    repoErrors: [{ cwd: '/repo', repoName: 'repo', message: 'Stale error', reason: 'error' }],
    error: DEFAULT_PR_LIST_ERROR,
    cwds: ['/repo'],
  });
  assert.equal(staleFailure, loaded);
});
