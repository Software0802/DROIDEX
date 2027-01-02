import {
  MEMORY_BUDGET,
  PROJECT_MEMORY_LAYERS,
  memoryBytes,
  memorySection,
  readProjectMemoryText,
  type ProjectContext,
  type ProjectContextChange,
  type ProjectContextItem,
  type ProjectContextNote,
  type ProjectMemoryDraft,
} from '@droidex/protocol';

import { approxTokens } from '../library/approxTokens.js';
import { isPrivateLegacyProjectNote } from './firstMateGuard.js';
import { renderFirstMateLeadSection } from './firstMateMemory.js';
import { parseBrief, parseTeam, setTeamSection, temporaryBriefState } from './formats.js';
import { fileVersion } from './projectFolder.js';
import { localTime } from './localTime.js';
import {
  makeMemory,
  memoryFits,
  memoryLines,
  memoryTitle,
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

type MemorySource = Pick<ProjectService, 'memory'> & Partial<Pick<ProjectService, 'firstMate'>>;
const LOOKUP =
  'Use read_team to open a feature decision by title or look up the plan, project notes and shared memory history.';

const workerStartItems = [item({ kind: 'index', title: 'Project tools', text: LOOKUP })];

function projectStartItems(content: string | undefined, global: string) {
  const parsed = content ? parseTeam(content) : undefined;
  const team = parsed?.ok ? parsed.value : undefined;
  const textOf = (stored: string) => readMemoryEntry(stored).text;
  let remaining: number = MEMORY_BUDGET.project;
  const bounded = (text: string, limit: number) => {
    const bytes = memoryBytes(text);
    if (bytes > limit || bytes > remaining) return { text: '', omitted: true };
    remaining -= bytes;
    return { text, omitted: false };
  };
  const rules = bounded(
    memorySection('Instructions', (team?.rules ?? []).map(textOf)).trimEnd(),
    PROJECT_MEMORY_LAYERS.rules.bytes,
  );
  const lead = bounded(
    memorySection('Lead instructions', (team?.leadRules ?? []).map(textOf)).trimEnd(),
    PROJECT_MEMORY_LAYERS.leadRules.bytes,
  );
  const decisions = bounded(
    memorySection(
      'Feature decisions',
      (team?.decisions ?? []).map((entry) => memoryTitle(textOf(entry))),
    ).trimEnd(),
    PROJECT_MEMORY_LAYERS.decisions.bytes,
  );
  const items = [
    item({ kind: 'instructions', title: 'Instructions', text: rules.text }),
    item({ kind: 'memory', title: 'Feature decision titles', text: decisions.text }),
  ];
  if (lead?.text)
    items.push(item({ kind: 'instructions', title: 'Lead instructions', text: lead.text }));
  if (global && memoryBytes(global) <= MEMORY_BUDGET.global)
    items.push(item({ kind: 'global', title: 'Global memory', text: global }));
  items.push(
    item({
      kind: 'index',
      title: 'What it can open',
      text:
        rules.omitted || lead?.omitted || decisions.omitted
          ? `Project startup memory reached its limit. Before working, use read_team (file: team) to read the full Project instructions and decision titles.\n\n${LOOKUP}`
          : LOOKUP,
    }),
  );
  return items;
}

export async function readProjectStart(
  projects: MemorySource,
  projectId: string,
  role: 'lead' | 'worker',
  options?: { isCurrent?: () => boolean },
) {
  const { content, global, overBudget } = await projects.memory.forStart(projectId);
  const items = role === 'lead' ? projectStartItems(content, global) : workerStartItems;
  let firstMateVersion: string | undefined;
  if (role === 'lead' && projects.firstMate) {
    const checkCurrent = options?.isCurrent
      ? () => {
          if (!options.isCurrent?.()) throw new Error('The Project lead changed.');
        }
      : undefined;
    const firstMate = await projects.firstMate
      .readForLead(projectId, checkCurrent)
      .catch(() => undefined);
    checkCurrent?.();
    const block = firstMate ? renderFirstMateLeadSection(firstMate.content) : '';
    if (block) {
      firstMateVersion = firstMate?.version;
      items.unshift(item({ kind: 'instructions', title: 'First Mate Memory', text: block }));
    }
  }
  return { text: packText(items), overBudget, firstMateVersion };
}

export async function readProjectContext(
  projects: Sources & MemorySource,
  projectId: string,
  draft?: ProjectMemoryDraft,
): Promise<ProjectContext> {
  const { tasks } = projects.read(projectId);
  const [files, memoryState] = await Promise.all([
    projects.files(projectId),
    projects.memory.state(projectId, draft),
  ]);
  const read = async (path: string) => (await projects.readFile(projectId, path)).content;
  const notes = (await readNotes(projects, projectId, files, true)).map(({ note }) => note);
  const pinned = new Set(projects.pinnedNotes(projectId));
  const planFile = files.find(({ path }) => path === 'PLAN.md');
  const plan = planFile && {
    path: planFile.path,
    title: 'Plan',
    updatedAt: planFile.updatedAt,
    tokens: approxTokens(await read(planFile.path)),
    yours: false,
  };

  const { file, problems, invalid, usage, proposal, cleanup, preview } = memoryState;
  const parsed = file && parseTeam(file.content);
  const team = parsed?.ok ? parsed.value : undefined;
  const hasLegacyHandoffs = files.some(({ path }) => isPrivateLegacyProjectNote(path));
  const firstMateMemory = await projects.firstMate?.readForUser(projectId, {
    migrationNeeded: (team?.leadRules?.length ?? 0) > 0 || hasLegacyHandoffs || invalid,
  });
  const entries = team?.decisions.map(readMemoryEntry) ?? [];
  const memory = entries.map(({ text }) => text);
  const memoryDetails = Object.fromEntries(
    entries.flatMap(({ text, details }) => (details ? [[text, details]] : [])),
  );
  const instructions = (lines: readonly string[]) =>
    lines.map((rule) => readMemoryEntry(rule).text.replaceAll('\n', '\n  ')).join('\n');
  const every = workerStartItems;
  return {
    tokens: approxTokens(packText(every)),
    ...(file && team && { teamVersion: file.version }),
    ...(firstMateMemory && { firstMateMemory }),
    instructions: instructions(team?.rules ?? []),
    leadInstructions: instructions(team?.leadRules ?? []),
    memory,
    memoryDetails,
    memoryBudget: usage,
    memoryProblems: problems,
    memoryProposal: proposal,
    memoryCleanup: cleanup,
    ...(preview && {
      memoryCleanupPreview: {
        usage: preview.usage,
        problems: preview.problems,
        entries: preview.changes,
      },
    }),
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
async function readNotes(
  projects: Sources,
  projectId: string,
  files: Awaited<ReturnType<ProjectService['files']>>,
  forUser = false,
) {
  const titles = new Map(projects.read(projectId).tasks.map((task) => [task.id, task.title]));
  return Promise.all(
    files
      .filter(({ path }) => NOTE_PATH.test(path) && (forUser || !isPrivateLegacyProjectNote(path)))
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
  tasks: ReturnType<ProjectService['read']>['tasks'],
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
          (perWorker.length ? perWorker : own).map(async ({ file, workerId, name }) => {
            const text = await read(file.path);
            const brief = name === 'BRIEF' ? parseBrief(text, task.id) : undefined;
            const temporary = brief?.ok && temporaryBriefState(brief.value, tasks);
            return {
              path: file.path,
              kind: name === 'BRIEF' ? ('brief' as const) : ('handoff' as const),
              ...(workerId && { workerId }),
              ...(temporary && { temporary }),
              updatedAt: file.updatedAt,
              tokens: approxTokens(text),
            };
          }),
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

type Writes =
  | 'writeFile'
  | 'pinNote'
  | 'changeStops'
  | 'ingestTrustedUserMessage'
  | 'memory'
  | 'firstMate';

export async function changeProjectContext(
  projects: Sources & Pick<ProjectService, Writes>,
  projectId: string,
  change: ProjectContextChange,
): Promise<void> {
  switch (change.kind) {
    case 'first-mate-memory':
      await projects.firstMate.write(projectId, change.text, { baseVersion: change.baseVersion });
      return;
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
    case 'memory-proposal':
      return projects.memory.answerProposal(projectId, change.id, change.approve);
    case 'memory-cleanup':
      return projects.memory.cleanup(
        projectId,
        change.baseVersion,
        change.libraryVersion,
        change.draft,
        change.proposalId,
      );
    case 'memory-cleanup-undo':
      return projects.memory.undoCleanup(projectId, change.baseVersion);
    case 'tidy-every':
    case 'tidy-now':
    case 'tidy-undo':
    case 'restore':
      await changeTidy(projects, projectId, change);
      return;
    case 'instructions':
    case 'lead-instructions': {
      const { content } = await projects.readFile(projectId, 'TEAM.md');
      const layer = change.kind === 'instructions' ? 'rules' : 'leadRules';
      const original = memoryLines(content, layer);
      const lines = entriesOf(change.text).map((text) => {
        const stored = original.get(text);
        if (stored !== undefined) return stored;
        if (!/^[^:：\r\n]+(?:：|: +)\S/.test(text))
          throw new Error('Start each rule with a short title and a colon.');
        const format = readProjectMemoryText(text, 'rule');
        return makeMemory(text, USER, Date.now(), { format, authorship: 'user' }).stored;
      });
      const next = setTeamSection(content, layer, lines);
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
        {
          format: change.format,
          authorship: old?.details?.authorship ?? (old ? undefined : 'user'),
          lifetime: old?.details?.lifetime,
          lastUsedAt: old?.details?.lastUsedAt,
        },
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

function item(part: Omit<ProjectContextItem, 'tokens'>): ProjectContextItem {
  return { ...part, tokens: approxTokens(part.text) };
}

function noteLine({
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

export async function openNote(projects: ProjectService, projectId: string, name = '') {
  const path = name.startsWith('notes/') ? name : `notes/${name}`;
  const file = path.endsWith('.md') ? path : `${path}.md`;
  if (isPrivateLegacyProjectNote(file)) {
    throw new Error(`${file} does not exist yet.`);
  }
  return { path: file, ...(await projects.readFile(projectId, file)) };
}

/** Every note by title, so a task opens only what it needs. */
export async function noteList(projects: ProjectService, projectId: string) {
  const notes = await readNotes(projects, projectId, await projects.files(projectId));
  const content = notes.map(({ note, name }) => noteLine({ ...note, title: name })).join('\n');
  return { path: 'notes/', content: content || 'No notes yet.', version: fileVersion(content) };
}
