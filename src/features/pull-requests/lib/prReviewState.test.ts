import assert from 'node:assert/strict';
import test from 'node:test';
import { reducePrReview } from './prReviewState';
import { validateAnnotation } from './prAnnotationValidation';
import type { PrLineAnnotation } from './prAnnotations';

const note: PrLineAnnotation = {
  id: 'old',
  path: 'file',
  side: 'new',
  line: 1,
  code: 'a',
  body: 'old',
};

test('undo restores cleared notes without overwriting a newer note or the review comment', () => {
  const current = { ...note, id: 'new', body: 'new' };
  const state = {
    prReviewDrafts: { key: { comment: 'comment', annotations: [current], viewedFiles: [] } },
  };
  const kept = reducePrReview(state, {
    type: 'PR_REVIEW_NOTE_ADD',
    key: 'key',
    annotation: note,
    preserveExisting: true,
  });
  const result = reducePrReview(kept, {
    type: 'PR_REVIEW_NOTE_ADD',
    key: 'key',
    annotation: { ...note, line: 2 },
    preserveExisting: true,
  });
  assert.deepEqual(
    result.prReviewDrafts.key.annotations.map((item) => item.body),
    ['new', 'old'],
  );
  assert.equal(result.prReviewDrafts.key.comment, 'comment');
});

test('a full review can still edit an existing line', () => {
  const annotations = Array.from({ length: 100 }, (_, index) => ({
    ...note,
    id: String(index),
    line: index + 1,
  }));
  const draft = { comment: '', annotations, viewedFiles: [] };
  assert.equal(
    validateAnnotation(draft, { path: 'file', side: 'new', line: 1, body: 'edited' }),
    null,
  );
  assert.equal(
    validateAnnotation(draft, { path: 'file', side: 'new', line: 101, body: 'new' })?.kind,
    'limit-reached',
  );
});
