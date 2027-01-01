import { useRef, useState } from 'react';
import { Folder, ShieldCheck } from '@droidex/icons';
import type { Autonomy, BotSnapshot } from '@droidex/protocol';
import { useBotClient } from '../../../features/bot/bot';
import { useStoreSelector } from '../../../hooks/useStore';
import { isDesktop, isRemoteClient, pickDirectory } from '../../../lib/desktop';
import { pathFileName } from '../../../lib/pathDisplay';
import { AUTONOMY_LABELS } from '../../../lib/autonomy';
import { Menu } from '../../ui/Menu';
import { Row, RowCaret } from '../../ui/Row';
import { attempt, saveDelegation } from './act';
import { SettingsGroup } from './SettingsGroup';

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
  const { autonomy = 'high', anyFolder, workspaces } = snapshot.delegation;
  const folders = [...new Set([...workspaces, ...knownFolders])];
  const chooseFolder = async () => {
    const folder = await pickDirectory();
    if (folder)
      await attempt(saveDelegation(bot, { anyFolder: false, workspaces: [...workspaces, folder] }));
  };
  return (
    <SettingsGroup>
      <Row
        ref={permissionRow}
        icon={<ShieldCheck />}
        label="Permissions"
        value={AUTONOMY_LABELS[autonomy]}
        aria-haspopup="menu"
        aria-expanded={menu === 'permissions'}
        trailing={<RowCaret open={menu === 'permissions'} />}
        onClick={() => {
          setMenu('permissions');
        }}
      />
      <Menu
        open={menu === 'permissions'}
        anchorRef={permissionRow}
        label="Permissions"
        width={320}
        onClose={() => {
          setMenu(null);
        }}
      >
        {LEVELS.map((level) => (
          <Menu.Item
            key={level}
            checked={autonomy === level}
            onSelect={() => {
              void attempt(saveDelegation(bot, { autonomy: level }));
            }}
          >
            <span>
              {AUTONOMY_LABELS[level]}
              <Menu.Description>{DETAILS[level]}</Menu.Description>
            </span>
          </Menu.Item>
        ))}
      </Menu>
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
      <p className="px-3 text-body text-muted">
        Changing permissions or folders stops this Bot’s current work. It can continue afterward.
      </p>
      <p className="px-3 text-body text-muted">
        On Windows or Codex versions older than 0.180, other Bots’ saved files may be readable.
      </p>
    </SettingsGroup>
  );
}
