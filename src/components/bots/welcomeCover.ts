import { useSyncExternalStore } from 'react';
import { coverByWelcome, onBotChatOpen } from './botChatOpen';

/** What of the welcome covers the whole window. Without it, you meet in the bot's pane. */
type WelcomeCover = 'film' | 'steps' | null;

let welcome: WelcomeCover = null;

export function coverWithWelcome(cover: WelcomeCover): void {
  welcome = cover;
  coverByWelcome(cover !== null);
}

export function readWelcomeCover(): WelcomeCover {
  return welcome;
}

export function useWelcomeCover(): WelcomeCover {
  return useSyncExternalStore(onBotChatOpen, readWelcomeCover);
}
