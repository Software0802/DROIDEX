import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from '@droidex/icons';
import {
  botReach,
  SEALED_PROJECT_ACCESS,
  type BotRosterEntry,
  type ProjectAccessChange,
  type ProjectReach,
  type ProjectView,
} from '@droidex/protocol';
import { toast } from '../../lib/toast';
import { BotAvatar } from '../../components/bots/BotAvatar';
import { useBotFaces } from '../../components/bots/botFaces';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Menu } from '../../components/ui/Menu';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { useRoster } from '../bot/bots';
import { isPutAway, useProjects } from './client';
import { setProjectAccess } from './projectCommands';
import { MARK_COLOURS, MARK_ICONS, projectMark, ProjectMarkBadge } from './ProjectMarkBadge';

/** Another Project or a Bot, and how far into this Project it reaches. */
interface Outsider {
  id: string;
  kind: 'project' | 'bot';
  name: string;
  mark: ReactNode;
  reach: ProjectReach;
}

const REACHES: { reach: ProjectReach; label: string; says: Record<Outsider['kind'], string> }[] = [
  {
    reach: 'none',
    label: 'No access',
    says: {
      project: 'DROIDEX doesn’t show it this project',
      bot: 'DROIDEX doesn’t show it this project',
    },
  },
  {
    reach: 'read',
    label: 'Can read',
    says: { project: 'Its tasks, memory and outputs', bot: 'Its tasks, memory and outputs' },
  },
  {
    reach: 'message',
    label: 'Can read and message',
    says: {
      project: 'It may also write to the lead',
      bot: 'It may also write to the lead, rename the project, change its lead and archive it',
    },
  },
];

const USES = [
  {
    use: 'personalMemory',
    label: 'What DROIDEX knows about you',
    description: 'Your own preferences. It reads them and never adds to them.',
  },
  {
    use: 'workspaceMemory',
    label: 'What is known about this folder',
    description: 'Facts that chats outside this project noted while working in the same folder.',
  },
  {
    use: 'library',
    label: 'The rest of your Library',
    description: 'Files from your chats. Another project’s files stay with that project.',
  },
] as const;

/* The Project's border: who outside may reach in, and what it may use from
   outside. It shows what the sidecar enforces, so a control moves once that did. */
