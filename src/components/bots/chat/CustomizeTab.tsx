import { useEffect } from 'react';
import { Bell, Notebook } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { useBotClient, useBotId } from '../../../features/bot/bot';
import { placeBot, useRoster } from '../../../features/bot/bots';
import { toast } from '../../../lib/toast';
import { Switch } from '../../Switch';
import { Row } from '../../ui/Row';
import { BotGlyph } from '../BotGlyph';
import { lookOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { AccentPicker } from './AccentPicker';
import { whyNot } from './act';
import { openDialog } from './botUi';
import { DelegationSettings } from './DelegationSettings';
import { Notes } from './Notes';
import { Reminders } from './Reminders';
import { SkillSettings } from './SkillSettings';
import { SettingsGroup } from './SettingsGroup';
import { ThinksWith } from './ThinksWith';
import { PermissionSettings } from './PermissionSettings';

/** How the bot works for you: who it is, what it thinks with, and what it may use. */
export function CustomizeTab({ snapshot }: { snapshot: BotSnapshot }) {
  const bot = useBotClient();
  const botId = useBotId();
  // Signing in somewhere and what your plans have left are only read when asked for.
  useEffect(() => {
    bot.refresh().catch(() => undefined);
  }, []);
  return (
    <div className="flex flex-col gap-6 pt-1">
      <SettingsGroup>
        <Row
          icon={<BotGlyph look={lookOf(snapshot)} />}
          label="Character"
          trailing={<OpensMark />}
          onClick={() => {
            openDialog('character');
          }}
        />
        <Row
          icon={<Notebook />}
          label="Role"
          trailing={<OpensMark />}
          onClick={() => {
            openDialog('instructions');
          }}
        />
      </SettingsGroup>
      <AccentPicker snapshot={snapshot} />
      <ThinksWith snapshot={snapshot} />
      {snapshot.home.settings?.login.provider === 'codex' && (
        <p className="px-3 text-body text-muted">
          Codex versions older than 0.180 cannot block access to other Bots’ saved files.
        </p>
      )}
      <SkillSettings key={botId} />
      <PermissionSettings snapshot={snapshot} />
      <DelegationSettings snapshot={snapshot} />
      <Notes snapshot={snapshot} />
      <Reminders snapshot={snapshot} />
      <SettingsGroup>
        <NotifyRow />
      </SettingsGroup>
    </div>
  );
}

function NotifyRow() {
  const botId = useBotId();
  const notifies = useRoster()?.find((bot) => bot.botId === botId)?.notifies ?? true;
  return (
    <Row
      icon={<Bell />}
      label="Notify me when it writes"
      trailing={
        <Switch
          label="Notify me when it writes"
          checked={notifies}
          onChange={() => {
            placeBot(botId, { notifies: !notifies }).catch((error: unknown) => {
              toast.error(whyNot(error));
            });
          }}
        />
      }
    />
  );
}
