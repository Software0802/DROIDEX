import { useEffect } from 'react';
import { Bell, ChatText, Notebook } from '@droidex/icons';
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
import { attempt, whyNot } from './act';
import { openDialog } from './botUi';
import { Notes } from './Notes';
import { Reminders } from './Reminders';
import { SkillSettings } from './SkillSettings';
import { SettingsGroup } from './SettingsGroup';
import { ThinksWith } from './ThinksWith';
import { PermissionSettings } from './PermissionSettings';
import { ShareSettings } from './ShareSettings';
import { WhoDoesWhat } from './WhoDoesWhat';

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
      <SkillSettings key={botId} />
      <SettingsGroup>
        <PermissionSettings snapshot={snapshot} />
        <WhoDoesWhat snapshot={snapshot} />
      </SettingsGroup>
      <ShareSettings snapshot={snapshot} />
      <Notes snapshot={snapshot} />
      <Reminders snapshot={snapshot} />
      <SettingsGroup>
        <AskRow snapshot={snapshot} />
        <NotifyRow />
      </SettingsGroup>
    </div>
  );
}

function AskRow({ snapshot }: { snapshot: BotSnapshot }) {
  const bot = useBotClient();
  return (
    <Row
      icon={<ChatText />}
      label="Ask other bots for help"
      trailing={
        <Switch
          label="Ask other bots for help"
          checked={snapshot.asksBots}
          onChange={(on) => {
            void attempt(bot.setAsksBots(on));
          }}
        />
      }
    />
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