export function ProjectAccessPage({ project }: { project: ProjectView }) {
  const { projects } = useProjects();
  const roster = useRoster();
  const faces = useBotFaces();
  const access = project.access ?? SEALED_PROJECT_ACCESS;
  // Until the list of Bots is read, those let in still show, to take that back.
  const bots: Pick<BotRosterEntry, 'botId' | 'error'>[] = roster
    ? [...roster]
    : Object.keys(access.bots).map((botId) => ({ botId }));

  const outsiders: Outsider[] = [
    ...projects
      // An archived one is still listed while it is let in, to take that back.
      .filter(({ id }) => id !== project.id)
      .filter((other) => !isPutAway(other) || other.id in access.projects)
      .map((other) => ({
        id: other.id,
        kind: 'project' as const,
        name: other.name,
        mark: <ProjectMarkBadge project={other} />,
        reach: access.projects[other.id] ?? 'none',
      })),
    ...bots.map(({ botId, error }) => {
      const face = faces.get(botId);
      return {
        id: botId,
        kind: 'bot' as const,
        name: error ? 'A Bot that could not be read' : (face?.name ?? 'A Bot'),
        mark: face && <BotAvatar look={face.look} mood="idle" size={20} badge={false} />,
        reach: botReach(access, botId),
      };
    }),
  ];

  const change = (next: ProjectAccessChange) => {
    setProjectAccess(project.id, next).catch((failure: unknown) => {
      toast.error(
        `Couldn't change the access: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    });
  };

  return (
    <>
      <Seal project={project} outsiders={outsiders} laterBots={access.otherBots !== undefined} />
      <section>
        <SectionHeader title="Who can reach this project" />
        <p className="pb-2 text-pretty text-caption text-muted">
          {access.otherBots
            ? 'A Bot started this project, so every Bot can read and message it, also ones you add later, until you turn one off here.'
            : 'Closed to every Bot, also ones you add later, until you let it in here.'}
        </p>
        <div className="-mx-3">
          {outsiders.map(({ id, kind, name, mark, reach }) => (
            <Row
              key={id}
              icon={mark}
              label={name}
              trailing={
                <ReachMenu
                  name={name}
                  kind={kind}
                  reach={reach}
                  onChange={(chosen) => {
                    change(
                      kind === 'bot'
                        ? { kind, botId: id, reach: chosen }
                        : { kind, projectId: id, reach: chosen },
                    );
                  }}
                />
              }
            />
          ))}
        </div>
        {!roster && <p className="text-body text-muted">Your Bots are still loading.</p>}
      </section>
      <section>
        <SectionHeader title="What this project can use" />
        <div className="-mx-4">
          {USES.map(({ use, label, description }) => (
            <SettingRow key={use} label={label} description={description} switchControl>
              <Switch
                label={label}
                checked={access[use]}
                onChange={(enabled) => {
                  change({ kind: 'use', use, enabled });
                }}
              />
            </SettingRow>
          ))}
        </div>
      </section>
      <p className="text-pretty text-caption text-muted">
        DROIDEX keeps to this in everything it shows and every tool it gives. It can’t stop an agent
        that runs commands from opening files on this computer.
      </p>
    </>
  );
}

function ReachMenu({
  name,
  kind,
  reach,
  onChange,
}: Pick<Outsider, 'name' | 'kind' | 'reach'> & { onChange: (reach: ProjectReach) => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const label = REACHES.find((option) => option.reach === reach)?.label;
  return (
    <>
      <Button
        ref={anchor}
        variant="ghost"
        className="-mr-3"
        labelClassName="inline-flex items-center gap-2"
        aria-label={`${name}: ${String(label)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((shown) => !shown);
        }}
      >
        {label}
        <ChevronDown aria-hidden="true" className="size-icon-sm" />
      </Button>
      <Menu
        anchorRef={anchor}
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        label={`What ${name} can reach`}
        placement="bottom-end"
        width={280}
      >
        {REACHES.map((option) => (
          <Menu.Item
            key={option.reach}
            checked={option.reach === reach}
            onSelect={() => {
              onChange(option.reach);
            }}
          >
            <span className="min-w-0 flex-1">
              {option.label}
              <Menu.Description>{option.says[kind]}</Menu.Description>
            </span>
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

/** The most neighbours the picture has room for. */
const NEIGHBOURS = 6;

/** The Project inside its border, whole while nothing outside reaches it. */
function Seal({
  project,
  outsiders,
  laterBots,
}: {
  project: ProjectView;
  outsiders: Outsider[];
  /** A Bot added later gets in by itself. */
  laterBots: boolean;
}) {
  const { name } = project;
  const { icon, hue } = projectMark(project);
  const Glyph = MARK_ICONS[icon];
  const inside = outsiders.filter(({ reach }) => reach !== 'none');
  const sealed = inside.length === 0 && !laterBots;
  const drawn = [...inside, ...outsiders.filter(({ reach }) => reach === 'none')].slice(
    0,
    NEIGHBOURS,
  );
  const half = Math.ceil(drawn.length / 2);
  const side = (neighbours: Outsider[]) => (
    <span className="flex flex-1 items-center justify-center gap-3 text-muted">
      {neighbours.map(({ id, mark, reach }) => (
        <span key={id} className={cn('flex', reach === 'none' && 'opacity-40')}>
          {mark}
        </span>
      ))}
    </span>
  );
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg bg-elevated p-6 text-center">
      <div aria-hidden="true" className="flex w-full max-w-80 items-center">
        {side(drawn.slice(0, half))}
        <svg width="72" height="72" fill="none" className="text-primary">
          <rect
            x="1"
            y="1"
            width="70"
            height="70"
            rx="20"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeDasharray={sealed ? undefined : '5 5'}
            className={sealed ? undefined : 'text-warning'}
          />
          <Glyph x="24" y="24" width="24" height="24" style={{ color: MARK_COLOURS[hue] }} />
        </svg>
        {side(drawn.slice(half))}
      </div>
      <div className="min-w-0 max-w-full">
        <h3 className="break-words text-label text-primary">
          {sealed ? `${name} is sealed` : `${name} is open to some`}
        </h3>
        <p className="mt-1 break-words text-body text-secondary">
          {sealed
            ? 'DROIDEX shares its chats, memory and documents with no one else.'
            : openTo(inside, laterBots)}
        </p>
      </div>
    </div>
  );
}

function openTo(inside: Outsider[], laterBots: boolean): string {
  const names = inside.map((outsider) => outsider.name);
  const list = new Intl.ListFormat('en').format(
    laterBots ? [...names, 'Bots you add later'] : names,
  );
  return `${list} can read this too. No one else can.`;
}
