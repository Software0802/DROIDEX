import { BotIdContext, useBotId } from '../../../features/bot/bot';
import type { BotRosterEntry } from '@droidex/protocol';
import { cn } from '../../ui/cn';
import { BotAvatar } from '../BotAvatar';
import { useBotFace } from '../botFaces';
import type { BotActions } from './actions';
import { BotButton } from './BotButton';
import { BotMenu, type Placed } from './BotMenu';
import { StatusMark } from './BotRow';
import { useLastWords } from './lastWords';

/** The fewer you pin, the larger they stand. */
const LAYOUT = [
  { columns: 1, size: 112 },
  { columns: 2, size: 92 },
  { columns: 3, size: 72 },
];

export function PinnedBots({
  bots,
  selected,
  actions,
}: {
  bots: readonly BotRosterEntry[];
  selected: string;
  actions: BotActions;
}) {
  const { columns, size } = LAYOUT[Math.min(bots.length, LAYOUT.length) - 1];
  return (
    <ul
      aria-label="Pinned"
      className="grid items-end gap-1 pt-2"
      style={{ gridTemplateColumns: `repeat(${String(columns)}, minmax(0, 1fr))` }}
    >
      {bots.map(({ botId, isFirst }) => (
        <BotIdContext.Provider key={botId} value={botId}>
          <PinnedBot
            isFirst={isFirst}
            pinned
            size={size}
            selected={botId === selected}
            actions={actions}
          />
        </BotIdContext.Provider>
      ))}
    </ul>
  );
}

function PinnedBot({
  size,
  selected,
  actions,
  isFirst,
  pinned,
}: Placed & { size: number; selected: boolean; actions: BotActions }) {
  const botId = useBotId();
  const { loaded, name, look, mood, unread } = useBotFace();
  const words = useLastWords();
  const speaks = !selected && words.text !== '' && (unread > 0 || mood === 'needs_you');
  return (
    <li className="group relative min-w-0">
      <BotButton
        selected={selected}
        actions={actions}
        className="flex w-full flex-col items-center rounded-xl pb-2.5"
      >
        {/* Its words never take the press meant for the menu above them. */}
        {speaks && (
          <span className="pin-speech pointer-events-none relative mt-2 rounded-lg bg-elevated px-2 py-1 text-left text-caption text-primary phone:pr-6">
            <span className="line-clamp-2">{words.text}</span>
          </span>
        )}
        <span
          data-flip={botId}
          className={cn('flex', speaks ? 'mt-3' : 'mt-6')}
          style={{ height: size, width: size }}
        >
          {loaded && <BotAvatar look={look} mood={mood} size={size} />}
        </span>
        <span className="mt-1.5 flex max-w-full items-center gap-1 px-1">
          <span className="min-w-0 truncate text-label">{loaded ? name : 'Loading…'}</span>
          {unread > 0 ? (
            <span
              role="img"
              aria-label={`${String(unread)} unread`}
              className="size-1.5 shrink-0 rounded-full bg-link"
            />
          ) : (
            <StatusMark />
          )}
        </span>
      </BotButton>
      <BotMenu isFirst={isFirst} pinned={pinned} actions={actions} className="right-1 top-1" />
    </li>
  );
}
