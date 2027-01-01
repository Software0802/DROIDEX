import { useRef, useState } from 'react';
import type { BotSnapshot } from '@droidex/protocol';
import { useBotClient } from '../../../features/bot/bot';
import { Switch } from '../../Switch';
import { Row } from '../../ui/Row';
import { keptText, ShareSlider } from '../kit/ShareSlider';
import { attempt, saveDelegation } from './act';
import { SettingsGroup } from './SettingsGroup';

/** The slider for how much of your plans the bot may use, and what that leaves you. */
export function ShareControl({ quotaShare }: { quotaShare: number }) {
  const bot = useBotClient();
  // Follows your hand, and is saved once you let go.
  const [dragged, setDragged] = useState<number | null>(null);
  const share = dragged ?? quotaShare;
  const letGoAt = useRef<number | null>(null);
  const settle = async () => {
    if (dragged === null) return;
    const saving = letGoAt.current !== null;
    letGoAt.current = dragged;
    // A second save over the same revision would be refused, so the one under way takes it on.
    if (saving) return;
    let saved: number;
    do {
      saved = letGoAt.current;
      if (saved !== bot.getState().snapshot?.delegation.quotaShare)
        await attempt(saveDelegation(bot, { quotaShare: saved }));
    } while (saved !== letGoAt.current);
    letGoAt.current = null;
    setDragged((current) => (current === saved ? null : current));
  };
  return (
    <>
      <ShareSlider
        share={share}
        onShare={setDragged}
        onSettle={() => {
          void settle();
        }}
      />
      <p className="flex justify-between pt-2 text-caption tabular-nums text-muted">
        <span>{share}%</span>
        <span>{keptText(share)}</span>
      </p>
    </>
  );
}

export function ShareSettings({ snapshot }: { snapshot: BotSnapshot }) {
  const bot = useBotClient();
  const { quotaShare, extraUsage, unmetered } = snapshot.delegation;
  return (
    <SettingsGroup title="Share of your plans">
      <div className="px-3 pb-2 pt-1">
        <ShareControl quotaShare={quotaShare} />
      </div>
      <Row
        label="Spend paid extra usage"
        trailing={
          <Switch
            label="Spend paid extra usage"
            checked={extraUsage}
            onChange={(next) => {
              void attempt(saveDelegation(bot, { extraUsage: next }));
            }}
          />
        }
      />
      <Row
        label="Use agents that show no usage"
        trailing={
          <Switch
            label="Use agents that show no usage"
            checked={unmetered}
            onChange={(next) => {
              void attempt(saveDelegation(bot, { unmetered: next }));
            }}
          />
        }
      />
    </SettingsGroup>
  );
}
