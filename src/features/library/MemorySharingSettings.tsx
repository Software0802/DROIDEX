import { useRef, useState } from 'react';
import { ChevronDown } from '@droidex/icons';
import {
  LISTED_HARNESSES,
  type LibrarySnapshot,
  type MemorySharing,
  type ProjectView,
} from '@droidex/protocol';
import { SettingRow } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Menu } from '../../components/ui/Menu';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { PROVIDER_LABELS, providerModelCatalog } from '../providers/providerIdentity';
import { updateLibraryProfile } from './libraryClient';

function SharingRow({
  label,
  options,
  selected,
  saving,
  onChange,
}: {
  label: string;
  options: Map<string, string>;
  selected: string[] | null;
  saving: boolean;
  onChange: (keys: string[] | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const name = `Share global memory with ${label.toLowerCase()}`;
  const keys = new Set([...options.keys(), ...(selected ?? [])]);
  const title = (key: string) => options.get(key) ?? key;
  const summary = selected?.length ? `${String(selected.length)} selected` : 'None';
  const status = selected === null ? 'All' : summary;
  const choose = (keys: string[] | null) => () => {
    onChange(keys);
  };
  return (
    <SettingRow
      label={label}
      description={
        selected?.length ? (
          <span className="break-words">{selected.map(title).join(', ')}</span>
        ) : undefined
      }
    >
      <Button
        ref={anchor}
        aria-label={`${name}, ${status}`}
        aria-expanded={open}
        aria-haspopup="menu"
        labelClassName="inline-flex items-center gap-2"
        loading={saving}
        aria-disabled={saving}
        onClick={() => {
          if (!saving) setOpen(true);
        }}
      >
        {status}
        <ChevronDown aria-hidden="true" className="size-icon-sm" />
      </Button>
      <Menu
        anchorRef={anchor}
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        label={name}
        width={320}
      >
        <Menu.Item checked={selected === null} onSelect={choose(null)}>
          All
        </Menu.Item>
        <Menu.Item checked={selected?.length === 0} onSelect={choose([])}>
          None
        </Menu.Item>
        {keys.size === 0 && (
          <Menu.Item disabled onSelect={() => undefined}>
            No {label.toLowerCase()} available
          </Menu.Item>
        )}
        {Array.from(keys, (key) => {
          const checked = selected?.includes(key) ?? false;
          return (
            <Menu.Item
              key={key}
              role="menuitemcheckbox"
              checked={checked}
              title={title(key)}
              onSelect={() => {
                const current = selected ?? [];
                onChange(checked ? current.filter((item) => item !== key) : [...current, key]);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{title(key)}</span>
            </Menu.Item>
          );
        })}
      </Menu>
    </SettingRow>
  );
}

export function MemorySharingSettings({
  sharing = { projects: null, models: null },
  projects,
  onSnapshot,
}: {
  sharing?: MemorySharing;
  projects: readonly ProjectView[];
  onSnapshot: (snapshot: LibrarySnapshot) => void;
}) {
  const [saving, setSaving] = useState(false);
  const { workspaceCwds, models, providerStatuses } = useStoreSelector(
    (state) => ({
      workspaceCwds: state.workspaceCwds,
      models: state.models,
      providerStatuses: state.providerStatuses,
    }),
    shallowEqual,
  );
  const places = new Map<string, string>();
  for (const project of projects) places.set(`project:${project.id}`, `Project · ${project.name}`);
  for (const cwd of workspaceCwds) places.set(`folder:${cwd}`, cwd);
  const choices = new Map<string, string>();
  for (const provider of LISTED_HARNESSES) {
    for (const model of providerModelCatalog(provider, models, providerStatuses)) {
      choices.set(`${provider}:${model.id}`, `${PROVIDER_LABELS[provider]} · ${model.displayName}`);
    }
  }
  const save = (memorySharing: Partial<MemorySharing>) => {
    setSaving(true);
    updateLibraryProfile({ memorySharing })
      .then(onSnapshot)
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : 'Could not save memory sharing.'),
      )
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <section>
      <SectionHeader
        title="Global memory sharing"
        description="DROIDEX shares your profile and preferences only when both lists allow it. Existing chats and their agents can keep earlier context, even after a model switch. Start a new chat for a clean history."
      />
      <Card>
        <SharingRow
          label="Projects and folders"
          options={places}
          selected={sharing.projects}
          saving={saving}
          onChange={(projects) => {
            save({ projects });
          }}
        />
        <SharingRow
          label="Models"
          options={choices}
          selected={sharing.models}
          saving={saving}
          onChange={(models) => {
            save({ models });
          }}
        />
      </Card>
      {(sharing.models ?? sharing.projects) && (
        <p className="mt-2 text-body text-muted">
          A folder covers ordinary chats in that folder. Projects are separate. Unknown targets are
          blocked when restricted. Tidying runs outside projects. These limits leave workspace
          rules, team rules and native memory unchanged.
        </p>
      )}
    </section>
  );
}
