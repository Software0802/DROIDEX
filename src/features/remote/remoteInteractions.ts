import {
  makeRemoteSessionId,
  type ComputerRemoteHostSessions,
} from '../../../packages/remote/src/computer';
import type {
  ComputerA4ErrorCode,
  RemoteApprovalEvent,
  RemoteInteractionRespondResult,
  RemoteInteractionSettlement,
  RemoteQuestionAnswer,
  RemoteQuestionEvent,
} from '../../../packages/remote/src/computerA4';
import { desktopApi } from '../../lib/desktop';

/** What this computer sent, kept so the receipt can say it. */
export type RemoteReply =
  | { decision: 'allow_once' | 'deny' }
  | { answers: RemoteQuestionAnswer[]; text: string };

export type RemoteInteraction = (RemoteApprovalEvent | RemoteQuestionEvent) & {
  settlement?: RemoteInteractionSettlement;
  /** A reply on its way to the host. */
  sending?: RemoteReply;
  /** The reply the host applied. */
  applied?: RemoteReply;
  /** The host could not confirm the last reply; the request may still be open. */
  failed?: true;
  /** The host says this computer may not decide. */
  denied?: true;
};

const empty: readonly RemoteInteraction[] = [];
// The host run that last let this computer decide in each chat.
const grantedUnder = new Map<string, string>();
const entries = new Map<string, readonly RemoteInteraction[]>();
const listeners = new Set<() => void>();
export type AnswerDraft = Record<number, { selected: string[]; custom: string }>;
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
  return () => {
    listeners.delete(listener);
  };
};
export const getRemoteInteractions = (key: string) => entries.get(key) ?? empty;

export function noteRemoteGrants(hostSessions: readonly ComputerRemoteHostSessions[]): void {
  for (const { hostPin, sessions } of hostSessions) {
    for (const { appSessionId, canDecide, hostGeneration } of sessions) {
      if (canDecide && hostGeneration) {
        grantedUnder.set(makeRemoteSessionId(hostPin, appSessionId), hostGeneration);
      }
    }
  }
}

/** The host restarted since it last allowed this computer, so it has to be allowed again. */
export function restartedSinceGrant(key: string, hostGeneration: string | undefined): boolean {
  const granted = grantedUnder.get(key);
  return granted !== undefined && granted !== hostGeneration;
}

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
        (question: unknown) =>
          question !== null &&
          typeof question === 'object' &&
          'index' in question &&
          typeof question.index === 'number' &&
          'question' in question &&
          typeof question.question === 'string' &&
          'options' in question &&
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

const sameRequest = (a: RemoteInteraction, b: { requestId: string; hostGeneration: string }) =>
  a.requestId === b.requestId && a.hostGeneration === b.hostGeneration;

/** A request the host no longer lists, closed while this computer was not told how. */
function closed(item: RemoteInteraction, status: 'expired' | 'cancelled'): RemoteInteraction {
  return {
    ...item,
    settlement: {
      appSessionId: item.appSessionId,
      requestId: item.requestId,
      hostGeneration: item.hostGeneration,
      status,
      settledBy: 'system',
      decision: status,
      settledAt: status === 'expired' ? item.expiresAt : Date.now(),
    },
  };
}

export function replaceRemoteInteractions(
  key: string,
  session: string,
  approvals: unknown[],
  questions: unknown[],
) {
  const pending = [...approvals, ...questions].filter((item): item is RemoteInteraction =>
    isInteraction(item, session),
  );
  const previous = getRemoteInteractions(key);
  const gone = previous
    .filter((item) => !pending.some((next) => sameRequest(next, item)))
    .map((item) =>
      item.settlement ? item : closed(item, item.expiresAt <= Date.now() ? 'expired' : 'cancelled'),
    );
  entries.set(key, [
    ...gone,
    ...pending.map((item) => ({ ...previous.find((old) => sameRequest(old, item)), ...item })),
  ]);
  notify();
}

function update(
  key: string,
  request: { requestId: string; hostGeneration: string },
  change: (item: RemoteInteraction) => RemoteInteraction,
): void {
  entries.set(
    key,
    getRemoteInteractions(key).map((item) => (sameRequest(item, request) ? change(item) : item)),
  );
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
  const settled = settlement as RemoteInteractionSettlement;
  update(key, settled, (item) => ({ ...item, settlement: settled }));
}

/** Drops receipts once the chat has moved on, keeping what is still open. */
export function clearRemoteReceipts(key: string): void {
  const items = getRemoteInteractions(key);
  const open = items.filter((item) => !item.settlement);
  if (open.length === items.length) return;
  entries.set(key, open);
  notify();
}

interface Refusal {
  refused: ComputerA4ErrorCode;
}

export async function respondToRemoteInteraction(
  key: string,
  hostPin: string,
  item: RemoteInteraction,
  reply: RemoteReply,
): Promise<void> {
  const api = desktopApi();
  const current = getRemoteInteractions(key).find((entry) => sameRequest(entry, item));
  if (!api || !current || current.sending || current.settlement) return;
  update(key, item, (entry) => ({ ...entry, sending: reply, failed: undefined }));
  const target = {
    appSessionId: item.appSessionId,
    interactionRequestId: item.requestId,
    hostGeneration: item.hostGeneration,
  };
  let result: RemoteInteractionRespondResult | Refusal | null = null;
  try {
    result =
      'decision' in reply
        ? await api.respondComputerRemoteApproval(hostPin, {
            ...target,
            decision: reply.decision,
          })
        : await api.respondComputerRemoteQuestion(hostPin, {
            ...target,
            cancelled: false,
            answers: reply.answers,
          });
  } catch {
    // Unknown whether it reached the host: offer it again, which settles only once.
  }
  update(key, item, (entry) => {
    const idle = { ...entry, sending: undefined };
    if (!result) return { ...idle, failed: true };
    if ('refused' in result) {
      if (result.refused === 'decision_authorization_required') return { ...idle, denied: true };
      if (result.refused === 'interaction_expired') return closed(idle, 'expired');
      if (result.refused === 'interaction_replaced' || result.refused === 'interaction_not_found')
        return idle.settlement ? idle : closed(idle, 'cancelled');
      return { ...idle, failed: true };
    }
    return {
      ...idle,
      settlement: result.settlement,
      ...(result.applied ? { applied: reply } : {}),
    };
  });
}
