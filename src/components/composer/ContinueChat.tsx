import { useEffect, useRef, useState } from 'react';
import { useIsPresent } from 'framer-motion';
import { ChevronDown } from '@droidex/icons';
import { catalogModel, type ProviderStatus, type SessionSummary } from '@droidex/protocol';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerDefaultModel,
  providerModelCatalog,
  supportsSpecMode,
} from '../../features/providers/providerIdentity';
import { useForkChat, useForkPending } from '../../hooks/useForkChat';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { listModels, refreshProviders } from '../../lib/commands';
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
  const state = useStoreSelector(
    ({ models, providerStatuses, harnessModels }) => ({ models, providerStatuses, harnessModels }),
    shallowEqual,
  );
  useEffect(() => {
    if (!reachable) return;
    refreshProviders();
    listModels();
  }, [reachable]);
  const agents = state.providerStatuses.filter(
    (status) => status.provider !== source.provider && status.readiness === 'ready',
  );
  const target = agents.find(
    (agent) =>
      agent.provider === choice?.status.provider &&
      agent.accountLabel === choice.status.accountLabel,
  );
  const provider = target?.provider;
  const catalog = provider
    ? providerModelCatalog(provider, state.models, state.providerStatuses)
    : [];
  const modelId = choice?.settings.modelId;
  const model = modelId
    ? catalogModel(catalog, modelId)
    : provider && providerDefaultModel(provider, catalog, state.providerStatuses);
  const unavailable =
    model?.unavailableReason ??
    (modelId && !model && catalog.length > 0 ? 'Choose an available model.' : undefined);
  function pick(status: ProviderStatus, modelId?: string) {
    const harness = { provider: status.provider, ...(modelId && { modelId }) };
    setChoice({ status, settings: sideChatSettings(source, harness, state) });
    closeModels();
  }

  function closeModels() {
    setModelsOpen(false);
    setHighlight(undefined);
  }

  function hint() {
    if (!reachable) return 'Waiting for the runtime…';
    if (state.providerStatuses.length === 0) return 'Checking agents…';
    if (!agents.length) return 'No other agent is ready. Check your connections in Settings.';
    if (choice) return 'The agent or account changed. Choose again.';
    return 'Choose an agent to start a new chat.';
  }

  const canSend = target && reachable && message.trim() && !unavailable;
  const send = () => {
    if (!choice || !canSend) return;
    if (fork(source.appSessionId, source.title, { ...choice.settings, prompt: message.trim() }))
      onClose();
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
                statuses={state.providerStatuses}
                catalog={catalog}
                selectedModelId={highlight ?? model?.id}
                onHighlightModel={setHighlight}
                onSelectModel={(id) => {
                  pick(target, id);
                }}
              />
            </Popover>
            {unavailable && <p role="alert">{unavailable}</p>}
            {source.interactionMode === 'spec' && !supportsSpecMode(provider) && (
              <p className="text-warning">This agent does not support Spec mode.</p>
            )}
          </div>
        ) : (
          <p role="status">{hint()}</p>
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
          Sending shares recent history with the agent’s current account and uses its quota.
          Messages, tool inputs and results, thinking and errors may contain sensitive data.
        </p>
        <p className="text-caption text-muted">
          Up to 2,000 recent events and 60,000 characters. Tool inputs and results are limited to
          2,000 characters each. The new chat uses the same folder and autonomy level. Your draft,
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
