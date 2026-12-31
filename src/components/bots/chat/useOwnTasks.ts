import { useBotId } from '../../../features/bot/bot';
import { useRoster } from '../../../features/bot/bots';
import { useBotTasks } from '../../../features/suggestions/useSuggestedTasks';

/** The suggested tasks of the Bot on show. What names no Bot is the first one's. */
export function useOwnTasks(): ReturnType<typeof useBotTasks> {
  const botId = useBotId();
  const isFirst = useRoster()?.some((bot) => bot.botId === botId && bot.isFirst) ?? false;
  const all = useBotTasks();
  return {
    ...all,
    tasks: all.tasks.filter((task) => (task.botId ? task.botId === botId : isFirst)),
  };
}
