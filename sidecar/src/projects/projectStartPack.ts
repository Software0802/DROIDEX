/* What a Project's tasks read, in three layers: what every task starts with,
   what a task opens when it needs it, and what stays inside one task. The text
   built here is what a worker is sent and what the Context page shows and
   counts, so the two cannot differ. */
import type {
  ProjectContext,
  ProjectContextChange,
  ProjectContextItem,
  ProjectContextNote,
} from '@droidex/protocol';

import { approxTokens } from '../library/approxTokens.js';
import { parseTeam, setTeamSection } from './formats.js';
import { localTime } from './localTime.js';
import {
  makeMemory,
  memoryFits,
  memoryLines,
  readMemoryEntry,
  writeMemoryEntry,
} from './projectMemory.js';
import { changeTidy, tidyView, userChanged } from './projectTidy.js';
import type { ProjectService } from './ProjectService.js';

type Sources = Pick<
  ProjectService,
  'files' | 'readFile' | 'readFileIfPresent' | 'pinnedNotes' | 'read' | 'find'
>;

const USER = 'You';
const NOTE_PATH = /^notes\/[a-z0-9-]{1,64}\.md$/;
const TASK_FILE = /^tasks\/(T\d+)\/(?:workers\/(W\d+)\/)?(BRIEF|HANDOFF)\.md$/;

export async function readProjectContext(
  projects: Sources,
  projectId: string,
): Promise<ProjectContext> {
  const { tasks } = projects.read(projectId);
  const files = await projects.files(projectId);
  const read = async (path: string) => (await projects.readFile(projectId, path)).content;

  const written = await readNotes(projects, projectId, files);
  const notes = written.map(({ note }) => note);
  const sent = new Map(written.map(({ note, name, text }) => [note.path, { name, text }]));
  const pinned = new Set(projects.pinnedNotes(projectId));

  const planFile = files.find(({ path }) => path === 'PLAN.md');
  const plan = planFile && {
    path: planFile.path,
    title: 'Plan',
    updatedAt: planFile.updatedAt,
    tokens: approxTokens(await read(planFile.path)),
    yours: false,
  };

  // Read by name: the listing leaves out a file it cannot read, and a task must
  // not start without its instructions while the page counts none.
  const teamFile = await projects.readFileIfPresent(projectId, 'TEAM.md');
  const teamTime = files.find(({ path }) => path === 'TEAM.md')?.updatedAt;
  for (const path of pinned)
    if (!notes.some((note) => note.path === path))
      await projects.readFileIfPresent(projectId, path);
  const team = teamFile?.content ?? '';
  const parsed = team ? parseTeam(team) : undefined;
  const instructions = parsed?.ok ? parsed.value.rules : [];
  const entries = parsed?.ok ? parsed.value.decisions.map(readMemoryEntry) : [];
  const memory = entries.map(({ text }) => text);
  const memoryDetails = Object.fromEntries(
    entries.flatMap(({ text, details }) => (details ? [[text, details]] : [])),
  );
  const teamItem = (kind: 'instructions' | 'memory', title: string, text: string) =>
    item({ kind, title, text, ...(teamTime !== undefined && { updatedAt: teamTime }) });
  const fromTeam =
    // A TEAM.md edited by hand into a shape DROIDEX cannot read still reaches the task, whole.
    parsed && !parsed.ok
      ? [teamItem('instructions', 'TEAM.md', `## TEAM.md\n\n${team.trim()}`)]
      : [
          teamItem('instructions', 'Instructions', section('Instructions', instructions)),
          teamItem('memory', 'Memory', section('Memory', memory)),
        ];

  const given = notes.filter(({ path }) => pinned.has(path));
  const asked = notes.filter(({ path }) => !pinned.has(path));
  const every: ProjectContextItem[] = [
    ...fromTeam,
    ...given.map(({ path, title, by, updatedAt }) =>
      item({
        kind: 'note',
        path,
        title,
        by,
        updatedAt,
        text: `## Note: ${sent.get(path)?.name ?? title} (${path})\n\n${sent.get(path)?.text.trim() ?? ''}`,
      }),
    ),
  ];
  const listed = [...(plan ? [plan] : []), ...asked];
  if (listed.length)
    every.push(
      item({
        kind: 'index',
        title: 'What it can open',
        text: [
          '## Open only when your task needs it',
          '',
          'Use read_team with file "plan", or file "note" and the path as name.',
          ...listed.map((entry) =>
            noteLine({ ...entry, title: sent.get(entry.path)?.name ?? entry.title }),
          ),
        ].join('\n'),
      }),
    );

  return {
    tokens: approxTokens(packText(every)),
    ...(teamFile && parsed?.ok && { teamVersion: teamFile.version }),
    instructions: instructions.map((rule) => rule.replaceAll('\n', '\n  ')).join('\n'),
    memory,
    memoryDetails,
    tidy: tidyView(projects.find(projectId) ?? {}, memory),
    every,
    notes: [
      ...(plan ? [{ ...plan, pinned: false }] : []),
      ...notes.map((note) => ({ ...note, pinned: pinned.has(note.path) })),
    ],
    tasks: await taskFiles(tasks, files, read),
  };
}

