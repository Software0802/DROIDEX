import { useBot } from '../../../features/bot/bot';
import { isOpen } from '../chat/doing';

/** The last thing said in the Bot's chat, or what it is asking you, and when. */
export function useLastWords(): { text: string; at: number | undefined } {
  const message = useBot((state) =>
    [...state.homeMessages, ...state.homeSending].findLast(
      (one) => one.kind === 'user' || one.kind === 'bot',
    ),
  );
  const asks = useBot((state) => state.snapshot?.decisions.find(isOpen));
  if (asks) {
    const { subject } = asks;
    const text = subject.kind === 'user-choice' ? subject.question : 'Needs your approval';
    return { text, at: asks.createdAt };
  }
  if (!message) return { text: '', at: undefined };
  return {
    text: message.kind === 'user' ? `You: ${message.text}` : message.text,
    at: message.at,
  };
}
