import { CirclePause } from '@droidex/icons';
import { useBot, useBotId } from '../../../features/bot/bot';
import { CountBadge } from '../../ui/Badge';
import { cn } from '../../ui/cn';
import { BotAvatar } from '../BotAvatar';
import { useBotFace } from '../botFaces';
import { readTime } from '../chat/chatTime';
import { MoodMark } from '../kit/MoodMark';
import type { BotActions } from './actions';
import { BotButton } from './BotButton';
import { BotMenu, type Placed } from './BotMenu';
import { useLastWords } from './lastWords';

const FACE = 40;

/** Paused, or what it is up to: one mark beside its name. */
export function StatusMark() {
  const { mood } = useBotFace();
  const paused = useBot((state) => state.snapshot?.paused ?? false);
  if (paused)
    return <CirclePause className="size-icon-sm shrink-0 text-muted" aria-label="Paused" />;
  return <MoodMark mood={mood} />;
}

export function BotRow({
  selected,
  actions,
  isFirst,
  pinned,
}: Placed & { selected: boolean; actions: BotActions }) {
  const botId = useBotId();
  const { loaded, name, look, mood, unread } = useBotFace();
  const words = useLastWords();
  return (
    <li className="group relative">
      <BotButton
        selected={selected}
        actions={actions}
        className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left"
      >
        <span data-flip={botId} className="flex shrink-0" style={{ height: FACE, width: FACE }}>
          {loaded && <BotAvatar look={look} mood={mood} size={FACE} followPointer={false} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-body-strong">{loaded ? name : 'Loading…'}</span>
            <StatusMark />
            {words.at !== undefined && (
              <span className="ml-auto shrink-0 text-caption tabular-nums text-muted group-focus-within:invisible group-hover:invisible phone:mr-7">
                {readTime(words.at)}
              </span>
            )}
          </span>
          <span className="mt-0.5 flex items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-body',
                unread > 0 ? 'text-primary' : 'text-muted',
              )}
            >
              {words.text}
            </span>
            {unread > 0 && (
              <CountBadge size="sm" tone="new">
                {unread}
              </CountBadge>
            )}
          </span>
        </span>
      </BotButton>
      <BotMenu isFirst={isFirst} pinned={pinned} actions={actions} className="right-2 top-1" />
    </li>
  );
}
