import assert from 'node:assert/strict';
import test from 'node:test';

import type { PrCheck, PrComment } from '../../../types/vcs';
import { initialPrDetailState } from '../lib/prDetailState';
import { prevForSettledMeta, resolveDiffHeadSha } from './usePullRequestDetail';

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

const loadedState = {
  ...initialPrDetailState,
  loaded: true,
  body: 'Hi',
  checks: [sampleCheck],
  comments: [sampleComment],
  checksError: null,
  commentsError: null,
  metaError: null,
};

test('settled meta from /repo#1 is not kept as the base for /repo#2', () => {
  const liveFromOne = { ...loadedState, cwd: '/repo', number: 1 };
  assert.equal(prevForSettledMeta(liveFromOne, '/repo', 2), initialPrDetailState);
  assert.equal(prevForSettledMeta(liveFromOne, '/repo', 1), liveFromOne);
});

test('diff refresh does not fall back to stale headSha when viewPullRequest fails', () => {
  const shaA = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);
  assert.equal(resolveDiffHeadSha(true, null, shaB), null);
  assert.equal(resolveDiffHeadSha(true, shaB, shaA), shaB);
  assert.equal(resolveDiffHeadSha(false, null, shaA), shaA);
});
