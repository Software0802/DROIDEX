import { createHash } from 'node:crypto';
import { lookFromId } from '@droidex/protocol';
import type { BotRecord } from './botStore.js';

export interface BotCreation {
  name: string;
  role: string;
}

export function botCreationKey(turn: string, { name, role }: BotCreation) {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([name, role]))
    .digest('hex');
  return { actionId: `create_bot:${turn}:${fingerprint}`, fingerprint };
}

export function configureCreatedBot(record: BotRecord, creator: Readonly<BotRecord>): void {
  record.profile.appearance = JSON.stringify(lookFromId(record.botId));
  if (creator.deletesBots === false) record.deletesBots = false;
  if (!creator.asksBots) delete record.asksBots;
  record.delegation.pins = [];
  record.delegation.depthModels = [];
  record.delegation.unmetered = false;
  record.delegation.quotaShare = Math.min(
    record.delegation.quotaShare,
    creator.delegation.quotaShare,
  );
  // Use the account the creator was using. The current Bot settings have no per-account allowlist.
  if (creator.home.settings) record.home.settings = structuredClone(creator.home.settings);
}
