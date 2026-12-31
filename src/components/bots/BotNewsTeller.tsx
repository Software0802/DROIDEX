import { useCallback, useEffect, useRef, useState } from 'react';
import { useBotClient, useBotId } from '../../features/bot/bot';
import { isChatSeen, openChat } from '../../hooks/useFinishNotifications';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { notify } from '../../lib/desktop';
import { isAppInForeground } from '../../lib/appFocus';
import { loadFinishNotificationSettings, noticePlace } from '../../lib/finishNotifications';
import { dismissChatCards, pushChatCard } from '../../lib/toast';
import { BotAvatar } from './BotAvatar';
import { BOT_CHAT } from './botChatOpen';
import { newsSince } from './botNews';
import { readBotFace, useBotFace } from './botFaces';
import { isOpen } from './chat/doing';
import { facePicture } from './facePicture';

/** Past 48px the avatar takes the large pictures, which a notification has no use for. */
const DRAWN_AT_PX = 48;

/**
 * Tells you what a Bot says, asks or runs into while its chat is not on
 * screen, by the same settings as every other chat: a card in the window, or a
 * notification while the window is in the background.
 */
export function BotNewsTeller() {
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  const client = useBotClient();
  const botId = useBotId();
  const chat = `${BOT_CHAT}:${botId}`;
  const { look } = useBotFace();
  const picture = useRef<string>(undefined);
  const [drawnLook, setDrawnLook] = useState<typeof look | null>(null);
  const keepPicture = useCallback(
    async (drawing: SVGSVGElement) => {
      // Without one a notification shows the app's icon, as every other does.
      picture.current = await facePicture(drawing).catch(() => undefined);
      setDrawnLook(look);
    },
    [look],
  );

  useEffect(() => {
    let heard = client.getState();
    const dismiss = () => {
      dismissChatCards((card) => card.appSessionId === chat);
    };
    const stop = client.subscribe(() => {
      const before = heard;
      heard = client.getState();
      if (!heard.snapshot?.decisions.some(isOpen))
        dismissChatCards((card) => card.appSessionId === chat && card.status !== undefined);
      const news = newsSince(before, heard);
      if (!news) return;
      const settings = loadFinishNotificationSettings();
      const place = noticePlace(settings, isChatSeen(store.getState(), chat), isAppInForeground());
      const { name } = readBotFace(botId);
      if (place === 'card') {
        pushChatCard(name, {
          appSessionId: chat,
          from: { face: <Face botId={botId} /> },
          body: news.body,
          ...(news.needsYou ? { status: 'input' as const } : {}),
          open: () => {
            openChat(store.getState(), dispatch, chat);
          },
        });
      } else if (place === 'banner') {
        notify(name, news.body, {
          silent: !settings.playSound,
          appSessionId: chat,
          picture: picture.current,
        }).catch(() => undefined);
      }
    });
    return () => {
      stop();
      dismiss();
    };
  }, [botId, chat, client, dispatch, store]);

  if (drawnLook === look) return null;
  // On the page only until it is drawn, as a notification takes a picture.
  return (
    <span className="pointer-events-none fixed left-0 top-0 opacity-0" aria-hidden="true">
      <BotAvatar
        look={look}
        mood="idle"
        size={DRAWN_AT_PX}
        followPointer={false}
        onDrawn={keepPicture}
      />
    </span>
  );
}

/** As it is now, not as it was when the card came up. */
function Face({ botId }: { botId: string }) {
  const { look, mood } = useBotFace(botId);
  return (
    <span className="mt-1 flex">
      <BotAvatar look={look} mood={mood} size={40} botId={botId} cutout="var(--raised)" />
    </span>
  );
}