/** Every note, newest first, titled for the page. `name` is what a task is told it
    is called: short, so an older note's first sentence does not lengthen every start. */
export async function readNotes(
  projects: Sources,
  projectId: string,
  files: Awaited<ReturnType<ProjectService['files']>>,
) {
  const titles = new Map(projects.read(projectId).tasks.map((task) => [task.id, task.title]));
  return Promise.all(
    files
      .filter(({ path }) => NOTE_PATH.test(path))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(async ({ path, version, updatedAt }) => {
        const text = (await projects.readFile(projectId, path)).content;
        const { by, name, title, body } = parseNote(path, text);
        const yours = by === USER;
        const note = {
          path,
          title,
          ...(by && { by: titles.get(by.split(' ')[0]) ?? by }),
          updatedAt,
          tokens: approxTokens(text),
          yours,
          ...(yours && { body, version }),
        };
        return { name, text, body, note };
      }),
  );
}

/** The notes whose title, source or words hold `query`. The page's list leaves the
    words out, so they are searched here. */
export async function searchNotes(
  projects: Sources,
  projectId: string,
  query: string,
): Promise<string[]> {
  const wanted = query.trim().toLowerCase();
  const notes = await readNotes(projects, projectId, await projects.files(projectId));
  return notes
    .filter(({ note, body }) =>
      [note.title, note.by, body].some((text) => text?.toLowerCase().includes(wanted)),
    )
    .map(({ note }) => note.path);
}

/** Each task's briefs and handoffs: the worker's own copies, else the task's. */
async function taskFiles(
  tasks: readonly { id: string }[],
  files: Awaited<ReturnType<ProjectService['files']>>,
  read: (path: string) => Promise<string>,
): Promise<ProjectContext['tasks']> {
  const all = await Promise.all(
    tasks.map(async (task) => {
      const own = files.flatMap((file) => {
        const [, taskId, workerId, name] = TASK_FILE.exec(file.path) ?? [];
        return taskId === task.id ? [{ file, workerId, name }] : [];
      });
      const perWorker = own.filter(({ workerId }) => workerId);
      return {
        taskId: task.id,
        files: await Promise.all(
          (perWorker.length ? perWorker : own).map(async ({ file, workerId, name }) => ({
            path: file.path,
            kind: name === 'BRIEF' ? ('brief' as const) : ('handoff' as const),
            ...(workerId && { workerId }),
            updatedAt: file.updatedAt,
            tokens: approxTokens(await read(file.path)),
          })),
        ),
      };
    }),
  );
  return all.filter((task) => task.files.length);
}

/** The part of a worker's first message that every task in the Project gets. */
export function packText(every: readonly ProjectContextItem[]): string {
  return every
    .map(({ text }) => text)
    .filter(Boolean)
    .join('\n\n');
}

type Writes = 'writeFile' | 'pinNote' | 'changeStops' | 'ingestTrustedUserMessage';

export async function changeProjectContext(
  projects: Sources & Pick<ProjectService, Writes>,
  projectId: string,
  change: ProjectContextChange,
): Promise<void> {
  switch (change.kind) {
    case 'goal':
      await changeGoal(projects, projectId, change.text.trim());
      return;
    case 'pin':
      await projects.pinNote(projectId, change.path, change.pinned);
      return;
    case 'note': {
      if (change.path === undefined) {
        await addNote(projects, projectId, change.title, change.body);
        return;
      }
      const { content } = await projects.readFile(projectId, change.path);
      const { header, by } = parseNote(change.path, content);
      if (by !== USER) throw new Error('Only your own notes can be edited here.');
      const next = noteText(header, change.title, change.body);
      await projects.writeFile(projectId, change.path, next, change.baseVersion);
      return;
    }
    case 'tidy-every':
    case 'tidy-now':
    case 'tidy-undo':
    case 'restore':
      await changeTidy(projects, projectId, change);
      return;
    case 'instructions': {
      const { content } = await projects.readFile(projectId, 'TEAM.md');
      const next = setTeamSection(content, 'rules', entriesOf(change.text));
      if (next !== content)
        await projects.writeFile(projectId, 'TEAM.md', next, change.baseVersion);
      return;
    }
    case 'remember':
    case 'forget': {
      const { content, version } = await projects.readFile(projectId, 'TEAM.md');
      if (change.baseVersion !== undefined && change.baseVersion !== version)
        throw new Error('Memory changed. Reopen the entry and try again.');
      const lines = memoryLines(content);
      if (change.kind === 'forget') {
        if (!lines.delete(change.text)) return;
        await projects.writeFile(
          projectId,
          'TEAM.md',
          setTeamSection(content, 'decisions', [...lines.values()]),
          version,
        );
        await userChanged(projects, projectId, change.text);
        return;
      }
      const previous = change.replaces === undefined ? undefined : lines.get(change.replaces);
      const old = previous === undefined ? undefined : readMemoryEntry(previous);
      const original = old?.details?.original ?? old?.text ?? change.text;
      const entry = makeMemory(
        original,
        old?.details?.source ?? (old ? 'Project memory' : USER),
        old?.details?.at ?? Date.now(),
        { format: change.format },
      );
      if (old && !old.details && !memoryFits(entry.text, old.text))
        throw new Error(
          'Shorten the title or summary so the formatted memory takes no more space.',
        );
      const next = writeMemoryEntry(content, 'decisions', entry, change.replaces);
      if (next !== content) await projects.writeFile(projectId, 'TEAM.md', next, version);
      await userChanged(projects, projectId, change.replaces ?? entry.text);
    }
  }
}

