import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { parseRemoteSessionId } from '../../../packages/remote/src/computer';
import type { RemoteQuestionAnswer } from '../../../packages/remote/src/computerA4';
import { Approval, CommandBlock } from '../../components/Approval';
import { ShieldCheck, X } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { ChoiceRow } from '../../components/ui/Choice';
import { Input } from '../../components/ui/Field';
import { desktopApi } from '../../lib/desktop';
import {
  applyRemoteInteraction,
  getRemoteAnswerDraft,
  setRemoteAnswerDraft,
  getRemoteInteractions,
  subscribeRemoteInteractions,
  type RemoteInteraction,
} from './remoteInteractions';

export function RemoteInteractionCards({
  scopedId,
  online,
  hostName,
}: {
  scopedId: string;
  online: boolean;
  hostName?: string;
}) {
  const interactions = useSyncExternalStore(
    subscribeRemoteInteractions,
    () => getRemoteInteractions(scopedId),
    () => getRemoteInteractions(scopedId),
  );
  const parsed = parseRemoteSessionId(scopedId);
  if (!parsed) return null;
  return (
    <>
      {interactions.map((item) => (
        <Interaction
          key={`${item.hostGeneration}:${item.requestId}`}
          item={item}
          scopedId={scopedId}
          hostPin={parsed.hostPin}
          online={online}
          hostName={hostName}
        />
      ))}
    </>
  );
}

