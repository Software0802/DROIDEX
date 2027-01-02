import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import {
  Check,
  CircleInfo,
  Clock,
  FileText,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
  type IconComponent,
  Monitor,
} from '@droidex/icons';
import { DockedCard } from '../../components/DockedCard';
import { PickedMark } from '../../components/ui/PickedMark';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { StatusText } from '../../components/ui/StatusText';
import { useStoreSelector } from '../../hooks/useStore';
import { repositoryRootCwd, workspaceName } from '../../lib/workspaces';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import RemoteConnectionBand from './RemoteConnectionBand';
import {
  getRemoteAnswerDraft,
  getRemoteInteractions,
  respondToRemoteInteraction,
  restartedSinceGrant,
  setRemoteAnswerDraft,
  subscribeRemoteInteractions,
  type AnswerDraft,
  type RemoteInteraction,
} from './remoteInteractions';
import type { RemoteSessionMeta } from './remoteSessions';

interface Chat {
  key: string;
  meta: RemoteSessionMeta;
  cwd: string;
  project: string;
  provider: string;
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** Renders again once the next open request runs out. */
function useExpiry(items: readonly RemoteInteraction[]) {
  const [, setTick] = useState(0);
  const next = Math.min(
    ...items
      .filter((item) => !item.settlement && item.expiresAt > Date.now())
      .map((item) => item.expiresAt),
  );
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => {
      setTick((tick) => tick + 1);
    }, next - Date.now());
    return () => {
      window.clearTimeout(timer);
    };
  }, [next]);
}

export default function RemoteInteractions({ appSessionId }: { appSessionId: string }) {
  return (
    <>
      <RemoteConnectionBand appSessionId={appSessionId} />
      <RemoteRequests appSessionId={appSessionId} />
    </>
  );
}

/**
 * What a chat on another computer is asking: approvals and questions this Mac may
 * answer, what became of them, and what only that computer can do.
 */
function RemoteRequests({ appSessionId }: { appSessionId: string }) {
  const meta = useStoreSelector((current) => current.remoteSessions[appSessionId]);
  const session = useStoreSelector((current) => current.sessions[appSessionId]);
  const items = useSyncExternalStore(subscribeRemoteInteractions, () =>
    getRemoteInteractions(appSessionId),
  );
  useExpiry(items);
  if (!meta) return null;
  const chat: Chat = {
    key: appSessionId,
    meta,
    cwd: session.cwd,
    project: workspaceName(repositoryRootCwd(session.cwd) ?? session.cwd),
    provider: PROVIDER_LABELS[session.provider],
  };
  const open = items.filter((item) => !item.settlement);
  // A receipt holds the place until something newer is asked.
  const shown = open.length
    ? open.slice(0, 1)
    : meta.awaitingHostApproval
      ? []
      : items
          .filter((item) => item.settlement)
          .sort((a, b) => (b.settlement?.settledAt ?? 0) - (a.settlement?.settledAt ?? 0))
          .slice(0, 1);
  return (
    <AnimatePresence>
      {meta.awaitingHostApproval && (
        <DockedCard key="host">
          <HostOnlyCard chat={chat} />
        </DockedCard>
      )}
      {shown.map((item) => (
        <DockedCard key={`${item.hostGeneration}:${item.requestId}`}>
          {item.type === 'remote.approval.requested' ? (
            <ApprovalCard chat={chat} item={item} />
          ) : (
            <QuestionCard chat={chat} item={item} />
          )}
        </DockedCard>
      ))}
    </AnimatePresence>
  );
}

function HostLine({ chat }: { chat: Chat }) {
  return (
    <p className="flex items-start gap-2 text-caption text-muted">
      <Monitor className="mt-0.5 size-icon-sm shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        {chat.meta.hostName} · {chat.project} · {chat.provider}
      </span>
    </p>
  );
}

interface Outcome {
  icon: IconComponent;
  title: string;
  detail: string;
  warning?: true;
  path?: string;
}