async function changeGoal(
  projects: Sources & Pick<ProjectService, Writes>,
  projectId: string,
  goal: string,
) {
  if (projects.read(projectId).goal === goal) return;
  // What the new goal forbids holds at once, as the words of a chat message would.
  await projects.ingestTrustedUserMessage(projectId, { text: goal, source: 'project.message' });
  const saved = await projects.changeStops(projectId, (record) => ({
    record: { ...record, goal },
    tell: `I changed the goal of this Project. It is now: ${goal}`,
    // The user's own words, which a lead acts on; a report is only information to it.
    as: 'message',
  }));
  if (!saved) throw new Error('Restore the Project to change its goal.');
}

/** One entry a line; an indented line carries on the one above. */
function entriesOf(text: string): string[] {
  const entries: string[] = [];
  for (const line of text.split(/\r\n?|\n/)) {
    if (!line.trim()) continue;
    if (/^\s/.test(line) && entries.length) entries[entries.length - 1] += `\n${line.trim()}`;
    else entries.push(line.replace(/^- /, '').trim());
  }
  return entries;
}

async function addNote(
  projects: Sources & Pick<ProjectService, 'writeFile'>,
  projectId: string,
  title: string,
  body: string,
) {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 60)
      .replace(/^-|-$/g, '') || 'note';
  const taken = new Set((await projects.files(projectId)).map(({ path }) => path));
  let path = `notes/${slug}.md`;
  for (let i = 2; taken.has(path); i++) path = `notes/${slug}-${String(i)}.md`;
  const header = `by ${USER}, ${localTime(Date.now())}`;
  await projects.writeFile(projectId, path, noteText(header, title, body));
}

function noteText(header: string, title: string, body: string): string {
  return `${header}\n\n# ${title.trim()}\n\n${body.trim()}\n`;
}

/** A note as `write_note` or the user wrote it; older ones have no title of their own. */
function parseNote(path: string, content: string) {
  const [, header = '', by] = /^(by (.+?), [^\n]*)\n/.exec(content) ?? [];
  const rest = content.slice(header.length).trimStart();
  const heading = /^# +(.+)\n?/.exec(rest);
  const slug = path.slice('notes/'.length, -'.md'.length).replaceAll('-', ' ');
  const body = (heading ? rest.slice(heading[0].length) : rest).trim();
  return {
    header,
    by,
    name: heading?.[1].trim() ?? slug.charAt(0).toUpperCase() + slug.slice(1),
    title: heading?.[1].trim() ?? firstSentence(body),
    body,
  };
}

const TITLE_LENGTH = 90;

/** The title of a note that has none: what its first line of words says. */
function firstSentence(body: string): string {
  const line = body
    .split('\n')
    .filter((entry) => !entry.startsWith('```'))
    .map((entry) =>
      entry
        .replace(/^\s*(?:#+|[-*+>]|\d+\.)\s+/, '')
        .replace(/\*\*|`/g, '')
        .trim(),
    )
    .find((entry) => /[\p{L}\p{N}]/u.test(entry));
  // A dot inside a version or a file name does not end a sentence.
  const sentence = line?.split(/[。！？]|[.!?](?=\s|$)/)[0].trim();
  if (!sentence) return 'Untitled note';
  const letters = Array.from(sentence);
  return letters.length > TITLE_LENGTH ? `${letters.slice(0, TITLE_LENGTH).join('')}…` : sentence;
}

function section(title: string, entries: readonly string[]): string {
  if (!entries.length) return '';
  return [`## ${title}`, '', ...entries.map((entry) => `- ${entry.replaceAll('\n', '\n  ')}`)].join(
    '\n',
  );
}

function item(part: Omit<ProjectContextItem, 'tokens'>): ProjectContextItem {
  return { ...part, tokens: approxTokens(part.text) };
}

export function noteLine({
  path,
  title,
  by,
  tokens,
}: Pick<ProjectContextNote, 'path' | 'title' | 'by' | 'tokens'>): string {
  const about = `about ${String(tokens)} tokens`;
  return path === 'PLAN.md'
    ? `- PLAN.md, ${about}`
    : `- ${path}: ${title}${by ? `, by ${by}` : ''}, ${about}`;
}