function Interaction({
  item,
  scopedId,
  hostPin,
  online,
  hostName,
}: {
  item: RemoteInteraction;
  scopedId: string;
  hostPin: string;
  online: boolean;
  hostName?: string;
}) {
  const [busy, setBusy] = useState<'allow_once' | 'deny' | 'answer' | null>(null);
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const [ownStatus, setOwnStatus] = useState('');
  const [customOpen, setCustomOpen] = useState<Record<number, boolean>>({});
  const [answers, setAnswersState] = useState(() => getRemoteAnswerDraft(scopedId, item));
  const setAnswers = (update: (old: typeof answers) => typeof answers) =>
    setAnswersState((old) => {
      const next = update(old);
      setRemoteAnswerDraft(scopedId, item, next);
      return next;
    });
  const api = desktopApi();
  useEffect(() => {
    const delay = Math.max(0, Math.min(item.expiresAt - Date.now(), 2_147_483_647));
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [item.expiresAt]);
  const expired = now >= item.expiresAt;
  const closed = Boolean(item.settlement) || expired;
  async function submit(decision: 'allow_once' | 'deny' | 'answer') {
    if (!api || inFlight.current || busy || !online || closed || Date.now() >= item.expiresAt)
      return;
    inFlight.current = true;
    setBusy(decision);
    setError('');
    try {
      const base = {
        appSessionId: item.appSessionId,
        interactionRequestId: item.requestId,
        hostGeneration: item.hostGeneration,
      };
      let result;
      if (item.type === 'remote.approval.requested' && decision !== 'answer')
        result = await api.respondComputerRemoteApproval(hostPin, { ...base, decision });
      else if (item.type === 'remote.question.requested' && decision === 'answer') {
        const values: RemoteQuestionAnswer[] = item.questions.map((question) => ({
          index: question.index,
          selected: answers[question.index]?.selected ?? [],
          ...(answers[question.index]?.custom.trim()
            ? { custom: answers[question.index].custom }
            : {}),
        }));
        result = await api.respondComputerRemoteQuestion(hostPin, {
          ...base,
          cancelled: false,
          answers: values,
        });
      } else return;
      if ('authorizationRequired' in result) {
        setError(
          'On Windows, open Remote settings and enable Approve requests for this Mac and workspace.',
        );
        return;
      }
      setOwnStatus(
        result.alreadySettled
          ? 'Handled on another computer'
          : decision === 'allow_once'
            ? 'Approved once'
            : decision === 'deny'
              ? 'Denied'
              : 'Answer sent',
      );
      applyRemoteInteraction(scopedId, item.appSessionId, {
        type:
          item.type === 'remote.approval.requested'
            ? 'remote.approval.settled'
            : 'remote.question.settled',
        settlement: result.settlement,
      });
    } catch {
      setError(
        'The result could not be confirmed. Reconnect and check this request before trying again.',
      );
    } finally {
      setBusy(null);
      inFlight.current = false;
    }
  }
  const status =
    ownStatus ||
    (item.settlement
      ? item.settlement.settledBy === 'host'
        ? 'Handled on Windows'
        : item.settlement.status === 'settled'
          ? item.settlement.decision === 'deny'
            ? 'Denied'
            : 'Handled on another computer'
          : 'Request closed'
      : expired
        ? 'Request expired'
        : '');
  if (item.type === 'remote.approval.requested')
    return (
      <div className="rounded-lg bg-surface">
        <Approval
          asks={item.title || 'Tool request'}
          why={hostName ? `${hostName} · Windows` : 'Windows'}
        >
          {status && (
            <p role="status" className="text-body text-muted">
              {status}
            </p>
          )}
          {item.detail && (
            <details>
              <summary className="cursor-pointer text-caption text-muted">Request details</summary>
              <CommandBlock label="Request">{item.detail}</CommandBlock>
            </details>
          )}
          {!status && (
            <div className="flex justify-end gap-2">
              {item.allowedDecisions.includes('deny') && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={X}
                  disabled={Boolean(busy) || !online}
                  loading={busy === 'deny'}
                  onClick={() => {
                    void submit('deny');
                  }}
                >
                  Deny
                </Button>
              )}
              {item.allowedDecisions.includes('allow_once') && (
                <Button
                  size="sm"
                  variant="success"
                  icon={ShieldCheck}
                  loading={busy === 'allow_once'}
                  disabled={Boolean(busy) || !online}
                  onClick={() => {
                    void submit('allow_once');
                  }}
                >
                  Approve once
                </Button>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
        </Approval>
      </div>
    );
  return (
    <div className="rounded-lg bg-surface">
      <Approval
        asks="Answer a question on Windows"
        why={hostName ? `${hostName} · Windows` : 'Windows'}
      >
        {item.questions.map((question) => (
          <div key={question.index} className="flex flex-col gap-2">
            <p className="text-body">{question.question}</p>
            {question.options.map((option) => (
              <ChoiceRow
                key={option.label}
                label={option.label}
                description={option.description}
                disabled={closed || Boolean(busy)}
                picked={answers[question.index]?.selected.includes(option.label) ?? false}
                onClick={() =>
                  setAnswers((previous) => {
                    const current = previous[question.index] ?? { selected: [], custom: '' };
                    const selected = question.multiSelect
                      ? current.selected.includes(option.label)
                        ? current.selected.filter((value) => value !== option.label)
                        : [...current.selected, option.label]
                      : [option.label];
                    return { ...previous, [question.index]: { ...current, selected } };
                  })
                }
              />
            ))}
            <ChoiceRow
              label="Other"
              description="Write a different answer"
              disabled={closed || Boolean(busy)}
              picked={Boolean(customOpen[question.index] || answers[question.index]?.custom)}
              onClick={() => setCustomOpen((previous) => ({ ...previous, [question.index]: true }))}
            />
            {(customOpen[question.index] || answers[question.index]?.custom) && (
              <Input
                aria-label={`Your answer to ${question.question}`}
                value={answers[question.index]?.custom ?? ''}
                disabled={closed || Boolean(busy)}
                onChange={(event) =>
                  setAnswers((previous) => ({
                    ...previous,
                    [question.index]: {
                      selected: previous[question.index]?.selected ?? [],
                      custom: event.target.value,
                    },
                  }))
                }
              />
            )}
          </div>
        ))}
        {status ? (
          <p role="status" className="text-body text-muted">
            {status}
          </p>
        ) : (
          <Button
            variant="primary"
            disabled={!online || Boolean(busy)}
            loading={busy === 'answer'}
            onClick={() => {
              void submit('answer');
            }}
          >
            Send answer
          </Button>
        )}
        {error && (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        )}
      </Approval>
    </div>
  );
}
