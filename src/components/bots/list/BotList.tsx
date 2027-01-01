import { useRef, useState } from 'react';
import { Plus } from '@droidex/icons';
import type { BotRosterEntry } from '@droidex/protocol';
import { BotIdContext } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { SectionHeader } from '../../ui/SectionHeader';
import { BOT_CHAT, openBotChat } from '../botChatOpen';
import { setBotUiOf } from '../chat/botUi';
import { pin, type BotActions } from './actions';
import { BotRow } from './BotRow';
import { NewBotDialog } from './NewBotDialog';
import { PinnedBots } from './PinnedBots';
import { RemoveBotDialog } from './RemoveBotDialog';
import { useFlip } from './useFlip';

/** Every Bot you have: the pinned ones large on top, the rest as rows. */
export function BotList({
  roster,
  selected,
  onOpened,
}: {
  roster: readonly BotRosterEntry[];
  selected: string;
  /** You pressed a Bot, or made one. */
  onOpened: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const pinned = roster
    .filter((bot) => bot.pinnedAt !== null)
    .sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0));
  const rest = roster.filter((bot) => bot.pinnedAt === null);
  const noteFaces = useFlip(list, pinned.map(({ botId }) => botId).join());
  const first = roster.find(({ isFirst }) => isFirst);

  const open = (botId: string) => {
    openBotChat(`${BOT_CHAT}:${botId}`);
    onOpened();
  };
  const actions: BotActions = {
    onOpen: open,
    onSettings: (botId) => {
      open(botId);
      setBotUiOf(botId, { panel: { open: true, tab: 'customize', page: { kind: 'about' } } });
    },
    onTogglePin: (botId, on) => {
      noteFaces();
      pin(botId, on);
    },
    onRemove: setRemoving,
  };

  return (
    <section aria-label="Bots" className="flex size-full flex-col bg-surface">
      <header className="window-strip flex shrink-0 items-center justify-between pl-5 pr-3">
        <h1 className="text-heading">Bots</h1>
        <Button
          variant="ghost"
          size="sm"
          icon={Plus}
          aria-label="New bot"
          disabled={!first}
          onClick={() => {
            setCreating(true);
          }}
        />
      </header>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {pinned.length > 0 ? (
          <PinnedBots bots={pinned} selected={selected} actions={actions} />
        ) : (
          <p className="px-3 pb-2 pt-3 text-caption text-muted">
            Pin the bots you talk to most. They stand here, large.
          </p>
        )}
        {rest.length > 0 && (
          <SectionHeader
            inset
            title="All bots"
            action={<span className="text-caption tabular-nums text-muted">{rest.length}</span>}
          />
        )}
        <ul>
          {rest.map(({ botId, isFirst, error }) =>
            error === undefined ? (
              <BotIdContext.Provider key={botId} value={botId}>
                <BotRow
                  isFirst={isFirst}
                  pinned={false}
                  selected={botId === selected}
                  actions={actions}
                />
              </BotIdContext.Provider>
            ) : (
              <li key={botId} className="px-3 py-2.5 text-caption text-danger">
                A bot could not be read: {error}
              </li>
            ),
          )}
        </ul>
      </div>
      {creating && first && (
        <BotIdContext.Provider value={first.botId}>
          <NewBotDialog
            onClose={() => {
              setCreating(false);
            }}
            onCreated={(botId) => {
              setCreating(false);
              open(botId);
            }}
          />
        </BotIdContext.Provider>
      )}
      {removing !== null && (
        <BotIdContext.Provider value={removing}>
          <RemoveBotDialog
            onClose={() => {
              setRemoving(null);
            }}
          />
        </BotIdContext.Provider>
      )}
    </section>
  );
}
