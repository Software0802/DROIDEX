import { z } from 'zod';
import type { SessionSummary } from '@droidex/protocol';

export const LEAD_SEGMENT_COMPACTIONS = 15;
export const LEAD_SEGMENT_AGE = 72 * 60 * 60 * 1000;

export const leadSegmentSchema = z.object({
  appSessionId: z.string(),
  provider: z.string(),
  startedAt: z.number().finite(),
  completions: z.array(z.string()).max(LEAD_SEGMENT_COMPACTIONS),
  attempts: z.number().int().min(0).max(2),
  retryAfterSuccess: z.boolean().optional(),
  emergencyTried: z.boolean().optional(),
  handoffNote: z.string().optional(),
  needsContinuity: z.boolean().optional(),
  tidyFinished: z.boolean().optional(),
  candidate: z.object({ providerSessionId: z.string(), startedAt: z.number().finite() }).optional(),
});

export type LeadSegment = z.infer<typeof leadSegmentSchema>;

export function currentLeadSegment(
  saved: LeadSegment | undefined,
  summary: SessionSummary,
  now: number,
): LeadSegment {
  if (saved?.appSessionId === summary.appSessionId && saved.provider === summary.provider) {
    if (!saved.candidate) return saved;
    const { candidate, ...previous } = saved;
    // History's current binding is the commit record. An unpublished candidate
    // was never allowed to receive a prompt or use Project tools.
    return summary.providerSessionId === candidate.providerSessionId
      ? {
          ...newSegment(summary, candidate.startedAt),
          needsContinuity: true,
          handoffNote: previous.handoffNote,
          emergencyTried: saved.emergencyTried,
        }
      : previous;
  }
  return newSegment(summary, Math.min(summary.createdAt || now, now));
}

function newSegment(summary: SessionSummary, startedAt: number): LeadSegment {
  return {
    appSessionId: summary.appSessionId,
    provider: summary.provider,
    startedAt,
    completions: [],
    attempts: 0,
  };
}

export function leadSegmentDue(segment: LeadSegment, now: number): boolean {
  return (
    segment.attempts < 2 &&
    !segment.retryAfterSuccess &&
    !segment.emergencyTried &&
    (segment.completions.length >= LEAD_SEGMENT_COMPACTIONS ||
      now - segment.startedAt >= LEAD_SEGMENT_AGE)
  );
}
