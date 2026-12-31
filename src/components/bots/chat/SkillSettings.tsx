import { useEffect, useRef, useState } from 'react';
import { Plus, CircleAlert, X } from '@droidex/icons';
import type { BotPinnedSkill, BotSkillProblem, BotSkills } from '@droidex/protocol';
import { useBotClient } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { Menu } from '../../ui/Menu';
import { run } from './act';
import { SettingsGroup } from './SettingsGroup';

const WHY: Record<BotSkillProblem, string> = {
  missing: 'its SKILL.md is gone',
  unreadable: 'its SKILL.md cannot be read',
  'too-long': 'it is too long to load with the others',
};

/** The skills the bot has in every conversation: add one, look at it, or stop loading it. */
export function SkillSettings() {
  const bot = useBotClient();
  const [skills, setSkills] = useState<BotSkills>();
  const [failed, setFailed] = useState<string>();
  const [shown, setShown] = useState<string>();
  const [adding, setAdding] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const asked = useRef(0);

  const ask = async (change?: { name: string; on: boolean }) => {
    const request = ++asked.current;
    const done = await run(bot.skills(change));
    // Each answer holds the whole list, so an earlier one that arrives late is old news.
    if (request !== asked.current) return;
    setFailed(done.ok ? undefined : done.message);
    if (done.ok) setSkills(done.skills);
  };
  useEffect(() => {
    void ask();
    // Once: the Bot does not change under this, which is keyed by it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pinned = skills?.pinned ?? [];
  const detail = pinned.find((skill) => skill.name === shown);
  return (
    <SettingsGroup title="Always loads">
      <ul className="flex flex-wrap gap-2 px-3">
        {pinned.map((skill) => (
          <SkillChip
            key={skill.name}
            skill={skill}
            open={skill.name === shown}
            onOpen={() => {
              setShown(skill.name === shown ? undefined : skill.name);
            }}
            onRemove={() => {
              // The chip goes, and focus must not go with it.
              add.current?.focus();
              void ask({ name: skill.name, on: false });
            }}
          />
        ))}
        {skills && (
          <li>
            <Button
              ref={add}
              variant="ghost"
              size="sm"
              icon={Plus}
              aria-haspopup="menu"
              aria-expanded={adding}
              onClick={() => {
                setAdding(!adding);
              }}
            >
              Add skill
            </Button>
          </li>
        )}
      </ul>
      {detail && (
        <p className="break-words px-3 pt-2 text-caption text-secondary">
          {detail.description}
          <span className="block text-muted">{detail.folder}</span>
        </p>
      )}
      {pinned.map(
        ({ name, problem }) =>
          problem && (
            <p key={name} role="status" className="px-3 pt-2 text-caption text-danger">
              {name} is not loaded: {WHY[problem]}.
            </p>
          ),
      )}
      {failed && (
        <div role="alert" className="flex items-center gap-2 px-3 pt-2">
          <span className="min-w-0 flex-1 text-caption text-danger">{failed}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void ask();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      <p className="px-3 pt-2 text-caption text-muted">
        {skills || failed ? 'In every conversation with it, from the start.' : 'Reading skills…'}
      </p>
      <Menu
        open={adding}
        onClose={() => {
          setAdding(false);
        }}
        anchorRef={add}
        label="Add a skill"
        width={280}
      >
        {skills?.available.length === 0 && <Menu.Note>No other skills found.</Menu.Note>}
        {skills?.available.map(({ name, description }) => (
          <Menu.Item
            key={name}
            onSelect={() => {
              void ask({ name, on: true });
            }}
          >
            <Menu.Text description={description}>{name}</Menu.Text>
          </Menu.Item>
        ))}
      </Menu>
    </SettingsGroup>
  );
}

function SkillChip({
  skill: { name, problem },
  open,
  onOpen,
  onRemove,
}: {
  skill: BotPinnedSkill;
  open: boolean;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="flex min-w-0 items-center rounded-full bg-raised">
      <Button
        variant="ghost"
        size="sm"
        icon={problem ? CircleAlert : undefined}
        aria-expanded={open}
        onClick={onOpen}
      >
        {name}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        icon={X}
        aria-label={`Stop loading ${name}`}
        onClick={onRemove}
      />
    </li>
  );
}
