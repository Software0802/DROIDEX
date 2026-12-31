import { useSyncExternalStore } from 'react';

/** Names a Bot's chat among the app's own, on a card or a notification about it. */
export const BOT_CHAT = 'droidex-bot';

export const isBotChat = (id: string) => id.startsWith(BOT_CHAT);

// Whether the Bots fill the main pane, whose chat they show, and whether the welcome
// covers the window. Kept apart so the shell can read it without loading them.
let chatOpen = false;
let shown = BOT_CHAT;
let covering = false;
const listeners = new Set<() => void>();

function announce() {
  listeners.forEach((listener) => {
    listener();
  });
}

export function coverByWelcome(covers: boolean): void {
  covering = covers;
  announce();
}

export function isWelcomeCovering(): boolean {
  return covering;
}

/** Whose chat is shown, or the next to be: `BOT_CHAT`, a colon and the Bot's id. */
export function shownBotChat(): string {
  return shown;
}

export function chooseBotChat(chat: string): void {
  if (shown === chat) return;
  shown = chat;
  announce();
}

export function openBotChat(chat = shown): void {
  if (chatOpen && shown === chat) return;
  shown = chat;
  chatOpen = true;
  announce();
}

export function closeBotChat(): void {
  if (!chatOpen) return;
  chatOpen = false;
  announce();
}

export function isBotChatOpen(): boolean {
  return chatOpen;
}

export function onBotChatOpen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBotChatOpen(): boolean {
  return useSyncExternalStore(onBotChatOpen, isBotChatOpen);
}
