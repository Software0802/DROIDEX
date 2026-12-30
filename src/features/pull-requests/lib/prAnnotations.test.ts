import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ANNOTATION_BODY_MAX,
  ANNOTATION_LIMIT,
  addAnnotation,
  emptyPrReviewDraft,
  updateAnnotationBody,
  type PrReviewDraft,
} from './prAnnotations';
import { formatAnnotationValidationError, validateAnnotation } from './prAnnotationValidation';

function fillDraft(count: number): PrReviewDraft {
  let draft = emptyPrReviewDraft;
  for (let line = 1; line <= count; line += 1) {
    draft = addAnnotation(draft, {
      path: 'src/app.ts',
      side: 'new',
      line,
      code: `const line${String(line)} = ${String(line)};`,
      body: `Note ${String(line)}`,
    });
  }
  return draft;
}

test('validateAnnotation accepts trimmed text up to the character limit and rejects longer notes', () => {
  const maxBody = `  ${'a'.repeat(ANNOTATION_BODY_MAX)}  `;
  assert.equal(
    validateAnnotation(emptyPrReviewDraft, {
      path: 'src/app.ts',
      side: 'new',
      line: 1,
      body: maxBody,
    }),
    null,
  );

  const tooLongBody = `  ${'a'.repeat(ANNOTATION_BODY_MAX + 1)}  `;
  const error = validateAnnotation(emptyPrReviewDraft, {
    path: 'src/app.ts',
    side: 'new',
    line: 1,
    body: tooLongBody,
  });
  assert.deepEqual(error, {
    kind: 'too-long',
    length: ANNOTATION_BODY_MAX + 1,
    max: ANNOTATION_BODY_MAX,
  });
  const message = formatAnnotationValidationError(error);
  assert.ok(message);
  assert.match(message, /4,000/);
  assert.match(message, /4,001/);
  assert.doesNotMatch(message, /!|please/i);

  const unchanged = addAnnotation(emptyPrReviewDraft, {
    path: 'src/app.ts',
    side: 'new',
    line: 1,
    code: 'const x = 1;',
    body: tooLongBody,
  });
  assert.equal(unchanged, emptyPrReviewDraft);
});

test('100-note limit blocks new notes but still allows editing existing or same-line notes', () => {
  const full = fillDraft(ANNOTATION_LIMIT);
  assert.equal(full.annotations.length, ANNOTATION_LIMIT);

  const blocked = validateAnnotation(full, {
    path: 'src/app.ts',
    side: 'new',
    line: ANNOTATION_LIMIT + 1,
    body: 'One too many',
  });
  assert.deepEqual(blocked, { kind: 'limit-reached', limit: ANNOTATION_LIMIT });
  const message = formatAnnotationValidationError(blocked);
  assert.ok(message);
  assert.match(message, /100/);
  assert.doesNotMatch(message, /!|please/i);

  assert.equal(
    addAnnotation(full, {
      path: 'src/app.ts',
      side: 'new',
      line: ANNOTATION_LIMIT + 1,
      code: 'const extra = 1;',
      body: 'One too many',
    }),
    full,
  );

  // Updating by existing annotation id succeeds at the 100-note cap.
  const first = full.annotations[0];
  assert.equal(
    validateAnnotation(full, {
      path: first.path,
      side: first.side,
      line: first.line,
      body: 'Edited note 1',
      annotationId: first.id,
    }),
    null,
  );
  const updatedById = updateAnnotationBody(full, first.id, 'Edited note 1');
  assert.equal(updatedById.annotations.length, ANNOTATION_LIMIT);
  assert.equal(updatedById.annotations[0].body, 'Edited note 1');

  // Re-annotating a line that already has a note replaces it in place at the 100-note cap.
  assert.equal(
    validateAnnotation(full, {
      path: first.path,
      side: first.side,
      line: first.line,
      body: 'Replaced in place',
    }),
    null,
  );
  const updatedByLine = addAnnotation(full, {
    path: first.path,
    side: first.side,
    line: first.line,
    code: first.code,
    body: 'Replaced in place',
  });
  assert.equal(updatedByLine.annotations.length, ANNOTATION_LIMIT);
  assert.equal(updatedByLine.annotations[0].body, 'Replaced in place');
});

test('editing an existing note at the 100-note cap still enforces the 4,000-character limit', () => {
  const full = fillDraft(ANNOTATION_LIMIT);
  const first = full.annotations[0];
  const over = 'x'.repeat(ANNOTATION_BODY_MAX + 5);

  assert.deepEqual(
    validateAnnotation(full, {
      path: first.path,
      side: first.side,
      line: first.line,
      body: over,
      annotationId: first.id,
    }),
    { kind: 'too-long', length: ANNOTATION_BODY_MAX + 5, max: ANNOTATION_BODY_MAX },
  );
  assert.equal(updateAnnotationBody(full, first.id, over), full);
});

test('empty and whitespace-only bodies are treated as empty without a validation banner', () => {
  const error = validateAnnotation(emptyPrReviewDraft, {
    path: 'src/app.ts',
    side: 'new',
    line: 2,
    body: '   \n\t  ',
  });
  assert.deepEqual(error, { kind: 'empty' });
  assert.equal(formatAnnotationValidationError(error), null);
});
