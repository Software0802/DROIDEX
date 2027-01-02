import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrLineAnnotation } from './prAnnotations';
import { prReviewKey, reducePrReview, type PrReviewSlice } from './prReviewState';

function note(
  id: string,
  path: string,
  side: 'old' | 'new',
  line: number,
  body: string,
): PrLineAnnotation {
  return { id, path, side, line, code: `code ${String(line)}`, body };
}

function emptyState(): PrReviewSlice {
  return { prReviewDrafts: {} };
}

test('clearing notes drops only annotations and restoring brings them back', () => {
  const key = prReviewKey('/repo', 12);
  const original = [note('n1', 'a.ts', 'new', 10, 'First'), note('n2', 'b.ts', 'old', 4, 'Second')];
  const initial: PrReviewSlice = {
    prReviewDrafts: { [key]: { annotations: original, viewedFiles: ['a.ts'] } },
  };

  const cleared = reducePrReview(initial, { type: 'PR_REVIEW_NOTES_CLEAR', key });
  assert.deepEqual(cleared.prReviewDrafts[key], { annotations: [], viewedFiles: ['a.ts'] });

  const restored = reducePrReview(cleared, {
    type: 'PR_REVIEW_NOTES_RESTORE',
    key,
    annotations: original,
  });
  assert.deepEqual(restored.prReviewDrafts[key], { annotations: original, viewedFiles: ['a.ts'] });
});

test('restoring into an empty cleared draft recreates the entry', () => {
  const key = prReviewKey('/repo', 12);
  const original = [note('n1', 'a.ts', 'new', 3, 'Remember this')];
  const initial: PrReviewSlice = {
    prReviewDrafts: { [key]: { annotations: original, viewedFiles: [] } },
  };

  const cleared = reducePrReview(initial, { type: 'PR_REVIEW_NOTES_CLEAR', key });
  assert.equal(key in cleared.prReviewDrafts, false);

  const restored = reducePrReview(cleared, {
    type: 'PR_REVIEW_NOTES_RESTORE',
    key,
    annotations: original,
  });
  assert.deepEqual(restored.prReviewDrafts[key], { annotations: original, viewedFiles: [] });
});

test('restoring preserves new notes added after clear and skips same-line conflicts', () => {
  const key = prReviewKey('/repo', 12);
  const clearedSnapshot = [
    note('n1', 'a.ts', 'new', 10, 'Old note on line 10'),
    note('n2', 'a.ts', 'new', 20, 'Old note on line 20'),
  ];
  const addedSameLine = note('n3', 'a.ts', 'new', 10, 'New note on line 10');
  const addedOtherLine = note('n4', 'c.ts', 'new', 5, 'New note on line 5');

  const afterNewNotes: PrReviewSlice = {
    prReviewDrafts: {
      [key]: { annotations: [addedSameLine, addedOtherLine], viewedFiles: [] },
    },
  };

  const restored = reducePrReview(afterNewNotes, {
    type: 'PR_REVIEW_NOTES_RESTORE',
    key,
    annotations: clearedSnapshot,
  });
  assert.deepEqual(restored.prReviewDrafts[key]?.annotations, [
    clearedSnapshot[1],
    addedSameLine,
    addedOtherLine,
  ]);
});

test('restoring twice is idempotent and does not duplicate IDs or anchors', () => {
  const key = prReviewKey('/repo', 12);
  const snapshot = [
    note('n1', 'a.ts', 'new', 10, 'First'),
    note('n1', 'a.ts', 'new', 11, 'Duplicate id'),
    note('n2', 'a.ts', 'new', 10, 'Duplicate anchor'),
  ];

  const once = reducePrReview(emptyState(), {
    type: 'PR_REVIEW_NOTES_RESTORE',
    key,
    annotations: snapshot,
  });
  assert.deepEqual(once.prReviewDrafts[key]?.annotations, [snapshot[0]]);

  const twice = reducePrReview(once, {
    type: 'PR_REVIEW_NOTES_RESTORE',
    key,
    annotations: snapshot,
  });
  assert.equal(twice, once);
});

test('restoring is scoped strictly to the target PR key', () => {
  const prOneKey = prReviewKey('/repo', 1);
  const prTwoKey = prReviewKey('/repo', 2);
  const prOneNotes = [note('n1', 'a.ts', 'new', 1, 'PR 1 note')];
  const prTwoNotes = [note('n2', 'b.ts', 'new', 2, 'PR 2 note')];

  const state: PrReviewSlice = {
    prReviewDrafts: {
      [prTwoKey]: { annotations: prTwoNotes, viewedFiles: [] },
    },
  };

  const restored = reducePrReview(state, {
    type: 'PR_REVIEW_NOTES_RESTORE',
    key: prOneKey,
    annotations: prOneNotes,
  });
  assert.deepEqual(restored.prReviewDrafts[prOneKey]?.annotations, prOneNotes);
  assert.deepEqual(restored.prReviewDrafts[prTwoKey]?.annotations, prTwoNotes);
});

test('restoring an empty snapshot is a no-op', () => {
  const state = emptyState();
  const next = reducePrReview(state, {
    type: 'PR_REVIEW_NOTES_RESTORE',
    key: prReviewKey('/repo', 1),
    annotations: [],
  });
  assert.equal(next, state);
});
