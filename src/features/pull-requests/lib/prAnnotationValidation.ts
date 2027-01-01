import type { DiffLineSide } from '../../../lib/unifiedDiff';
import {
  ANNOTATION_BODY_MAX,
  ANNOTATION_LIMIT,
  findAnnotationAtLine,
  type PrReviewDraft,
} from './prAnnotations';

export type PrAnnotationValidationError =
  | { kind: 'empty' }
  | { kind: 'invalid-target' }
  | { kind: 'too-long'; length: number; max: number }
  | { kind: 'limit-reached'; limit: number };

export function validateAnnotation(
  draft: PrReviewDraft,
  input: {
    path: string;
    side: DiffLineSide;
    line: number;
    body: string;
    annotationId?: string | null;
  },
): PrAnnotationValidationError | null {
  const body = input.body.trim();
  if (!body) return { kind: 'empty' };
  if (input.line < 1 || !input.path) return { kind: 'invalid-target' };
  const existingById =
    input.annotationId != null && draft.annotations.some((item) => item.id === input.annotationId);
  const existingAtLine =
    existingById ||
    findAnnotationAtLine(draft.annotations, input.path, input.side, input.line) !== undefined;
  if (!existingAtLine && draft.annotations.length >= ANNOTATION_LIMIT) {
    return { kind: 'limit-reached', limit: ANNOTATION_LIMIT };
  }
  if (body.length > ANNOTATION_BODY_MAX) {
    return { kind: 'too-long', length: body.length, max: ANNOTATION_BODY_MAX };
  }
  return null;
}

export function formatAnnotationValidationError(error: PrAnnotationValidationError): string | null {
  switch (error.kind) {
    case 'too-long':
      return `Notes can be up to ${error.max.toLocaleString('en-US')} characters (${error.length.toLocaleString('en-US')} / ${error.max.toLocaleString('en-US')}). Shorten this note to save it.`;
    case 'limit-reached':
      return `This pull request already has ${String(error.limit)} notes. Delete a note or send them to Droid before adding another.`;
    case 'empty':
    case 'invalid-target':
      return null;
  }
}
