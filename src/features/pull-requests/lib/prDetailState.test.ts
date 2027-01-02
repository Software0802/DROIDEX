import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrCheck, PrComment } from '../../../types/vcs';
import { initialPrDetailState, isPrDiffStale, reducePrDetail } from './prDetailState';

const sampleCheck: PrCheck = {
  name: 'ci',
  workflow: null,
  bucket: 'pass',
  state: 'SUCCESS',
  description: '',
  link: null,
  startedAt: null,
  completedAt: null,
};

const sampleComment: PrComment = {
  id: 'c1',
  kind: 'comment',
  author: 'ana',
  body: 'Looks good',
  createdAt: null,
  url: null,
  state: null,
  reactions: [],
};

test('number change drops body, checks, comments, and cached diff', () => {
  const loaded = reducePrDetail(initialPrDetailState, {
    type: 'meta-success',
    generation: 0,
    body: 'Hi',
    commits: [],
    checks: [],
    comments: [],
    checksError: null,
    commentsError: null,
  });
  const next = reducePrDetail(loaded, { type: 'bind', cwd: '/repo', number: 2 });
  assert.equal(next.body, '');
  assert.equal(next.diff, null);
  assert.equal(next.loaded, false);
});

test('a stale generation settlement leaves the bound state untouched', () => {
  const bound = reducePrDetail(initialPrDetailState, { type: 'bind', cwd: '/repo', number: 1 });
  const rebound = reducePrDetail(bound, { type: 'bind', cwd: '/repo', number: 2 });
  const asked = reducePrDetail(rebound, { type: 'diff-request', generation: rebound.generation });
  const loaded = reducePrDetail(asked, {
    type: 'meta-success',
    generation: rebound.generation,
    body: 'PR 2',
    commits: [],
    checks: [sampleCheck],
    comments: [sampleComment],
    checksError: null,
    commentsError: null,
    metaError: null,
  });
  const withDiff = reducePrDetail(loaded, {
    type: 'diff-success',
    generation: rebound.generation,
    diff: 'diff 2',
  });

  assert.equal(
    reducePrDetail(withDiff, {
      type: 'meta-success',
      generation: bound.generation,
      body: 'PR 1',
      commits: [],
      checks: [],
      comments: [],
      checksError: 'stale checks failure',
      commentsError: null,
      metaError: null,
    }),
    withDiff,
  );
  assert.equal(
    reducePrDetail(withDiff, {
      type: 'diff-success',
      generation: bound.generation,
      diff: 'diff 1',
    }),
    withDiff,
  );
  assert.equal(
    reducePrDetail(withDiff, {
      type: 'diff-failure',
      generation: bound.generation,
      message: 'stale diff failure',
    }),
    withDiff,
  );
});

test('diff staleness tracks reviewed head commit across metadata polls and refreshes', () => {
  const shaA = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);

  const bound = reducePrDetail(initialPrDetailState, { type: 'bind', cwd: '/repo', number: 1 });
  const metaA = reducePrDetail(bound, {
    type: 'meta-success',
    generation: bound.generation,
    body: 'PR 1',
    commits: [],
    headSha: shaA,
    checks: [],
    comments: [],
    checksError: null,
    commentsError: null,
  });
  const requested = reducePrDetail(metaA, { type: 'diff-request', generation: bound.generation });
  const diffA = reducePrDetail(requested, {
    type: 'diff-success',
    generation: bound.generation,
    diff: 'diff A',
    headSha: shaA,
  });
  assert.equal(diffA.diffHeadSha, shaA);
  assert.equal(isPrDiffStale(diffA), false);

  // Newer head arrives on metadata poll -> diff is marked stale without dropping it.
  const metaB = reducePrDetail(diffA, {
    type: 'meta-success',
    generation: bound.generation,
    body: 'PR 1',
    commits: [],
    headSha: shaB,
    checks: [],
    comments: [],
    checksError: null,
    commentsError: null,
  });
  assert.equal(metaB.diff, 'diff A');
  assert.equal(metaB.diffHeadSha, shaA);
  assert.equal(metaB.headSha, shaB);
  assert.equal(isPrDiffStale(metaB), true);

  // Failed diff refresh keeps the old reviewed commit and stays stale.
  const failedRefresh = reducePrDetail(metaB, {
    type: 'diff-failure',
    generation: bound.generation,
    message: 'timeout',
  });
  assert.equal(failedRefresh.diffHeadSha, shaA);
  assert.equal(isPrDiffStale(failedRefresh), true);

  // Diff refresh with synced view metadata clears staleness immediately.
  const diffB = reducePrDetail(failedRefresh, {
    type: 'diff-success',
    generation: bound.generation,
    diff: 'diff B',
    headSha: shaB,
    syncHead: true,
  });
  assert.equal(diffB.diffHeadSha, shaB);
  assert.equal(diffB.headSha, shaB);
  assert.equal(isPrDiffStale(diffB), false);

  // Diff refresh where view metadata failed keeps previous diffHeadSha (stays stale).
  const diffWithoutHead = reducePrDetail(metaB, {
    type: 'diff-success',
    generation: bound.generation,
    diff: 'diff maybe B',
    headSha: null,
    syncHead: false,
  });
  assert.equal(diffWithoutHead.diffHeadSha, shaA);
  assert.equal(isPrDiffStale(diffWithoutHead), true);

  // Switching PRs clears stale state.
  const nextPr = reducePrDetail(metaB, { type: 'bind', cwd: '/repo', number: 2 });
  assert.equal(nextPr.headSha, null);
  assert.equal(nextPr.diffHeadSha, null);
  assert.equal(isPrDiffStale(nextPr), false);
});

test('diff loaded before initial metadata adopts initial head commit', () => {
  const shaA = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);

  const bound = reducePrDetail(initialPrDetailState, { type: 'bind', cwd: '/repo', number: 1 });
  const requested = reducePrDetail(bound, { type: 'diff-request', generation: bound.generation });
  const diffFirst = reducePrDetail(requested, {
    type: 'diff-success',
    generation: bound.generation,
    diff: 'diff A',
    headSha: null,
  });
  assert.equal(diffFirst.diffHeadSha, null);
  assert.equal(isPrDiffStale(diffFirst), false);

  const initialMeta = reducePrDetail(diffFirst, {
    type: 'meta-success',
    generation: bound.generation,
    body: 'PR 1',
    commits: [],
    headSha: shaA,
    checks: [],
    comments: [],
    checksError: null,
    commentsError: null,
  });
  assert.equal(initialMeta.diffHeadSha, shaA);
  assert.equal(isPrDiffStale(initialMeta), false);

  const nextMeta = reducePrDetail(initialMeta, {
    type: 'meta-success',
    generation: bound.generation,
    body: 'PR 1',
    commits: [],
    headSha: shaB,
    checks: [],
    comments: [],
    checksError: null,
    commentsError: null,
  });
  assert.equal(isPrDiffStale(nextMeta), true);
});