function accessOutcome(chat: Chat): Outcome {
  const { hostName, hostGeneration } = chat.meta;
  const path = `Settings → Remote → this Mac → Workspace access → ${chat.project}`;
  return restartedSinceGrant(chat.key, hostGeneration)
    ? {
        icon: RotateCcw,
        title: 'Turn on approval access again',
        detail: `${hostName} restarted. On Windows, turn on Approve requests again, then review any new request in this session.`,
        warning: true,
        path,
      }
    : {
        icon: Lock,
        title: 'Approval access required',
        detail: `On ${hostName}, turn on Approve requests for this Mac and workspace.`,
        warning: true,
        path,
      };
}

/** How a request ended, or null while it can still be answered here. */
function settledOutcome(chat: Chat, item: RemoteInteraction): Outcome | null {
  const { hostName } = chat.meta;
  const approval = item.type === 'remote.approval.requested';
  const { settlement, applied } = item;
  const expired = settlement?.status === 'expired' || (!settlement && item.expiresAt <= Date.now());
  if (expired)
    return {
      icon: Clock,
      title: 'Request expired',
      detail: `This request closed at ${clock(item.expiresAt)}. Ask ${chat.provider} to ${approval ? 'request approval' : 'ask'} again.`,
      warning: true,
    };
  if (!settlement) return null;
  if (applied && 'decision' in applied) {
    const by = `${settlement.actorName ?? 'This Mac'} · ${clock(settlement.settledAt)}.`;
    const what = approval && item.kind === 'edit' ? 'edit' : 'request';
    return applied.decision === 'allow_once'
      ? {
          icon: Check,
          title: 'Approved once',
          detail: `${by} ${chat.provider} can ${what === 'edit' ? 'apply this edit' : 'continue'} on ${hostName}.`,
        }
      : { icon: X, title: 'Denied', detail: `${by} ${chat.provider} skipped the ${what}.` };
  }
  // A question answered on the host reads as closed there: the answer was never this Mac's.
  if (settlement.status !== 'settled' || (!approval && settlement.settledBy === 'host'))
    return {
      icon: Clock,
      title: approval ? 'Request closed' : 'Question closed on Windows',
      detail: approval ? `This request is no longer open on ${hostName}.` : '',
      warning: true,
    };
  // The host says only that it was handled, so no decision is guessed.
  const where =
    settlement.settledBy === 'host' ? hostName : (settlement.actorName ?? 'another computer');
  return {
    icon: Check,
    title: `Handled on ${where}`,
    detail: `Already handled at ${clock(settlement.settledAt)}. This request is closed.`,
  };
}

function Receipt({ outcome, focus }: { outcome: Outcome; focus: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus, outcome.title]);
  return (
    <div ref={ref} tabIndex={-1} role="status" className="flex flex-col gap-1">
      <StatusText icon={outcome.icon} tone={outcome.warning ? 'warning' : 'neutral'}>
        {outcome.title}
      </StatusText>
      {outcome.detail && <p className="break-words text-body text-secondary">{outcome.detail}</p>}
      {outcome.path && <p className="break-words text-caption text-muted">{outcome.path}</p>}
    </div>
  );
}

function Failed({ chat }: { chat: Chat }) {
  return (
    <p role="alert" className="text-body text-danger">
      Couldn’t confirm this with {chat.meta.hostName}. Try again, or check the chat there.
    </p>
  );
}

function Frame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-3 p-3">
      {children}
    </section>
  );
}

