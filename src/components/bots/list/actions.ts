import { placeBot } from '../../../features/bot/bots';
import { toast } from '../../../lib/toast';
import { whyNot } from '../chat/act';

export interface BotActions {
  onOpen: (botId: string) => void;
  onSettings: (botId: string) => void;
  onTogglePin: (botId: string, pinned: boolean) => void;
  onRemove: (botId: string) => void;
}

export function pin(botId: string, pinned: boolean): void {
  placeBot(botId, { pinned }).catch((error: unknown) => {
    toast.error(whyNot(error));
  });
}
