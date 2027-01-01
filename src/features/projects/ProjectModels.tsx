import { useEffect, useRef, useState } from 'react';
import {
  PROJECT_HARNESSES,
  catalogModel,
  type ProjectPreferenceChange,
  type ProjectRole,
  type ProjectRoleModel,
  type ProjectView,
  type ProviderKind,
  type ReasoningEffort,
} from '@droidex/protocol';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import ModelPicker from '../../components/ModelPicker';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import { ReasoningChip } from '../../components/composer/ReasoningChip';
import { SettingRow } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { Menu } from '../../components/ui/Menu';
import { Popover } from '../../components/ui/Popover';
import { Select } from '../../components/ui/Select';
import { listModels, refreshProviders } from '../../lib/commands';
import { capitalize, resolveReasoningEffortDisplay } from '../../lib/reasoningEffort';
import { runsUltracode } from '../../lib/ultracode';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerModelCatalog,
} from '../providers/providerIdentity';
import { LeadModelChip, useLeadModel } from './LeadPicker';
import { setProjectPreference } from './projectCommands';

const ROLES: { role: ProjectRole; label: string; says: string }[] = [
  { role: 'workers', label: 'Workers', says: 'Do the tasks, each in its own worktree' },
  { role: 'reviewers', label: 'Reviewers', says: 'Read the work of another harness' },
  { role: 'design', label: 'Design', says: 'Draw the screens you approve before they are built' },
];

const BY_LEVEL = 'level';

/** Which model each of the Project's roles runs on. */
export function ProjectModels({ project }: { project: ProjectView }) {
  const [error, setError] = useState<string>();
  const change = async (next: ProjectPreferenceChange) => {
    setError(undefined);
    try {
      await setProjectPreference(project.id, next);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  return (
    <section aria-label="Models">
      <h3 className="text-body font-medium text-primary">Models</h3>
      <p className="text-caption text-muted">
        For tasks started from now on. A model you ask for in the chat, or one a plan already names,
        still comes first.
      </p>
      {error && (
        <p role="alert" className="pt-2 text-caption text-danger">
          {error}
        </p>
      )}
      {/* The rows bring their own inset, which the page already has. */}
      <div className="-mx-4">
        <LeadRow project={project} />
        {ROLES.map(({ role, label, says }) => (
          <RoleRow
            key={role}
            label={label}
            says={says}
            browse={project.lead.provider}
            choice={project.models?.[role]}
            onChange={(model) => void change({ kind: 'model', role, model })}
          />
        ))}
      </div>
    </section>
  );
}

// The lead's model and effort are its chat's own, set by the composer's controls.
function LeadRow({ project }: { project: ProjectView }) {
  const model = useLeadModel(project.lead);
  const chat = useStoreSelector((state) =>
    project.lead.appSessionId ? state.sessions[project.lead.appSessionId] : undefined,
  );
  return (
    <SettingRow label="Lead" description="Plans, asks you and checks each result">
      <div className="flex min-w-0 items-center gap-1">
        <LeadModelChip project={project} leadBusy={chat?.streaming} placement="bottom-start" />
        {chat && chat.provider === project.lead.provider && (
          <ReasoningChip
            appSessionId={chat.appSessionId}
            model={model}
            effort={resolveReasoningEffortDisplay(chat.reasoningEffort, model)}
            ultracode={runsUltracode(chat.ultracode, model)}
            placement="bottom-end"
          />
        )}
      </div>
    </SettingRow>
  );
}

function RoleRow({
  label,
  says,
  browse,
  choice,
  onChange,
}: {
  label: string;
  says: string;
  /** The harness the picker opens on while the role names none. */
  browse: ProviderKind;
  choice: ProjectRoleModel | undefined;
  onChange: (choice: ProjectRoleModel | null) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // Browsing another harness changes nothing until one of its models is picked.
  const [browsed, setBrowsed] = useState<ProviderKind>();
  const [highlighted, setHighlighted] = useState<string>();
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const provider = browsed ?? choice?.provider ?? browse;
  const catalog = providerModelCatalog(provider, models, statuses);
  const own = choice && providerModelCatalog(choice.provider, models, statuses);
  const model = choice && own ? catalogModel(own, choice.modelId) : undefined;
  const efforts = model?.supportedReasoningEfforts ?? [];
  const name = choice ? shortModelName(model?.displayName ?? choice.modelId) : 'DROIDEX picks';
  const missing = choice !== undefined && own !== undefined && own.length > 0 && !model;

  useEffect(() => {
    if (!open) return;
    refreshProviders();
    listModels();
  }, [open]);

  const close = () => {
    setOpen(false);
    setBrowsed(undefined);
    setHighlighted(undefined);
  };
  const pick = (modelId: string) => {
    const supported = catalogModel(catalog, modelId)?.supportedReasoningEfforts;
    const effort = choice?.effort && supported?.includes(choice.effort) ? choice.effort : undefined;
    onChange({ provider, modelId, ...(effort && { effort }) });
    close();
  };

  return (
    <SettingRow
      label={label}
      description={
        missing
          ? `${PROVIDER_LABELS[choice.provider]} does not offer it right now. Starts that need it are refused, not moved.`
          : says
      }
    >
      <div className="flex min-w-0 items-center gap-1">
        <Chip
          ref={anchor}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${label} model: ${name}`}
          icon={
            choice ? <ModelIcon provider={PROVIDER_MARKS[choice.provider]} size={14} /> : undefined
          }
          className="max-w-52"
          onClick={() => {
            if (open) close();
            else setOpen(true);
          }}
        >
          <span className="truncate text-primary">{name}</span>
        </Chip>
        {choice && efforts.length > 0 && (
          <Select<ReasoningEffort | typeof BY_LEVEL>
            label={`${label} reasoning`}
            className="w-26"
            value={choice.effort ?? BY_LEVEL}
            options={[
              { value: BY_LEVEL, label: 'Auto' },
              ...efforts.map((effort) => ({ value: effort, label: capitalize(effort) })),
            ]}
            onChange={(effort) => {
              const { provider: kept, modelId } = choice;
              onChange({ provider: kept, modelId, ...(effort !== BY_LEVEL && { effort }) });
            }}
          />
        )}
      </div>
      <Popover
        open={open}
        onClose={close}
        anchorRef={anchor}
        label={`${label} model`}
        placement="bottom-end"
      >
        <ModelPicker
          provider={provider}
          statuses={statuses}
          harnesses={PROJECT_HARNESSES}
          catalog={catalog}
          selectedModelId={
            highlighted ?? (choice?.provider === provider ? choice.modelId : undefined)
          }
          onHighlightModel={setHighlighted}
          onSelectModel={pick}
          onSelectHarness={(next) => {
            setHighlighted(undefined);
            setBrowsed(next);
          }}
          footer={
            <>
              <Menu.Note>
                When its allowance is spent you are asked; nothing is swapped on its own.
              </Menu.Note>
              {choice && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onChange(null);
                    close();
                  }}
                >
                  Let DROIDEX pick
                </Button>
              )}
            </>
          }
        />
      </Popover>
    </SettingRow>
  );
}
