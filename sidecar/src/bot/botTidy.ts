import { randomUUID } from 'node:crypto';
import { BOT_MEMORY_LIMIT, BOT_QUIET_REPLY, type BotMemory } from '@droidex/protocol';
import { COALESCE_MS, type BotHomeDelivery, type BotRecord } from './botStore.js';
import { queueForHome } from './commitments.js';

// The Bot tidies its own memory every so many days: a background turn of its
// own, in which its memory tools change a copy. The copy takes the notes' place
// only when that turn ends well, so a failed, stopped or cut-short one loses
// nothing. What it rewrote or dropped is kept, for the user to bring back.

type Item = BotMemory['items'][number];

/** Fewer notes than this hold nothing worth a model call. */
const MIN_ITEMS = 4;
/** One tidy-up changes or drops at most this share of the notes, */
const SHARE = 5;
/** and always as many as merging two takes: one rewritten, one forgotten. */
const MIN_CHANGES = 2;
const DAY_MS = 24 * 60 * 60_000;
const RETRY_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 12 * 60 * 60_000];
const TIDY_KEY = 'tidy';

const limitOf = (count: number) => Math.max(MIN_CHANGES, Math.floor(count / SHARE));

/** The notes of `before` that `after` changed or no longer has. */
function touched(before: readonly Item[], after: readonly Item[]): Item[] {
  const now = new Map(after.map((item) => [item.id, item.text]));
  return before.filter(({ id, text }) => now.get(id) !== text);
}

/** Takes a tidy-up's next step on its copy of the notes, or refuses it and leaves the copy. */
export function tidyStep<T>(
  memory: BotRecord['memory'],
  run: NonNullable<NonNullable<BotRecord['tidy']>['run']>,
  apply: (copy: BotRecord['memory']) => T,
): T {
  const copy = { ...memory, items: run.items };
  const value = apply(copy);
  requireTidyStep(memory.items, copy.items);
  run.items = copy.items;
  return value;
}

/** What the user wrote stays, and only so much changes. */
function requireTidyStep(before: readonly Item[], after: readonly Item[]): void {
  const changed = touched(before, after);
  if (changed.some(({ by }) => by === 'user'))
    throw new Error('The user wrote that note, so a tidy-up leaves it as it is.');
  const limit = limitOf(before.length);
  if (changed.length > limit)
    throw new Error(`This tidy-up may change or forget ${String(limit)} of your notes. Stop here.`);
}

/** Brings back what a tidy-up changed. A note the user has since written over stays theirs. */
function restored(current: readonly Item[], originals: readonly Item[]): Item[] {
  const saved = new Map(originals.map((item) => [item.id, item]));
  const kept = current.map((item) => {
    const original = saved.get(item.id);
    saved.delete(item.id);
    return original && item.by !== 'user' ? original : item;
  });
  return [...kept, ...saved.values()];
}

function isTidying({ tidy, inbox }: Readonly<BotRecord>): boolean {
  return tidy?.run !== undefined || inbox.some(({ source }) => source === 'tidy');
}

function nextDue(everyDays: number | undefined, now: number): number | undefined {
  return everyDays === undefined ? undefined : now + everyDays * DAY_MS;
}

function setDue(tidy: NonNullable<BotRecord['tidy']>, at: number | undefined): void {
  if (at === undefined) delete tidy.dueAt;
  else tidy.dueAt = at;
}

/** Counts the notes as tidied now, and waits for the next time. */
function complete(draft: BotRecord, now: number): void {
  const tidy = (draft.tidy ??= {});
  tidy.lastAt = now;
  tidy.ranOnRevision = draft.memory.revision;
  delete tidy.failures;
  delete tidy.run;
  setDue(tidy, nextDue(tidy.everyDays, now));
}

