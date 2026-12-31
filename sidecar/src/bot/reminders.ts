import type { BotReminder, BotReminderRepeat } from '@droidex/protocol';
import { botName, type BotRecord, type BotWatch } from './botStore.js';

type TimeWatch = Extract<BotWatch, { kind: 'time' }>;
type Routine = NonNullable<TimeWatch['repeat']>;

const MINUTE_MS = 60_000;

/** What comes back every so many minutes, or at the local time of day that `at` has. */
export function routine(at: number, repeat: BotReminderRepeat): Routine {
  if (typeof repeat === 'number') return { everyMinutes: repeat };
  const first = new Date(at);
  return { every: repeat, minute: first.getHours() * 60 + first.getMinutes() };
}

function repeatOf(repeat: Routine): BotReminderRepeat {
  return 'everyMinutes' in repeat ? repeat.everyMinutes : repeat.every;
}

/** When a reminder is due after `now`, unless this was its last time. */
export function nextTime({ at, repeat, until }: TimeWatch, now: number): number | undefined {
  const next = repeat && nextOccurrence(at, repeat, now);
  return next === undefined || (until !== undefined && next > until) ? undefined : next;
}

/** How often a reminder comes back and when it stops, in words. */
export function rhythmNote({ repeat, until }: TimeWatch): string {
  if (!repeat) return '';
  const rhythm =
    'everyMinutes' in repeat ? `every ${String(repeat.everyMinutes)} minutes` : repeat.every;
  return ` (${rhythm}${until === undefined ? '' : ` until ${localTime(until)}`})`;
}

/** The routine's next time after `now`. A computer that was off or asleep gets one, not each it missed. */
export function nextOccurrence(at: number, repeat: Routine, now: number): number {
  if ('everyMinutes' in repeat) {
    const step = repeat.everyMinutes * MINUTE_MS;
    return at + step * (Math.floor((now - at) / step) + 1);
  }
  const { every, minute } = repeat;
  const next = new Date(at);
  const step = every === 'weekly' ? 7 : 1;
  const isWeekend = () => next.getDay() === 0 || next.getDay() === 6;
  do {
    next.setDate(next.getDate() + step);
    // Set for each day, since a clock change can move the time on one day only.
    next.setHours(0, minute, 0, 0);
  } while (next.getTime() <= now || (every === 'weekdays' && isWeekend()));
  return next.getTime();
}

export function reminderKey(watchId: string): string {
  return `watch:${watchId}`;
}

/** A time of day the user picked for one that comes back. */
export interface ReminderSchedule {
  repeat: Extract<BotReminderRepeat, string>;
  minute: number;
}

/** The first time after `now` at that minute, on the day of `from` or a later one. */
function firstAt({ repeat, minute }: ReminderSchedule, from: number, now: number): number {
  const first = new Date(from);
  first.setHours(0, minute, 0, 0);
  const at = first.getTime();
  const isWeekend = first.getDay() === 0 || first.getDay() === 6;
  if (at > now && !(repeat === 'weekdays' && isWeekend)) return at;
  return nextOccurrence(at, { every: repeat, minute }, now);
}

/** The reminder the user names. */
export function timeWatch({ watches }: Pick<BotRecord, 'watches'>, id: string): TimeWatch {
  const watch = watches.find((item) => item.watchId === id);
  if (watch?.kind !== 'time') throw new Error('That reminder is no longer set.');
  return watch;
}

/** Writes the user's new reminder, or their new words and times for one that is set. */
export function saveUserReminder(
  draft: BotRecord,
  { id, text, schedule }: { id: string; text: string; schedule?: ReminderSchedule },
  now: number,
): TimeWatch {
  const known = draft.watches.find((watch) => watch.watchId === id);
  if (!known) {
    if (!schedule) throw new Error('Say when it should come.');
    const at = firstAt(schedule, now, now);
    const watch: TimeWatch = {
      watchId: id,
      kind: 'time',
      at,
      repeat: routine(at, schedule.repeat),
      reason: text,
      state: 'active',
      createdAt: now,
    };
    draft.watches.push(watch);
    return watch;
  }
  const watch = timeWatch(draft, id);
  if (watch.reason !== text) {
    watch.reason = text;
    delete watch.title;
  }
  if (schedule) {
    // A weekly one stays on its day of the week.
    const isWeekly =
      schedule.repeat === 'weekly' &&
      watch.repeat !== undefined &&
      'every' in watch.repeat &&
      watch.repeat.every === 'weekly';
    watch.at = firstAt(schedule, isWeekly ? watch.at : now, now);
    watch.repeat = routine(watch.at, schedule.repeat);
    delete watch.until;
    if (watch.state === 'due') watch.state = 'active';
    dropDue(draft, id);
  }
  return watch;
}

/** The user's switch. Turned on again it counts from now, and makes up for nothing it missed. */
export function switchReminder(draft: BotRecord, id: string, on: boolean, now: number): void {
  const watch = timeWatch(draft, id);
  if (!on) {
    watch.state = 'off';
    dropDue(draft, id);
    return;
  }
  if (watch.state !== 'off') return;
  if (watch.at <= now) {
    const next = nextTime(watch, now);
    if (next === undefined) throw new Error('Its time has passed. Give it a new one.');
    watch.at = next;
  }
  watch.state = 'active';
}

/** Takes back what came due of a reminder that Home has not been given yet. */
function dropDue(draft: BotRecord, watchId: string): void {
  const key = reminderKey(watchId);
  draft.inbox = draft.inbox.filter((item) => item.key !== key);
}

/** Takes reminders away, and what came due of them that Home has not been given yet. */
export function removeReminders(
  draft: BotRecord,
  matches: (watch: Extract<BotWatch, { kind: 'time' }>) => boolean,
): void {
  const keys = new Set<string>();
  draft.watches = draft.watches.filter((watch) => {
    if (watch.kind !== 'time' || !matches(watch)) return true;
    keys.add(reminderKey(watch.watchId));
    return false;
  });
  draft.inbox = draft.inbox.filter(({ key }) => key === undefined || !keys.has(key));
}

/** What Bot set itself to come back to, and what came due that it does not have yet, the next one first. */
export function reminderRows({ watches }: Pick<BotRecord, 'watches'>): BotReminder[] {
  return watches
    .flatMap((watch) => {
      if (watch.kind !== 'time') return [];
      const { watchId: id, at, repeat, until, title, reason: text, commitmentId, state } = watch;
      return [
        {
          id,
          at,
          ...(title && { title }),
          text,
          ...(repeat && { repeat: repeatOf(repeat) }),
          ...(until !== undefined && { until }),
          ...(commitmentId && { commitmentId }),
          ...(state === 'off' && { off: true as const }),
        },
      ];
    })
    .sort((left, right) => left.at - right.at);
}

/** Whose reminders are still to come, how many, and when the next one is. */
export interface RemindersAhead {
  from: string;
  count: number;
  next: number;
}

/** The reminders still to come. A paused Bot gives none. */
export function remindersAhead(bot: Readonly<BotRecord>): RemindersAhead | undefined {
  const rows = reminderRows(bot).filter(({ off }) => !off);
  if (bot.paused || rows.length === 0) return undefined;
  return { from: botName(bot), count: rows.length, next: rows[0].at };
}

/** A time as the user's clock shows it, with its zone. */
export function localTime(time: number): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const shown = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short' });
  return `${shown.format(time)} (${zone})`;
}