function ApprovalCard({
  chat,
  item,
}: {
  chat: Chat;
  item: Extract<RemoteInteraction, { type: 'remote.approval.requested' }>;
}) {
  const [submitted, setSubmitted] = useState(false);
  const blocked = !item.settlement && (!chat.meta.canDecide || item.denied === true);
  const settled = item.sending ? null : settledOutcome(chat, item);
  const outcome: Outcome | null = item.sending
    ? {
        icon: Clock,
        title: 'Submitting decision…',
        detail: `Waiting for ${chat.meta.hostName} to confirm your decision.`,
      }
    : (settled ?? (blocked ? accessOutcome(chat) : null));
  const active = item.sending !== undefined || outcome === null;
  const respond = (decision: 'allow_once' | 'deny') => {
    setSubmitted(true);
    void respondToRemoteInteraction(chat.key, chat.meta.hostPin, item, { decision });
  };
  const sending = item.sending && 'decision' in item.sending ? item.sending.decision : undefined;
  return (
    <Frame label="Remote request">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="flex min-w-0 items-center gap-2 text-body-strong text-primary">
          <ShieldCheck className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
          <span className="min-w-0 break-words">{item.title}</span>
        </h2>
        {active && (
          <span className="text-caption tabular-nums text-muted">
            Expires at {clock(item.expiresAt)}
          </span>
        )}
      </div>
      <HostLine chat={chat} />
      {outcome ? (
        <Receipt outcome={outcome} focus={submitted} />
      ) : (
        item.detail && (
          <p className="flex items-start gap-2 text-body text-secondary">
            <FileText className="mt-0.5 size-icon-sm shrink-0" aria-hidden="true" />
            <span className="line-clamp-2 min-w-0 break-all">{item.detail}</span>
          </p>
        )
      )}
      {!blocked && (
        <details
          className="text-caption text-muted"
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }}
        >
          <summary className="cursor-pointer select-none rounded-md text-secondary">
            Request details
          </summary>
          <dl className="mt-2 flex max-h-48 flex-col gap-1 overflow-auto break-words">
            <div>
              <dt className="inline">Worktree · </dt>
              <dd className="inline">{chat.cwd}</dd>
            </div>
            <div>
              <dt className="inline">Operation · </dt>
              <dd className="inline whitespace-pre-wrap">{item.detail || item.title}</dd>
            </div>
          </dl>
          {item.diff && (
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-code">
              {item.diff}
            </pre>
          )}
        </details>
      )}
      {item.failed && active && <Failed chat={chat} />}
      {active && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            icon={X}
            size="sm"
            variant="ghost"
            busy={sending !== undefined}
            loading={sending === 'deny'}
            onClick={() => {
              respond('deny');
            }}
          >
            Deny
          </Button>
          <Button
            icon={ShieldCheck}
            size="sm"
            variant="success"
            busy={sending !== undefined}
            loading={sending === 'allow_once'}
            onClick={() => {
              respond('allow_once');
            }}
          >
            Approve once
          </Button>
        </div>
      )}
    </Frame>
  );
}

const OTHER = 'Other';

