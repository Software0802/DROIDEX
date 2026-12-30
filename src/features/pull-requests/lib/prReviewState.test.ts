import assert from 'node:assert/strict';
import test from 'node:test';
import { reducePrReview, type PrReviewAction, type PrReviewSlice } from './prReviewState';

test('a posted comment clears only its own text on the pull request it was posted to', () => {
  const run = (state: PrReviewSlice, ...actions: PrReviewAction[]) =>
    actions.reduce<PrReviewSlice>(reducePrReview, state);
  const written = run(
    { prReviewDrafts: {} },
    { type: 'PR_COMMENT_WRITE', key: 'one', comment: 'Posted' },
    { type: 'PR_COMMENT_WRITE', key: 'two', comment: 'Posted' },
  );
  const posted: PrReviewAction = { type: 'PR_COMMENT_POSTED', key: 'one', comment: 'Posted' };

  assert.deepEqual(Object.keys(run(written, posted).prReviewDrafts), ['two']);
  // Text typed while the post was in flight is the next comment.
  const next = run(written, { type: 'PR_COMMENT_WRITE', key: 'one', comment: 'Next' }, posted);
  assert.equal(next.prReviewDrafts.one?.comment, 'Next');
});
