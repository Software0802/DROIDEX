import { useEffect } from 'react';
import type { BotRosterEntry, BotSnapshot } from '@droidex/protocol';
import { BotIdContext, useBot, useBotClient, useBotId } from '../../features/bot/bot';
import { clientOf, loadRoster, useRoster } from '../../features/bot/bots';
import { BotClientError, type BotClient, type BotClientState } from '../../features/bot/client';
import { useStoreSelector } from '../../hooks/useStore';
import { isAppInForeground } from '../../lib/appFocus';
import { preloadLazySurface } from '../../lib/chunkPreloader';
import { getLocalStorage } from '../../lib/localStorage';
import { accountUsage, withLastReading, type AccountUsage } from './accounts';
import { BOT_CHAT, chooseBotChat, isBotChatOpen, onBotChatOpen, shownBotChat } from './botChatOpen';
import { publishBotFace, readBotFace, subscribeBotFaces } from './botFaces';
import { BotNewsTeller } from './BotNewsTeller';
import { publishBotStatus, readBotStatus, useBotStatus } from './botStatus';
import { reactBot } from './botReactions';
import { gladUntil, hasMet, lookOf, moodOf, nameOf } from './botView';
import { readBotUiOf, setBotUiOf, type BotUi } from './chat/botUi';
import { sameLook } from './chat/curatedLooks';
import { rememberBot, rememberUsage } from './lastKnown';
import { appSteps, doingOf, isOnPage, STEADY_MS, type Doing } from './chat/doing';
import { BotWelcomeLayer } from './welcome/BotWelcomeLayer';

const READ_KEY = 'droidex-bot-read-up-to';
const USAGE_AGE_MS = 5 * 60_000;
/** The first reading can miss an agent that is still starting, so the second comes sooner. */
const FIRST_USAGE_AGE_MS = 60_000;

/**
 * The Bots while their chats are closed: loads them, keeps the sidebar row and
 * their faces current, and tells you what they said when you are away.
 */
export default function BotHost({ welcome }: { welcome: boolean }) {
  const { loaded, met, name, look, usage } = useBotStatus();
  const roster = useRoster();
  const first = roster?.find(({ isFirst }) => isFirst)?.botId;
  useLoadRoster();
  useEffect(() => {
    if (!roster || !first) return;
    const shown = shownBotChat();
    if (!roster.some(({ botId }) => shown === `${BOT_CHAT}:${botId}`))
      chooseBotChat(`${BOT_CHAT}:${first}`);
  }, [roster, first]);
  useEffect(rememberBot, [met, name, look]);
  useEffect(rememberUsage, [loaded, usage]);
  useEffect(() => {
    if (first) return followSidebar(clientOf(first), roster);
  }, [first, roster]);
  useEffect(() => {
    if (first) return keepUsageFresh(clientOf(first));
  }, [first]);
  // Their chat is at hand before you first press their row.
  useEffect(() => {
    if (loaded) preloadLazySurface('botChat');
  }, [loaded]);
  if (!roster) return null;
  return (
    <>
      {roster.map(
        (entry) =>
          entry.error === undefined && (
            <BotIdContext.Provider key={entry.botId} value={entry.botId}>
              <BotLife isFirst={entry.isFirst} notifies={entry.notifies} />
            </BotIdContext.Provider>
          ),
      )}
      {welcome && loaded && first && (
        <BotIdContext.Provider value={first}>
          <BotWelcomeLayer />
        </BotIdContext.Provider>
      )}
    </>
  );
}

/** One Bot, kept loaded and followed. */
function BotLife({ isFirst, notifies }: { isFirst: boolean; notifies: boolean }) {
  const botId = useBotId();
  const client = useBotClient();
  const loaded = useBot((state) => state.snapshot !== null);
  useLoadBot();
  useEffect(() => followStatus(client, botId, isFirst), [client, botId, isFirst]);
  return loaded && notifies ? <BotNewsTeller /> : null;
}

/** Reads the list again each time DROIDEX is reached. */
function useLoadRoster() {
  const connected = useStoreSelector((state) => state.connection === 'connected');
  useEffect(() => {
    if (!connected) return;
    let looking = true;
    const look = () => {
      loadRoster().catch(() => {
        if (looking) setTimeout(look, 5000);
      });
    };
    look();
    return () => {
      looking = false;
    };
  }, [connected]);
}

/** If it cannot start, its chat says why. */
function useLoadBot() {
  const client = useBotClient();
  const connected = useStoreSelector((state) => state.connection === 'connected');
  const found = useBot((state) => state.snapshot !== null);
  useEffect(() => {
    if (!connected || found) return;
    let looking = true;
    // It answers once every harness has been checked, which can outlast a request.
    const look = () => {
      client.refresh().catch((error: unknown) => {
        if (looking && error instanceof BotClientError && error.code === 'timeout') look();
      });
    };
    look();
    return () => {
      looking = false;
    };
  }, [client, connected, found]);
  useEffect(() => {
    if (found) client.readHome().catch(() => undefined);
  }, [client, found]);
}

/** DROIDEX's own Bot keeps the key it had when it was the only one. */
const readKey = (botId: string, isFirst: boolean) => (isFirst ? READ_KEY : `${READ_KEY}:${botId}`);

function readUpTo(key: string): number {
  return Number(getLocalStorage()?.getItem(key) ?? 0);
}

function markRead(key: string, at: number) {
  try {
    getLocalStorage()?.setItem(key, String(at));
  } catch {
    // Storage is full or denied: it counts as unread again next launch.
  }
}