function QuestionCard({
  chat,
  item,
}: {
  chat: Chat;
  item: Extract<RemoteInteraction, { type: 'remote.question.requested' }>;
}) {
  const [draft, setDraft] = useState<AnswerDraft>(() => getRemoteAnswerDraft(chat.key, item));
  const [submitted, setSubmitted] = useState(false);
  const blocked = !item.settlement && (!chat.meta.canDecide || item.denied === true);
  const settled = item.sending ? null : settledOutcome(chat, item);
  const answers = item.questions.map((question) => {
    const entry = draft[question.index] ?? { selected: [], custom: '' };
    const typed = question.options.length === 0 || entry.selected.includes(OTHER);
    const custom = typed ? entry.custom.trim() : '';
    const selected = entry.selected.filter((label) => label !== OTHER);
    return {
      index: question.index,
      selected,
      ...(custom ? { custom } : {}),
      complete: typed ? custom !== '' : selected.length > 0,
    };
  });
  const ready = answers.every((answer) => answer.complete);
  const unsent = answers
    .map((answer) => [...answer.selected, answer.custom ?? ''].filter(Boolean).join(', '))
    .filter(Boolean)
    .join('; ');
  const change = (index: number, next: AnswerDraft[number]) => {
    const updated = { ...draft, [index]: next };
    setDraft(updated);
    setRemoteAnswerDraft(chat.key, item, updated);
  };
  const sent = item.applied && 'answers' in item.applied ? item.applied.text : null;
  const outcome: Outcome | null = item.sending
    ? {
        icon: Clock,
        title: 'Sending answer…',
        detail: `Waiting for ${chat.meta.hostName} to confirm your answer.`,
      }
    : sent !== null
      ? { icon: Check, title: `Answer sent to ${chat.meta.hostName}`, detail: sent }
      : (settled ?? (blocked ? accessOutcome(chat) : null));
  return (
    <form
      aria-label="Remote question"
      className="flex min-w-0 flex-col gap-3 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (outcome || !ready) return;
        setSubmitted(true);
        void respondToRemoteInteraction(chat.key, chat.meta.hostPin, item, {
          answers: answers.map(({ index, selected, custom }) => ({
            index,
            selected,
            ...(custom ? { custom } : {}),
          })),
          text: unsent,
        });
      }}
    >
      {item.questions.map((question) => {
        const entry = draft[question.index] ?? { selected: [], custom: '' };
        const multiple = question.multiSelect === true;
        const options = question.options.length
          ? [...question.options, { label: OTHER, description: 'Write a different answer' }]
          : [];
        return (
          <fieldset key={question.index} className="flex min-w-0 flex-col gap-2">
            <legend className="flex items-start gap-2 text-body-strong text-primary">
              <CircleInfo className="mt-0.5 size-icon-md shrink-0 text-muted" aria-hidden="true" />
              <span className="min-w-0 break-words">{question.question}</span>
            </legend>
            {question === item.questions[0] && <HostLine chat={chat} />}
            {!outcome &&
              options.map((option) => {
                const checked = entry.selected.includes(option.label);
                return (
                  <label
                    key={option.label}
                    className="flex min-h-control-md cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-3 py-1 text-body text-primary hover:bg-raised-hover has-[:checked]:bg-active has-[:focus-visible]:bg-raised-pressed"
                  >
                    <input
                      type={multiple ? 'checkbox' : 'radio'}
                      name={`answer-${item.requestId}-${String(question.index)}`}
                      className="sr-only"
                      checked={checked}
                      onChange={() => {
                        const selected = !multiple
                          ? [option.label]
                          : checked
                            ? entry.selected.filter((label) => label !== option.label)
                            : [...entry.selected, option.label];
                        change(question.index, { ...entry, selected });
                      }}
                    />
                    <span className="min-w-0 flex-1 break-words">{option.label}</span>
                    {option.description && <span className="text-muted">{option.description}</span>}
                    <span className="flex size-icon-md shrink-0" aria-hidden="true">
                      {checked && <PickedMark />}
                    </span>
                  </label>
                );
              })}
            {!outcome && (options.length === 0 || entry.selected.includes(OTHER)) && (
              <Field label="Your answer">
                <Input
                  value={entry.custom}
                  onChange={(event) => {
                    change(question.index, { ...entry, custom: event.target.value });
                  }}
                />
              </Field>
            )}
          </fieldset>
        );
      })}
      {outcome && <Receipt outcome={outcome} focus={submitted} />}
      {outcome && sent === null && !item.sending && unsent && (
        <Field
          label="Your unsent answer"
          hint="Copy the draft into a new message if you still want to share it."
        >
          <Input value={unsent} readOnly />
        </Field>
      )}
      {item.failed && !outcome && <Failed chat={chat} />}
      {!outcome && (
        <div className="flex justify-end">
          <Button type="submit" variant="primary" size="sm" disabled={!ready}>
            Send answer
          </Button>
        </div>
      )}
    </form>
  );
}

/** A request this Mac is never shown, because only the host may answer it. */
function HostOnlyCard({ chat }: { chat: Chat }) {
  const { hostName, awaitingSignIn } = chat.meta;
  return (
    <div data-testid="remote-host-approval-notice">
      <Frame label="Confirm on Windows">
        <h2 className="flex items-center gap-2 text-body-strong text-primary">
          <ShieldAlert className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
          {awaitingSignIn ? 'Open Windows sign-in' : 'Waiting on Windows'}
        </h2>
        <HostLine chat={chat} />
        <Receipt
          focus={false}
          outcome={{
            icon: Monitor,
            title: 'Confirm on Windows',
            detail: `${awaitingSignIn ? 'This request opens a sign-in dialog. ' : ''}Open this session on ${hostName} and confirm there to continue.`,
            warning: true,
          }}
        />
      </Frame>
    </div>
  );
}
