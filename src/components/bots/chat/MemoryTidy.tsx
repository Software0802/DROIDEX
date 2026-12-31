import { Minus, Plus } from '@droidex/icons';
import { BOT_TIDY_MAX_DAYS, type BotSnapshot } from '@droidex/protocol';
import { useBotClient } from '../../../features/bot/bot';
import { Switch } from '../../Switch';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { attempt } from './act';
import { comingTime, readTime } from './chatTime';
import { addDays, startOfDay } from './reminderDays';

/** How often it tidies when you switch that on. */
const USUAL_DAYS = 3;
const DAY_MS = 86_400_000;
const LETTER = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });

export function TidyNow({ snapshot }: { snapshot: BotSnapshot }) {
  const bot = useBotClient();
  const running = snapshot.tidy.running === true;
  return (
    <Button
      variant="ghost"
      size="sm"
      loading={running}
      busy={running}
      // The spinner hides the words, which still name it.
      aria-label="Tidy up now"
      disabled={snapshot.paused || snapshot.memory.items.length === 0}
      onClick={() => {
        void attempt(bot.tidyNow());
      }}
    >
      Tidy up now
    </Button>
  );
}

/** Whether and how often the bot merges and shortens its own notes. */
export function MemoryTidy({ snapshot }: { snapshot: BotSnapshot }) {
  const bot = useBotClient();
  const { everyDays, nextAt, lastAt, running, failed, undo } = snapshot.tidy;
  const every = (days: number | null) => {
    void attempt(bot.setTidy(days));
  };
  const status = [
    failed && 'The last tidy-up did not finish, and your notes are as they were.',
    running ? 'Waiting to tidy up, or doing it now.' : lastAt && `Last tidied ${readTime(lastAt)}.`,
    snapshot.paused
      ? 'Paused, so it does not tidy.'
      : nextAt !== undefined && `Next: ${comingTime(nextAt)}.`,
  ].filter(Boolean);
  return (
    <Card className="mt-1 p-3">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-body text-primary">Tidy up its memory</span>
          <span className="block text-caption text-muted">
            Merges repeats and drops what is out of date
          </span>
        </span>
        <Switch
          label="Tidy up its memory"
          checked={everyDays !== undefined}
          onChange={(on) => {
            every(on ? USUAL_DAYS : null);
          }}
        />
      </div>
      {everyDays !== undefined && (
        <>
          <div className="flex items-center justify-between pt-3">
            <span className="text-body text-secondary">Every</span>
            <span className="flex items-center gap-1">
              <Button
                size="sm"
                icon={Minus}
                aria-label="More often"
                disabled={everyDays === 1}
                onClick={() => {
                  every(everyDays - 1);
                }}
              />
              <span
                aria-live="polite"
                className="w-16 text-center text-body-strong tabular-nums text-primary"
              >
                {everyDays === 1 ? '1 day' : `${String(everyDays)} days`}
              </span>
              <Button
                size="sm"
                icon={Plus}
                aria-label="Less often"
                disabled={everyDays === BOT_TIDY_MAX_DAYS}
                onClick={() => {
                  every(everyDays + 1);
                }}
              />
            </span>
          </div>
          <Days every={everyDays} nextAt={nextAt} onEvery={every} />
        </>
      )}
      {status.length > 0 && (
        <p role="status" className="pt-2 text-caption text-muted">
          {status.join(' ')}
        </p>
      )}
      {undo && (
        <div className="pt-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={running}
            onClick={() => {
              void attempt(bot.undoTidy());
            }}
          >
            Undo last tidy-up
          </Button>
        </div>
      )}
    </Card>
  );
}

function dayLabel(day: number): string {
  if (day === 0) return 'Today';
  return day === 1 ? 'Every day' : `Every ${String(day)} days`;
}

/** Two weeks from today, a full bar on each day it tidies up. Press a day to tidy that often. */
function Days({
  every,
  nextAt,
  onEvery,
}: {
  every: number;
  nextAt?: number;
  onEvery: (days: number) => void;
}) {
  const today = startOfDay(Date.now());
  const first =
    nextAt === undefined
      ? every
      : Math.max(0, Math.round((startOfDay(nextAt).getTime() - today.getTime()) / DAY_MS));
  return (
    <div className="flex justify-between pt-3">
      {Array.from({ length: BOT_TIDY_MAX_DAYS + 1 }, (_, day) => {
        const tidies = day >= first && (day - first) % every === 0;
        return (
          <button
            key={day}
            type="button"
            disabled={day === 0}
            aria-label={dayLabel(day)}
            aria-pressed={day === every}
            onClick={() => {
              onEvery(day);
            }}
            className={`flex flex-col items-center gap-1 rounded-md text-caption enabled:hover:text-primary ${tidies ? 'text-primary' : 'text-muted'}`}
          >
            <span
              className={`h-control-sm rounded-full bg-current ${day === 0 ? 'text-success' : ''}`}
              style={{ width: 6, opacity: tidies || day === 0 ? 1 : 0.25 }}
            />
            {LETTER.format(addDays(today, day))}
          </button>
        );
      })}
    </div>
  );
}
