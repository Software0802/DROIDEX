import { isActiveChildIntent, type BotDecision, type BotRecord } from './botStore.js';
import { hasOneOnItsWay } from './childDeliveries.js';
import { newsForHome, newsForOwners } from './homeNews.js';
import { owesReport } from './views.js';

export type BotRemoval = Extract<BotDecision['subject'], { kind: 'delete-bot' }>;
export type BotRemovalOutcome = { deleted: true } | { denied: true } | { invalidated: string };

export const DELETION_DISABLED = 'Deleting Bots is turned off in Permissions.';
export const TARGET_BUSY = 'That Bot has work in progress or waiting to run.';

export function hasWorkToKeep(bot: Readonly<BotRecord>): boolean {
  return (
    bot.home.busy ||
    bot.home.queued.length > 0 ||
    bot.delivery !== undefined ||
    (bot.asks?.length ?? 0) > 0 ||
    (bot.helps?.length ?? 0) > 0 ||
    newsForHome(bot).length > 0 ||
    newsForOwners(bot).size > 0 ||
    bot.intents.some(
      (intent) =>
        intent.child &&
        isActiveChildIntent(intent) &&
        (intent.state === 'queued' ||
          owesReport(bot, intent.child) ||
          hasOneOnItsWay(bot.intents, intent.child.appSessionId)),
    )
  );
}
