import { useRef, useState } from 'react';
import { Plus, Trash } from '@droidex/icons';
import {
  BOT_REMINDER_TEXT_LIMIT,
  type BotReminder,
  type BotReminderRepeat,
  type BotSnapshot,
} from '@droidex/protocol';
import { useBotClient } from '../../../features/bot/bot';
import { Switch } from '../../Switch';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Field, Input } from '../../ui/Field';
import { SegmentedControl } from '../../ui/SegmentedControl';
import { useEscapeLayer } from '../../ui/useEscapeLayer';
import { attempt } from './act';
import { comingTime, formatTime } from './chatTime';
import { ReminderCalendar } from './ReminderCalendar';
import { headingOf, ReminderMark, rhythm } from './ReminderFace';
import { SettingsGroup } from './SettingsGroup';

/** What it comes back to by itself, the next one first: yours, and the ones it set. */
export function Reminders({ snapshot }: { snapshot: BotSnapshot }) {
  const { reminders } = snapshot;
  /** The one being written: `new`, or the id of one that is set. */
  const [editing, setEditing] = useState<string | null>(null);
  const [calendar, setCalendar] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  /** The row whose form just closed, which takes the focus back. */
  const [closed, setClosed] = useState<string | null>(null);
  const close = () => {
    if (editing === 'new') add.current?.focus();
    setClosed(editing);
    setEditing(null);
  };
  return (
    <SettingsGroup
      title="Scheduled"
      action={
        <>
          {reminders.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              aria-haspopup="dialog"
              onClick={() => {
                setCalendar(true);
              }}
            >
              Calendar
            </Button>
          )}
          <Button
            ref={add}
            variant="ghost"
            size="sm"
            icon={Plus}
            aria-label="Schedule something"
            onClick={() => {
              setEditing('new');
            }}
          />
        </>
      }
    >
      {reminders.length > 0 && (
        <ul className="flex flex-col gap-2 pt-1">
          {reminders.map((reminder) =>
            editing === reminder.id ? (
              <li key={reminder.id}>
                <ReminderForm reminder={reminder} onClose={close} />
              </li>
            ) : (
              <ReminderRow
                key={reminder.id}
                reminder={reminder}
                focused={closed === reminder.id}
                onEdit={() => {
                  setEditing(reminder.id);
                }}
              />
            ),
          )}
        </ul>
      )}
      {reminders.length === 0 && editing !== 'new' && (
        <p className="px-3 text-body text-muted">Nothing yet. It works when you write to it.</p>
      )}
      {editing === 'new' && (
        <div className="pt-2">
          <ReminderForm onClose={close} />
        </div>
      )}
      {calendar && (
        <ReminderCalendar
          snapshot={snapshot}
          start={reminders.find(({ off }) => !off)?.at ?? Date.now()}
          onClose={() => {
            setCalendar(false);
          }}
        />
      )}
    </SettingsGroup>
  );
}

function ReminderRow({
  reminder,
  focused,
  onEdit,
}: {
  reminder: BotReminder;
  focused: boolean;
  onEdit: () => void;
}) {
  const bot = useBotClient();
  const { id, at, repeat, off } = reminder;
  const { title } = headingOf(reminder);
  const when = () => {
    if (!off && at <= Date.now()) return 'Due now';
    if (repeat === undefined) return comingTime(at);
    return `${rhythm(repeat)} · ${typeof repeat === 'number' ? comingTime(at) : formatTime(at)}`;
  };
  return (
    <Card as="li" className="group flex items-center gap-3 p-3">
      <span className="relative flex shrink-0">
        <span className="flex opacity-0 can-hover:opacity-100 can-hover:group-focus-within:opacity-0 can-hover:group-hover:opacity-0">
          <ReminderMark reminder={reminder} />
        </span>
        <span className="can-hover:pointer-events-none absolute inset-0 flex items-center justify-center can-hover:opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          <Button
            variant="ghost"
            size="sm"
            icon={Trash}
            aria-label={`Remove: ${title}`}
            onClick={() => {
              void attempt(bot.cancelReminder(id));
            }}
          />
        </span>
      </span>
      <button
        type="button"
        autoFocus={focused}
        aria-label={`Edit: ${title}`}
        aria-description={when()}
        onClick={onEdit}
        className="min-w-0 flex-1 rounded-md text-left"
      >
        <span className="line-clamp-2 text-body-strong text-primary">{title}</span>
        <span className="block text-caption tabular-nums text-secondary">{when()}</span>
      </button>
      <Switch
        label={title}
        checked={!off}
        onChange={(on) => {
          void attempt(bot.switchReminder(id, on));
        }}
      />
    </Card>
  );
}

type Choice = Extract<BotReminderRepeat, string> | 'keep';

const RHYTHMS: { value: Choice; label: string }[] = [
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
];

/** `09:05`, as a time field has it. */
function clock(at: number): string {
  const time = new Date(at);
  return [time.getHours(), time.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
}

function ReminderForm({ reminder, onClose }: { reminder?: BotReminder; onClose: () => void }) {
  const bot = useBotClient();
  const repeat = reminder?.repeat;
  /** One that comes once, or every so many minutes, stays so unless you choose a rhythm. */
  const isKept = reminder !== undefined && typeof repeat !== 'string';
  const unset: Choice = reminder ? 'keep' : 'weekdays';
  const startRepeat: Choice = typeof repeat === 'string' ? repeat : unset;
  const startTime = reminder ? clock(reminder.at) : '09:00';
  const [text, setText] = useState(reminder?.text ?? '');
  const [choice, setChoice] = useState(startRepeat);
  const [time, setTime] = useState(startTime);
  const [saving, setSaving] = useState(false);
  useEscapeLayer(true, onClose);
  const save = async () => {
    const [hours, minutes] = time.split(':').map(Number);
    const isMoved = !reminder || choice !== startRepeat || time !== startTime;
    setSaving(true);
    const done = await attempt(
      bot.saveReminder({
        reminderId: reminder?.id,
        text: text.trim(),
        ...(choice !== 'keep' &&
          isMoved && { schedule: { repeat: choice, minute: hours * 60 + minutes } }),
      }),
    );
    setSaving(false);
    if (done) onClose();
  };
  return (
    <Card>
      <form
        aria-label={reminder ? 'Change what is scheduled' : 'Schedule something'}
        className="flex flex-col gap-3 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim() && !saving) void save();
        }}
      >
        <Field label="What it should do">
          <Input
            variant="compact"
            autoFocus
            maxLength={BOT_REMINDER_TEXT_LIMIT}
            placeholder="Check the nightly build"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </Field>
        <SegmentedControl
          label="How often"
          fill
          options={
            isKept
              ? [{ value: 'keep', label: repeat ? rhythm(repeat) : 'Once' }, ...RHYTHMS]
              : RHYTHMS
          }
          value={choice}
          onChange={setChoice}
        />
        <div className="flex items-center gap-2">
          {choice !== 'keep' && (
            <Input
              variant="compact"
              type="time"
              aria-label="At"
              required
              value={time}
              onChange={(event) => {
                setTime(event.target.value);
              }}
            />
          )}
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving} disabled={!text.trim()}>
            {reminder ? 'Save' : 'Add'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
