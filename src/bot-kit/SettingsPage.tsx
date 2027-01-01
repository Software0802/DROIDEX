import type { BotSnapshot } from '@droidex/protocol';
import { accountUsage } from '../components/bots/accounts';
import { AccentPicker } from '../components/bots/chat/AccentPicker';
import { Notes } from '../components/bots/chat/Notes';
import { PermissionSettings } from '../components/bots/chat/PermissionSettings';
import { Reminders } from '../components/bots/chat/Reminders';
import { SkillSettings } from '../components/bots/chat/SkillSettings';
import { ThinksWith } from '../components/bots/chat/ThinksWith';
import { BotCard } from '../components/bots/kit/BotCard';
import { UsageList } from '../components/bots/UsageList';
import { Section, Specimen } from './Specimen';

export function SettingsPage({ snapshot }: { snapshot: BotSnapshot }) {
  return (
    <>
      <Section title="What it keeps for you" description="Each opens in the middle of the window.">
        <Specimen name="Reminders" from="bots/chat/Reminders.tsx">
          <Reminders snapshot={snapshot} />
        </Specimen>
        <Specimen name="Notes" from="bots/chat/Notes.tsx">
          <Notes snapshot={snapshot} />
        </Specimen>
      </Section>
      <Section title="What you can change" description="The accent colours your side of this kit.">
        <Specimen name="AccentPicker" from="bots/chat/AccentPicker.tsx">
          <AccentPicker snapshot={snapshot} />
        </Specimen>
        <Specimen name="ThinksWith" from="bots/chat/ThinksWith.tsx">
          <ThinksWith snapshot={snapshot} />
        </Specimen>
        <Specimen name="SkillSettings" from="bots/chat/SkillSettings.tsx">
          <SkillSettings />
        </Specimen>
        <Specimen name="PermissionSettings" from="bots/chat/PermissionSettings.tsx">
          <PermissionSettings snapshot={snapshot} />
        </Specimen>
      </Section>
      <Section title="What it uses">
        <Specimen name="UsageList" from="bots/UsageList.tsx">
          <BotCard label="Usage">
            <UsageList usage={accountUsage(snapshot)} share={snapshot.delegation.quotaShare} />
          </BotCard>
        </Specimen>
      </Section>
    </>
  );
}
