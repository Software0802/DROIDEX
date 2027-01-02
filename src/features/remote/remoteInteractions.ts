import type {
  RemoteApprovalEvent,
  RemoteQuestionEvent,
  RemoteInteractionSettlement,
} from '../../../packages/remote/src/computerA4';

export type RemoteInteraction = (RemoteApprovalEvent | RemoteQuestionEvent) & {
  settlement?: RemoteInteractionSettlement;
};
const empty: readonly RemoteInteraction[] = [];
const entries = new Map<string, readonly RemoteInteraction[]>();
const listeners = new Set<() => void>();
type AnswerDraft = Record<number, { selected: string[]; custom: string }>;
const answerDrafts = new Map<string, AnswerDraft>();
const answerKey = (key: string, item: RemoteInteraction) =>
  JSON.stringify([key, item.hostGeneration, item.requestId]);
export const getRemoteAnswerDraft = (key: string, item: RemoteInteraction): AnswerDraft =>
  answerDrafts.get(answerKey(key, item)) ?? {};
export const setRemoteAnswerDraft = (
  key: string,
  item: RemoteInteraction,
  value: AnswerDraft,
): void => {
  answerDrafts.set(answerKey(key, item), value);
};
const notify = () => {
  for (const listener of listeners) listener();
};
export const subscribeRemoteInteractions = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const getRemoteInteractions = (key: string) => entries.get(key) ?? empty;

function isInteraction(value: unknown, session: string): value is RemoteInteraction {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  if (
    item.appSessionId !== session ||
    typeof item.requestId !== 'string' ||
    !item.requestId ||
    typeof item.hostGeneration !== 'string' ||
    !item.hostGeneration ||
    typeof item.expiresAt !== 'number'
  )
    return false;
  if (item.type === 'remote.approval.requested')
    return (
      item.riskTier === 'ordinary' &&
      typeof item.title === 'string' &&
      typeof item.detail === 'string' &&
      Array.isArray(item.allowedDecisions)
    );
  if (item.type === 'remote.question.requested')
    return (
      Array.isArray(item.questions) &&
      item.questions.every(
        (question) =>
          question &&
          typeof question === 'object' &&
          typeof question.index === 'number' &&
          typeof question.question === 'string' &&
          Array.isArray(question.options) &&
          question.options.every(
            (option: unknown) =>
              option &&
              typeof option === 'object' &&
              'label' in option &&
              typeof option.label === 'string',
          ),
      )
    );
  return false;
}
export function replaceRemoteInteractions(
  key: string,
  session: string,
  approvals: unknown[],
  questions: unknown[],
) {
  const next = [...approvals, ...questions].filter((item): item is RemoteInteraction =>
    isInteraction(item, session),
  );
  const preserved = getRemoteInteractions(key).filter(
    (item) =>
      item.type === 'remote.question.requested' &&
      !next.some(
        (pending) =>
          pending.requestId === item.requestId && pending.hostGeneration === item.hostGeneration,
      ) &&
      Object.values(getRemoteAnswerDraft(key, item)).some(
        (answer) => answer.selected.length > 0 || answer.custom.trim(),
      ),
  );
  entries.set(key, [
    ...next,
    ...preserved.map((item) => ({
      ...item,
      settlement: item.settlement ?? {
        appSessionId: session,
        requestId: item.requestId,
        hostGeneration: item.hostGeneration,
        status: 'cancelled' as const,
        settledBy: 'system' as const,
        decision: 'closed',
        settledAt: Date.now(),
      },
    })),
  ]);
  notify();
}
export function applyRemoteInteraction(key: string, session: string, value: unknown): void {
  if (isInteraction(value, session)) {
    const old = getRemoteInteractions(key);
    entries.set(key, [...old.filter((item) => item.requestId !== value.requestId), value]);
    notify();
    return;
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('type' in value) ||
    !('settlement' in value) ||
    (value.type !== 'remote.approval.settled' && value.type !== 'remote.question.settled')
  )
    return;
  const settlement = value.settlement;
  if (
    !settlement ||
    typeof settlement !== 'object' ||
    !('appSessionId' in settlement) ||
    settlement.appSessionId !== session ||
    !('requestId' in settlement) ||
    !('hostGeneration' in settlement) ||
    !('status' in settlement) ||
    !['settled', 'expired', 'replaced', 'cancelled'].includes(String(settlement.status)) ||
    !('settledBy' in settlement) ||
    !['host', 'remote', 'system'].includes(String(settlement.settledBy)) ||
    !('decision' in settlement) ||
    typeof settlement.decision !== 'string' ||
    !('settledAt' in settlement) ||
    typeof settlement.settledAt !== 'number'
  )
    return;
  entries.set(
    key,
    getRemoteInteractions(key).map((item) =>
      item.requestId === settlement.requestId && item.hostGeneration === settlement.hostGeneration
        ? { ...item, settlement: settlement as RemoteInteractionSettlement }
        : item,
    ),
  );
  notify();
}
