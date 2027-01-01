import { useRef, useState } from 'react';
import { Folder, ShieldCheck } from '@droidex/icons';
import type { Autonomy, BotSnapshot } from '@droidex/protocol';
import { useBotClient } from '../../../features/bot/bot';
import type { BotCommandOutcome } from '../../../features/bot/client';
import { useStoreSelector } from '../../../hooks/useStore';
import { isDesktop, isRemoteClient, pickDirectory } from '../../../lib/desktop';
import { pathFileName } from '../../../lib/pathDisplay';
import { AUTONOMY_LABELS } from '../../../lib/autonomy';
import { Switch } from '../../Switch';
import { Menu } from '../../ui/Menu';
import { PickedMark } from '../../ui/PickedMark';
import { Popover } from '../../ui/Popover';
import { Row, RowCaret } from '../../ui/Row';
import { attempt, run, saveDelegation } from './act';

const LEVELS: readonly Autonomy[] = ['off', 'low', 'medium', 'high'];
const DETAILS: Record<(typeof LEVELS)[number], string> = {
  off: 'Asks before commands and file changes.',
  low: 'Edits its own folder. Asks before other actions.',
  medium: 'Edits in its folders. Asks when a command may change files.',
  high: 'Edits in its folders. Asks when a command may change files elsewhere.',
  bypass: 'Runs without asking where permitted.',
};

export function PermissionSettings({ snapshot }: { snapshot: BotSnapshot }) {
  const bot = useBotClient();
  const knownFolders = useStoreSelector((state) => state.workspaceCwds);
  const permissionRow = useRef<HTMLButtonElement>(null);
  const foldersRow = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<'permissions' | 'folders' | null>(null);
  const [savingLevel, setSavingLevel] = useState(false);
  const { autonomy = 'high', anyFolder, workspaces } = snapshot.delegation;
  const folders = [...new Set([...workspaces, ...knownFolders])];
  const chooseFolder = async () => {
    const folder = await pickDirectory();
    if (folder)
      await attempt(saveDelegation(bot, { anyFolder: false, workspaces: [...workspaces, folder] }));
  };
  const pickLevel = async (level: Autonomy) => {
    if (savingLevel || level === autonomy) return;
    setSavingLevel(true);
    try {
      await attempt(saveDelegation(bot, { autonomy: level }));
    } finally {
      setSavingLevel(false);
    }
  };
  return (
    <>
      <Row
        ref={permissionRow}
        icon={<ShieldCheck />}
        label="Permissions"
        value={AUTONOMY_LABELS[autonomy]}
        aria-haspopup="dialog"
        aria-expanded={menu === 'permissions'}
        trailing={<RowCaret open={menu === 'permissions'} />}
        onClick={() => {
          setMenu(menu === 'permissions' ? null : 'permissions');
        }}
      />
      <Popover
        open={menu === 'permissions'}
        anchorRef={permissionRow}
        label="Permissions"
        width={320}
        className="overflow-auto p-2"
        onClose={() => {
          setMenu(null);
        }}
      >
        {LEVELS.map((level) => (
          <Row
            key={level}
            active={autonomy === level}
            aria-pressed={autonomy === level}
            disabled={savingLevel}
            trailing={autonomy === level ? <PickedMark /> : undefined}
            onClick={() => {
              void pickLevel(level);
            }}
            label={
              <span className="block whitespace-normal py-1">
                {AUTONOMY_LABELS[level]}
                <span className="block text-caption text-muted">{DETAILS[level]}</span>
              </span>
            }
          />
        ))}
        <div className="mt-3">
          <PermissionSwitch
            label="Create Bots"
            checked={snapshot.createsBots}
            save={(on) => bot.setCreatesBots(on)}
          />
          <PermissionSwitch
            label="Delete Bots"
            checked={snapshot.deletesBots}
            save={(on) => bot.setDeletesBots(on)}
          />
          <PermissionSwitch
            label="Message other Bots"
            checked={snapshot.asksBots}
            save={(on) => bot.setAsksBots(on)}
          />
        </div>
      </Popover>
      <Row
        ref={foldersRow}
        icon={<Folder />}
        label="Folders"
        value={anyFolder ? 'Any folder' : workspaces.map(pathFileName).join(', ') || 'Asks first'}
        aria-haspopup="menu"
        aria-expanded={menu === 'folders'}
        trailing={<RowCaret open={menu === 'folders'} />}
        onClick={() => {
          setMenu('folders');
        }}
      />
      <Menu
        open={menu === 'folders'}
        anchorRef={foldersRow}
        label="Folders"
        width={320}
        onClose={() => {
          setMenu(null);
        }}
      >
        <Menu.Item
          checked={!!anyFolder}
          onSelect={() => {
            void attempt(saveDelegation(bot, { anyFolder: !anyFolder }));
          }}
        >
          Any folder
        </Menu.Item>
        {folders.map((folder) => (
          <Menu.Item
            key={folder}
            checked={!anyFolder && workspaces.includes(folder)}
            title={folder}
            onSelect={() => {
              void attempt(
                saveDelegation(bot, {
                  anyFolder: false,
                  workspaces:
                    !anyFolder && workspaces.includes(folder)
                      ? workspaces.filter((one) => one !== folder)
                      : [...new Set([...workspaces, folder])],
                }),
              );
            }}
          >
            {pathFileName(folder)}
          </Menu.Item>
        ))}
        {isDesktop() && !isRemoteClient() && (
          <Menu.Item
            onSelect={() => {
              void chooseFolder();
            }}
          >
            Choose folder…
          </Menu.Item>
        )}
      </Menu>
    </>
  );
}

function PermissionSwitch({
  label,
  checked,
  save,
}: {
  label: string;
  checked: boolean;
  save: (on: boolean) => Promise<BotCommandOutcome<{ seq: number }>>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const toggle = async (on: boolean) => {
    setSaving(true);
    setError(undefined);
    const result = await run(save(on));
    setSaving(false);
    if (!result.ok) setError(result.message);
  };
  return (
    <>
      <Row
        label={label}
        trailing={
          <Switch
            label={label}
            checked={checked}
            disabled={saving}
            description={saving ? 'Saving' : undefined}
            onChange={(on) => {
              void toggle(on);
            }}
          />
        }
      />
      {error && (
        <p role="alert" className="px-3 pb-1 text-caption text-danger">
          {error}
        </p>
      )}
    </>
  );
}