/** A due tidy-up, or one the user asked for: a turn for Home, unless there is nothing to do. */
export function startTidy(draft: BotRecord, now: number): void {
  if (isTidying(draft)) return;
  const tidy = (draft.tidy ??= {});
  const { items, revision } = draft.memory;
  // Nor when the user wrote every note, since none of those may change.
  const theirs = items.every(({ by }) => by === 'user');
  if (items.length < MIN_ITEMS || theirs || tidy.ranOnRevision === revision) {
    complete(draft, now);
    return;
  }
  delete tidy.dueAt;
  const limit = limitOf(items.length);
  queueForHome(
    draft,
    {
      id: randomUUID(),
      source: 'tidy',
      key: TIDY_KEY,
      at: now,
      text: `Time to tidy your memory, and do nothing else in this turn. Read it with memory_list. Merge notes that say the same thing (rewrite one with memory_save, then memory_forget the others), shorten wordy ones, and forget what is plainly out of date. Change or forget at most ${String(limit)} of your notes, counting every one you rewrite or forget. Never touch a note with "by": "user", and add no new note. Leave a note as it is when unsure. The user is not waiting for this, so end by saying ${BOT_QUIET_REPLY} and nothing else.`,
    },
    now + COALESCE_MS,
  );
}

/** Starts the copy the tidy-up works on, as its turn is claimed. */
export function claimTidy(draft: BotRecord, { deliveryId, itemIds }: BotHomeDelivery): void {
  if (!draft.inbox.some(({ id, source }) => source === 'tidy' && itemIds.includes(id))) return;
  const { items, userRevision } = draft.memory;
  (draft.tidy ??= {}).run = { deliveryId, userRevision, items: structuredClone(items) };
}

/**
 * The turn ended well: its copy takes the notes' place. Not when the user edited
 * them or paused the Bot meanwhile, which leaves them as they are.
 */
export function finishTidy(draft: BotRecord, now: number): void {
  const tidy = draft.tidy;
  const run = tidy?.run;
  if (!tidy || !run) return;
  if (draft.paused || draft.memory.userRevision !== run.userRevision) {
    delete tidy.run;
    // A paused Bot's comes once it is resumed.
    setDue(tidy, draft.paused ? now : nextDue(tidy.everyDays, now));
    return;
  }
  const originals = touched(draft.memory.items, run.items);
  if (originals.length > 0) {
    tidy.undo = originals;
    draft.memory.items = run.items;
    draft.memory.revision += 1;
  }
  complete(draft, now);
}

/** The turn failed, was stopped or was cut short. One on a schedule is tried again later. */
export function failTidy(draft: BotRecord, now: number): void {
  const tidy = draft.tidy;
  if (!tidy?.run) return;
  delete tidy.run;
  tidy.failures = (tidy.failures ?? 0) + 1;
  const wait = RETRY_MS[Math.min(tidy.failures, RETRY_MS.length) - 1];
  setDue(tidy, tidy.everyDays === undefined ? undefined : now + wait);
}

/** The user's schedule: every so many days counted from now, or never. */
export function setTidySchedule(draft: BotRecord, everyDays: number | null, now: number): void {
  const tidy = (draft.tidy ??= {});
  if (everyDays === null) {
    delete tidy.everyDays;
    delete tidy.dueAt;
    delete tidy.failures;
    // One that waits for its turn is off too.
    draft.inbox = draft.inbox.filter(({ source }) => source !== 'tidy' || tidy.run !== undefined);
    return;
  }
  tidy.everyDays = everyDays;
  if (!isTidying(draft)) tidy.dueAt = nextDue(everyDays, now);
}

export function undoTidy(draft: BotRecord): void {
  const tidy = draft.tidy;
  if (!tidy?.undo) throw new Error('There is no tidy-up to undo.');
  const items = restored(draft.memory.items, tidy.undo);
  if (items.reduce((size, { text }) => size + text.length, 0) > BOT_MEMORY_LIMIT)
    throw new Error('The notes are too full to bring them back. Remove some first.');
  delete tidy.undo;
  draft.memory.items = items;
  draft.memory.revision += 1;
  // The running Home hears of it, and the next tidy-up leaves what was brought back.
  draft.memory.userRevision += 1;
  tidy.ranOnRevision = draft.memory.revision;
}

/** What Customize shows of it. */
export function tidyView(bot: Readonly<BotRecord>) {
  const { everyDays, dueAt, lastAt, failures, undo } = bot.tidy ?? {};
  return {
    ...(everyDays !== undefined && { everyDays }),
    ...(dueAt !== undefined && { nextAt: dueAt }),
    ...(lastAt !== undefined && { lastAt }),
    ...(isTidying(bot) && { running: true as const }),
    ...(failures !== undefined && { failed: true as const }),
    ...(undo && { undo: true as const }),
  };
}