/** Once at a page, it is at it until the turn ends: words of its own in between do not end that. */
function followPage(botId: string, state: BotClientState) {
  const { browsing } = readBotUiOf(botId);
  if (!state.snapshot?.home.busy) {
    if (browsing?.live) setBotUiOf(botId, { browsing: { ...browsing, live: false } });
  } else if (!browsing?.live && isOnPage(state))
    setBotUiOf(botId, { browsing: { since: Date.now(), live: true } });
}

/** Keeps the steps it took in apps this turn: words of its own clear the live rows before them. */
function followApp(botId: string, { snapshot, homeLive }: BotClientState) {
  const { inApp } = readBotUiOf(botId);
  if (!snapshot?.home.busy) {
    if (inApp?.live) setBotUiOf(botId, { inApp: { ...inApp, live: false } });
    return;
  }
  const latest = appSteps(homeLive);
  const {
    since,
    steps,
  }: Omit<NonNullable<BotUi['inApp']>, 'live'> = inApp?.live
    ? inApp
    : { since: Date.now(), steps: [] };
  // Most changes are to its words, which leave these rows as they were.
  if (latest.every((step) => steps.includes(step))) return;
  const renewed = new Set(latest.map(({ id }) => id));
  const earlier = steps.filter(({ id }) => !renewed.has(id));
  setBotUiOf(botId, { inApp: { since, live: true, steps: [...earlier, ...latest] } });
}

function followStatus(client: BotClient, botId: string, isFirst: boolean): () => void {
  let seen = client.getState();
  let doing = doingOf(seen);
  let later: number | undefined;
  let cheered = 0;
  const chat = `${BOT_CHAT}:${botId}`;
  const publish = () => {
    const { snapshot, homeMessages } = seen;
    if (!snapshot) return;
    const its = homeMessages.filter((message) => message.kind === 'bot');
    const latest = its.at(-1)?.at ?? 0;
    const key = readKey(botId, isFirst);
    const read = readUpTo(key);
    const onScreen = isBotChatOpen() && shownBotChat() === chat;
    if (onScreen && isAppInForeground() && latest > read) markRead(key, latest);
    const previous = readBotFace(botId);
    const look = lookOf(snapshot);
    const mood = moodOf(snapshot, doing);
    window.clearTimeout(later);
    if (mood === 'done') {
      const until = gladUntil(snapshot);
      if (previous.loaded && until > cheered) reactBot(botId, { kind: 'hop' });
      cheered = until;
      later = window.setTimeout(publish, until - Date.now());
    }
    publishBotFace(botId, {
      loaded: true,
      met: hasMet(snapshot),
      name: nameOf(snapshot),
      chat: snapshot.home.activeAppSessionId,
      // The same face keeps its identity, so nothing that draws it starts over.
      look: previous.loaded && sameLook(look, previous.look) ? previous.look : look,
      mood,
      unread: onScreen ? 0 : its.filter(({ at }) => at > read).length,
    });
  };
  publish();
  let wanted = doing;
  let settle: number | undefined;
  const follow = (next: Doing | null) => {
    // The rows of one step stream by, and must not start its wait over.
    if (next === wanted) return;
    wanted = next;
    window.clearTimeout(settle);
    const show = () => {
      doing = next;
      publish();
    };
    if (doing && next && next !== 'typing') settle = window.setTimeout(show, STEADY_MS);
    else show();
  };
  const stops = [
    client.subscribe(() => {
      const { snapshot, homeMessages } = seen;
      seen = client.getState();
      follow(doingOf(seen));
      followPage(botId, seen);
      followApp(botId, seen);
      // Its live rows change nothing else of this.
      if (seen.snapshot !== snapshot || seen.homeMessages !== homeMessages) publish();
    }),
    onBotChatOpen(publish),
  ];
  window.addEventListener('focus', publish);
  return () => {
    stops.forEach((stop) => {
      stop();
    });
    window.removeEventListener('focus', publish);
    window.clearTimeout(later);
    window.clearTimeout(settle);
  };
}

/** The sidebar row wears DROIDEX's own face, counts every Bot's texts, and shows your plans. */
function followSidebar(first: BotClient, roster: readonly BotRosterEntry[]): () => void {
  let quota: BotSnapshot['quota'] | undefined;
  let usage: AccountUsage[] = [];
  const publish = () => {
    const { snapshot } = first.getState();
    const face = readBotFace(first.botId);
    if (!snapshot || !face.loaded) return;
    if (snapshot.quota !== quota) {
      quota = snapshot.quota;
      usage = withLastReading(accountUsage(snapshot), readBotStatus().usage);
    }
    publishBotStatus({
      ...face,
      botId: first.botId,
      unread: roster.reduce((sum, { botId }) => sum + readBotFace(botId).unread, 0),
      usage,
      share: snapshot.delegation.quotaShare,
    });
  };
  publish();
  const stops = [first.subscribe(publish), subscribeBotFaces(publish)];
  return () => {
    stops.forEach((stop) => {
      stop();
    });
  };
}

/** Your plans are used elsewhere too, so what the sidebar shows is read again now and then. */
function keepUsageFresh(client: BotClient): () => void {
  let readAt = Date.now();
  let age = FIRST_USAGE_AGE_MS;
  const again = () => {
    if (!readBotStatus().loaded || document.hidden || Date.now() - readAt < age) return;
    readAt = Date.now();
    age = USAGE_AGE_MS;
    client.refresh().catch(() => undefined);
  };
  const timer = setInterval(again, 60_000);
  window.addEventListener('focus', again);
  return () => {
    clearInterval(timer);
    window.removeEventListener('focus', again);
  };
}
