import { useEffect, useRef, useState } from 'react';
import { useIsPresent } from 'framer-motion';
import { ChevronDown } from '@droidex/icons';
import {
  HARNESSES,
  catalogModel,
  type ProviderStatus,
  type SessionSummary,
} from '@droidex/protocol';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerDefaultModel,
  providerModelCatalog,
  readyProviderSignIn,
  supportsSpecMode,
} from '../../features/providers/providerIdentity';
import { useForkChat, useForkPending } from '../../hooks/useForkChat';
import { useStoreSelector } from '../../hooks/useStore';
import { bridge } from '../../lib/bridge';
import { sideChatSettings, type SideChatHarness } from '../../lib/sideChats';
import { ModelIcon } from '../ModelIcon';
import ModelPicker from '../ModelPicker';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../ui/Dialog';
import { Popover } from '../ui/Popover';

interface ContinueProps {
  source: SessionSummary;
  draft: string;
  reachable: boolean;
}

export function ContinueChat({ source, draft, reachable }: ContinueProps) {
  const [open, setOpen] = useState(false);
  const pending = useForkPending(source.appSessionId);
  const present = useIsPresent();
  return (
    <>
      <Chip
        aria-haspopup="dialog"
        disabled={pending || !reachable}
        title={reachable ? undefined : 'Waiting for the runtime'}
        onClick={() => {
          setOpen(true);
        }}
      >
        {pending ? 'Starting chat…' : 'Continue with…'}
      </Chip>
      {open && present && (
        <ContinueDialog
          source={source}
          draft={draft}
          reachable={reachable}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function ContinueDialog({
  source,
  draft,
  reachable,
  onClose,
}: ContinueProps & { onClose: () => void }) {
  const fork = useForkChat();
  const [message, setMessage] = useState(draft.trim() || 'Continue where we left off.');
  const [choice, setChoice] = useState<{ status: ProviderStatus; settings: SideChatHarness }>();
  const [modelsOpen, setModelsOpen] = useState(false);
  const [highlight, setHighlight] = useState<string>();
  const anchor = useRef<HTMLButtonElement>(null);
  const harnessModels = useStoreSelector((state) => state.harnessModels);
  const [statuses, setStatuses] = useState<ProviderStatus[] | null>();
  const [attempt, setAttempt] = useState(0);
  const verified = useRef<ProviderStatus[]>([]);
  const sent = useRef(false);

  useEffect(() => {
    let timer: number;
    let requestId: string | undefined;
    function check() {
      closeModels();
      setChoice(undefined);
      verified.current = [];
      setStatuses(undefined);
      window.clearTimeout(timer);
      if (!reachable) return;
      requestId = crypto.randomUUID();
      if (!bridge.sendIfConnected({ type: 'provider.refresh', requestId })) {
        fail();
        return;
      }
      bridge.sendIfConnected({ type: 'catalog.models' });
      timer = window.setTimeout(fail, 30_000);
    }
    function fail() {
      window.clearTimeout(timer);
      requestId = undefined;
      setStatuses(null);
    }
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'error' && requestId && event.requestId === requestId) fail();
      if (event.type !== 'provider.status') return;
      if (event.requestId !== undefined) {
        if (event.requestId !== requestId) return;
        window.clearTimeout(timer);
        requestId = undefined;
        verified.current = event.statuses;
      } else {
        // Streaming catalogs may update a verified account, never authorize a new one.
        if (!verified.current.length) return;
        verified.current = event.statuses.filter((status) =>
          verified.current.some(
            (prior) =>
              prior.readiness === 'ready' &&
              prior.provider === status.provider &&
              prior.accountLabel === status.accountLabel,
          ),
        );
      }
      setStatuses(verified.current);
    });
    const stopReconnect = bridge.onReconnected(check);
    check();
    return () => {
      verified.current = [];
      unsubscribe();
      stopReconnect();
      window.clearTimeout(timer);
    };
  }, [reachable, attempt]);
  const providerStatuses = statuses ?? [];
  const models = providerStatuses.find((status) => status.provider === 'droid')?.models ?? [];
  const agents = providerStatuses.filter(
    (status) =>
      status.provider !== source.provider &&
      status.readiness === 'ready' &&
      readyProviderSignIn(status).state === 'ready',
  );
  const target = agents.find(
    (agent) =>
      agent.provider === choice?.status.provider &&
      agent.accountLabel === choice.status.accountLabel,
  );
  const provider = target?.provider;
  const catalog = provider ? providerModelCatalog(provider, models, providerStatuses) : [];
  const modelId = choice?.settings.modelId;
  const model = modelId
    ? catalogModel(catalog, modelId)
    : provider && providerDefaultModel(provider, catalog, providerStatuses);
  let unavailable =
    model?.unavailableReason ?? (modelId && !model ? 'Choose an available model.' : undefined);
  if (provider && source.interactionMode === 'spec' && !supportsSpecMode(provider))
    unavailable = 'This agent does not support Spec mode. Choose another agent.';
  if (provider && source.autonomy === 'off' && !HARNESSES[provider].autonomy.asksBeforeEdits)
    unavailable = 'This agent cannot ask before editing files. Choose another agent.';

  function pick(status: ProviderStatus, modelId?: string) {
    const harness = { provider: status.provider, ...(modelId && { modelId }) };
    setChoice({
      status,
      settings: sideChatSettings(source, harness, { harnessModels, models, providerStatuses }),
    });
    closeModels();
  }

  function closeModels() {
    setModelsOpen(false);
    setHighlight(undefined);
  }

  function hint() {
    if (!reachable) return 'Waiting for the runtime…';
    if (statuses === undefined) return 'Checking agents…';
    if (statuses === null) return 'Could not check agents. Try again.';
    if (choice) return 'The agent or account changed. Check again.';
    if (!agents.length) return 'No other agent is ready. Check your connections in Settings.';
    return 'Choose an agent to start a new chat.';
  }

  const canSend = !!target && reachable && !!message.trim() && !unavailable;
  const send = () => {
    if (sent.current || !choice || !canSend || !verified.current.includes(target)) return;
    sent.current = true;
    const continuation = {
      ...choice.settings,
      expectedAccountLabel: target.accountLabel ?? null,
      prompt: message.trim(),
    };
    if (fork(source.appSessionId, source.title, continuation)) onClose();
    else sent.current = false;
  };
  return (
    <Dialog size="form" onClose={onClose}>
      <DialogTitle>Continue with another agent</DialogTitle>
      <DialogBody className="flex flex-col gap-4 text-body text-secondary">
        <div className="flex flex-wrap gap-2">
          {agents.map((status) => (
            <Button
              key={status.provider}
              aria-pressed={status === target}
              icon={<ModelIcon provider={PROVIDER_MARKS[status.provider]} size={14} />}
              disabled={!reachable}
              onClick={() => {
                pick(status);
              }}
            >
              {PROVIDER_LABELS[status.provider]}
            </Button>
          ))}
        </div>
        {reachable && target && provider ? (
          <div className="flex flex-col items-start gap-1">
            <p className="break-all" role="status">
              {PROVIDER_LABELS[provider]} ·{' '}
              {target.accountLabel?.trim()
                ? target.accountLabel
                : 'Current account (identity unavailable)'}
            </p>
            <Chip
              ref={anchor}
              className="max-w-full"
              aria-haspopup="dialog"
              aria-expanded={modelsOpen}
              onClick={() => {
                setModelsOpen(true);
              }}
            >
              <span className="truncate">
                {model?.displayName ?? modelId ?? 'Agent default model'}
              </span>
              <ChevronDown className="size-icon-sm shrink-0" />
            </Chip>
            <Popover
              open={modelsOpen}
              anchorRef={anchor}
              label="Choose model"
              onClose={closeModels}
            >
              <ModelPicker
                provider={provider}
                statuses={providerStatuses}
                catalog={catalog}
                selectedModelId={highlight ?? model?.id}
                onHighlightModel={setHighlight}
                onSelectModel={(id) => {
                  pick(target, id);
                }}
              />
            </Popover>
            {unavailable && <p role="alert">{unavailable}</p>}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <p role="status">{hint()}</p>
            {reachable && statuses !== undefined && (
              <Button
                onClick={() => {
                  setAttempt((n) => n + 1);
                }}
              >
                Check again
              </Button>
            )}
          </div>
        )}
        <label className="flex flex-col gap-2 text-label">
          First message
          <textarea
            rows={3}
            value={message}
            onChange={(event) => {
              setMessage(event.target.value);
            }}
            className="w-full resize-none rounded-md bg-field p-3 text-body text-primary"
          />
        </label>
        <p>
          Sending shares recent messages and replies with the agent’s current account and uses its
          quota.
        </p>
        <p className="text-caption text-muted">
          Only text from the last 2,000 events, up to 60,000 characters. Tool logs, thinking and
          errors are excluded. The new chat keeps the folder, mode and autonomy level. Your draft,
          attachments and queue stay here.
        </p>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!canSend}
          title={!message.trim() ? 'Enter a first message' : undefined}
          onClick={send}
        >
          {provider ? `Send to ${PROVIDER_LABELS[provider]}` : 'Send'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
