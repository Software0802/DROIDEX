import type { ReactNode } from 'react';
import { useBotId } from '../../../features/bot/bot';
import { cn } from '../../ui/cn';
import type { BotActions } from './actions';

/** A Bot's place in the list, which opens its chat. */
export function BotButton({
  selected,
  actions,
  className,
  children,
}: {
  selected: boolean;
  actions: BotActions;
  className: string;
  children: ReactNode;
}) {
  const botId = useBotId();
  return (
    <button
      type="button"
      aria-current={selected || undefined}
      onClick={() => {
        actions.onOpen(botId);
      }}
      className={cn(
        'transition-colors duration-quick',
        selected ? 'bg-active' : 'hover:bg-elevated',
        className,
      )}
    >
      {children}
    </button>
  );
}
