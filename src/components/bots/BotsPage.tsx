import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowLeft } from '@droidex/icons';
import { BotIdContext } from '../../features/bot/bot';
import { useRoster } from '../../features/bot/bots';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { Spinner } from '../ui/Spinner';
import { BOT_CHAT, onBotChatOpen, shownBotChat } from './botChatOpen';
import { useBotFace } from './botFaces';
import BotChat from './chat/BotChat';
import { BotList } from './list/BotList';

const COLUMN_PX = 300;

/** The Bots, filling the main pane: your list of them, and the chat with the one you picked. */
export default function BotsPage({ phoneNav }: { phoneNav?: ReactNode }) {
  const roster = useRoster();
  const chat = useSyncExternalStore(onBotChatOpen, shownBotChat);
  const { phone } = useViewportLayout();
  // On a phone the list and the chat take turns.
  const [listShown, setListShown] = useState(false);
  const first = roster?.find(({ isFirst }) => isFirst)?.botId;
  // Until you have met DROIDEX's own, it is all there is.
  const { met } = useBotFace(first);
  const shown = roster?.find(({ botId }) => chat === `${BOT_CHAT}:${botId}`);

  if (!roster || !shown)
    return (
      <div
        role="status"
        aria-label="Loading your bots"
        className="relative grid flex-1 place-items-center"
      >
        <Spinner className="size-icon-md animate-spin text-muted" aria-hidden="true" />
        {phoneNav && <div className="absolute left-0 top-0 px-2 pt-safe">{phoneNav}</div>}
      </div>
    );

  const listed = met && (!phone || listShown);
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {listed && (
        <div
          className={cn('relative flex min-h-0 shrink-0 flex-col', phone && 'w-full pt-safe')}
          style={phone ? undefined : { width: COLUMN_PX }}
        >
          {phone && phoneNav && (
            <div className="window-strip flex items-center px-2">{phoneNav}</div>
          )}
          <div className="min-h-0 flex-1">
            <BotList
              roster={roster}
              selected={shown.botId}
              onOpened={() => {
                setListShown(false);
              }}
            />
          </div>
        </div>
      )}
      {!(phone && listed) &&
        (shown.error === undefined ? (
          <BotIdContext.Provider key={shown.botId} value={shown.botId}>
            <BotChat
              phoneNav={
                phone && (
                  <>
                    {phoneNav}
                    <Button
                      variant="ghost"
                      icon={ArrowLeft}
                      aria-label="All bots"
                      onClick={() => {
                        setListShown(true);
                      }}
                    />
                  </>
                )
              }
            />
          </BotIdContext.Provider>
        ) : (
          <p role="alert" className="m-auto max-w-md px-6 text-body text-danger">
            This bot could not be read: {shown.error}
          </p>
        ))}
    </div>
  );
}
