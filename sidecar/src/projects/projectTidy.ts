/* A Project tidies its own memory: the lead is asked in a wake and answers with
   one tidy_memory call, which is applied whole or not at all. Only lines the
   team wrote on its own change, and every line taken out is kept for the user to
   bring back. A lead that fails, stops or never answers leaves memory alone. */
import {
  prepareProjectMemory,
  type ProjectContext,
  type ProjectContextChange,
  type ProjectMemoryCategory,
  type ProjectTidyDays,
} from '@droidex/protocol';

import { setTeamSection } from './formats.js';
import { localTime } from './localTime.js';
import { makeMemory, memoryFits, memoryLines, readMemoryEntry } from './projectMemory.js';
import { TIDY_HEADING } from './projectMessages.js';
import { holdsSlot } from './projectStateHelpers.js';
import type { ProjectService } from './ProjectService.js';
import type { ProjectRecord, ProjectTidy } from './types.js';

/** A scheduled tidy-up waits for this many new lines, so it never spends for nothing. */
const MIN_NEW_LINES = 20;
/** A busy Project is tried again after this. */
const LATER_MS = 60 * 60_000;
/** The lead has this long to answer. */
const ANSWER_MS = 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const KEPT_REMOVED = 200;
const NOTE = 'notes/from-memory.md';

type Projects = Pick<ProjectService, 'find' | 'readFile' | 'changeStops'>;

export interface TidyChange {
  /** Memory lines, exactly as written. */
  lines: string[];
  /** One line that takes their place. */
  replacement?: string;
  category?: ProjectMemoryCategory;
  /** Keep them in a note, read only when a task needs it. */
  toNote?: boolean;
}

export const newTidy = (now: number): ProjectTidy => ({ everyDays: 7, dueAt: now + 7 * DAY_MS });

export function tidyView(
  record: Pick<ProjectRecord, 'tidy'>,
  memory: readonly string[],
  now = Date.now(),
): ProjectContext['tidy'] {
  const { everyDays, dueAt, lastAt, askedAt, undo, removed = [] } = record.tidy ?? {};
  const waiting = askedAt !== undefined && now - askedAt < ANSWER_MS;
  return {
    ...(everyDays !== undefined && { everyDays }),
    ...(dueAt !== undefined && { nextAt: dueAt }),
    ...(lastAt !== undefined && { lastAt }),
    ...(waiting && { askedAt }),
    ...(askedAt !== undefined && !waiting && { unanswered: true }),
    ...(undo && { canUndo: true }),
    removed: removed
      .filter(({ text }) => !memory.includes(text))
      .map(({ text, at }) => ({ text, at }))
      .reverse(),
  };
}

async function readMemory(projects: Projects, projectId: string) {
  const { content, version } = await projects.readFile(projectId, 'TEAM.md');
  const entries = memoryLines(content);
  return { content, version, lines: [...entries.keys()], entries };
}

/** Saves a change to a Project's tidy-up; `tell` wakes the lead with it. */
async function save(
  projects: Projects,
  projectId: string,
  change: (tidy: ProjectTidy, record: ProjectRecord) => ProjectTidy | undefined,
  tell?: string,
): Promise<boolean> {
  return projects.changeStops(projectId, (record) => {
    const tidy = change(record.tidy ?? {}, record);
    return tidy && { record: { ...record, tidy }, tell };
  });
}

const without = (lines: readonly string[] | undefined, gone: readonly string[]) =>
  (lines ?? []).filter((line) => !gone.includes(line));

/** Adds lines to what can be brought back. */
function binned(
  tidy: ProjectTidy,
  lines: readonly string[],
  at: number,
  entries: ReadonlyMap<string, string>,
): ProjectTidy['removed'] {
  const kept = (tidy.removed ?? []).filter(({ text }) => !lines.includes(text));
  return [...kept, ...lines.map((text) => ({ text, at, stored: entries.get(text) }))].slice(
    -KEPT_REMOVED,
  );
}

const isBusy = (record: ProjectRecord) =>
  record.heldLead !== undefined ||
  record.inbox.length > 0 ||
  record.tasks.some((task) => task.workers.some(holdsSlot));

function request(): string {
  return `${TIDY_HEADING}:\nCall tidy_memory to see what you may change, then once with your changes. Merge repeats, shorten wordy lines, drop stale ones, and move optional detail to a note. Use a short title and one or two sentences for replacements. Leave uncertain lines. Pass [] if nothing changes. Keep this internal.`;
}

/** Asks the lead when a tidy-up is due, or says why the user's own request cannot run. */
export async function askTidy(
  projects: Projects,
  projectId: string,
  byUser = false,
  now = Date.now(),
): Promise<void> {
  const due = (record: ProjectRecord) =>
    byUser || (record.tidy?.dueAt !== undefined && record.tidy.dueAt <= now);
  const record = projects.find(projectId);
  if (!record || !due(record)) return;
  if (record.archivedAt !== undefined) throw new Error('Restore the Project to tidy its memory.');
  if (byUser && record.heldLead !== undefined)
    throw new Error('The lead has stopped, so it cannot tidy now.');
  const every = record.tidy?.everyDays;
  const next = every === undefined ? undefined : now + every * DAY_MS;
  const wait = (at: number | undefined) =>
    save(projects, projectId, (tidy, current) =>
      due(current) ? { ...tidy, dueAt: at } : undefined,
    );
  if (!byUser && isBusy(record)) {
    await wait(now + LATER_MS);
    return;
  }
  let lines: string[];
  try {
    ({ lines } = await readMemory(projects, projectId));
  } catch (error) {
    if (byUser) throw error;
    await wait(now + LATER_MS);
    return;
  }
  const team = record.tidy?.team ?? [];
  const nothing = !lines.some((line) => team.includes(line));
  if (byUser && nothing)
    throw new Error(
      'Nothing to tidy. Only lines the team wrote on its own are tidied; yours stay as they are.',
    );
  if (!byUser && (nothing || without(lines, record.tidy?.seen ?? []).length < MIN_NEW_LINES)) {
    await wait(next);
    return;
  }
  const asked = record.inbox.some(({ text }) => text.startsWith(TIDY_HEADING));
  await save(
    projects,
    projectId,
    (tidy, current) =>
      due(current) ? { ...tidy, askedAt: now, dueAt: next ?? tidy.dueAt } : undefined,
    asked ? undefined : request(),
  );
}

/** What tidy_memory may change, for the lead to read. */
export async function tidyLines(projects: Projects, projectId: string) {
  const tidy = openRequest(projects, projectId);
  const { lines } = await readMemory(projects, projectId);
  const theirs = lines.filter((line) => tidy.team?.includes(line));
  return { lines: theirs, mayRemove: limitOf(theirs.length) };
}

const limitOf = (count: number) => Math.max(2, Math.floor(count / 2));

function openRequest(projects: Projects, projectId: string): ProjectTidy {
  const record = projects.find(projectId);
  const tidy = record?.tidy;
  if (
    !record ||
    record.archivedAt !== undefined ||
    tidy?.askedAt === undefined ||
    Date.now() - tidy.askedAt >= ANSWER_MS
  )
    throw new Error('DROIDEX has not asked for a tidy-up, or the user changed memory since.');
  return tidy;
}

/** The lines left after the changes, or why they are refused. */
function tidied(lines: readonly string[], team: readonly string[], changes: readonly TidyChange[]) {
  const used = new Set<string>();
  const added: string[] = [];
  const moved: string[] = [];
  let next = [...lines];
  for (const { lines: from, replacement, toNote } of changes) {
    if (toNote && replacement !== undefined)
      throw new Error('Move lines or replace them, not both.');
    for (const line of from) {
      if (!lines.includes(line) || used.has(line))
        throw new Error(`Memory has no line "${line}" to change. Read it again.`);
      if (!team.includes(line))
        throw new Error(`The user's line "${line}" stays as it is. Leave it out.`);
      used.add(line);
    }
    const at = next.indexOf(from[0]);
    next = next.filter((line) => !from.includes(line));
    if (toNote) moved.push(...from);
    if (replacement === undefined) continue;
    if (lines.includes(replacement) && !from.includes(replacement))
      throw new Error(`Memory already has the line "${replacement}".`);
    if (next.includes(replacement)) continue;
    next.splice(at, 0, replacement);
    if (!lines.includes(replacement)) added.push(replacement);
  }
  const removed = lines.filter((line) => !next.includes(line));
  const limit = limitOf(lines.filter((line) => team.includes(line)).length);
  if (removed.length > limit)
    throw new Error(`One tidy-up takes out ${String(limit)} lines at most. Change fewer.`);
  if (lines.length && !next.length) throw new Error('A tidy-up never leaves memory empty.');
  return { next, removed, added, moved };
}

type Writer = Projects & Pick<ProjectService, 'writeFile' | 'readFileIfPresent'>;

/**
 * The lead's one answer. What it takes out is saved for the user before TEAM.md
 * changes, and TEAM.md changes only from the version that was read.
 */
export async function tidyMemory(
  projects: Writer,
  projectId: string,
  changes: readonly TidyChange[],
  checkCurrent: () => void,
): Promise<{ removed: number; moved: number }> {
  const { content, version, lines, entries } = await readMemory(projects, projectId);
  checkCurrent();
  const asked = openRequest(projects, projectId);
  const replacements = new Map<string, string>();
  const prepared = changes.map((change) => {
    if (!change.replacement) return change;
    const originals = change.lines.map(
      (line) => readMemoryEntry(entries.get(line) ?? line).details?.original ?? line,
    );
    const first = readMemoryEntry(entries.get(change.lines[0]) ?? '').details;
    const format = prepareProjectMemory(change.replacement, change.category ?? first?.category);
    const entry = makeMemory(
      originals.join('\n\n'),
      first?.source ?? 'Project memory',
      first?.at ?? Date.now(),
      { format },
    );
    if (!memoryFits(entry.text, change.lines.join('\n- ')))
      throw new Error('A memory replacement must fit in the space of the lines it replaces.');
    replacements.set(entry.text, entry.stored);
    return { ...change, replacement: entry.text };
  });
  const result = tidied(lines, asked.team ?? [], prepared);
  const { next, removed, added, moved } = result;
  const now = Date.now();
  if (removed.length) {
    await save(projects, projectId, (tidy) => ({
      ...tidy,
      removed: binned(tidy, removed, now, entries),
    }));
    if (moved.length)
      await appendNote(
        projects,
        projectId,
        moved.map((line) => readMemoryEntry(entries.get(line) ?? line).details?.original ?? line),
      );
    checkCurrent();
    openRequest(projects, projectId);
    await projects.writeFile(
      projectId,
      'TEAM.md',
      setTeamSection(
        content,
        'decisions',
        next.map((line) => entries.get(line) ?? replacements.get(line) ?? line),
      ),
      version,
    );
  }
  await save(projects, projectId, (tidy) => {
    const done: ProjectTidy = {
      ...tidy,
      lastAt: now,
      seen: next,
      team: [...without(tidy.team, removed), ...added],
      ...(removed.length && { undo: { removed, added } }),
    };
    delete done.askedAt;
    return done;
  });
  return { removed: removed.length, moved: moved.length };
}

async function appendNote(projects: Writer, projectId: string, lines: readonly string[]) {
  const note = await projects.readFileIfPresent(projectId, NOTE);
  const start = `by Tidy, ${localTime(Date.now())}\n\n# Moved from memory\n\n`;
  const before = note ? `${note.content.trimEnd()}\n` : start;
  const added = lines.map((line) => `- ${line.replaceAll('\n', '\n  ')}\n`).join('');
  await projects.writeFile(projectId, NOTE, before + added, note?.version);
}

/**
 * The lead's `remember`. A line it wrote on its own is the team's to tidy; one
 * the user asked for, or that replaces one of theirs, stays theirs.
 */
export async function leadRemembered(
  projects: Projects,
  projectId: string,
  change: { text: string; replaces?: string; asked: boolean },
  write: () => Promise<{ changed: boolean }>,
) {
  const { text, replaces, asked } = change;
  const { lines, entries } = await readMemory(projects, projectId);
  const replaced = replaces !== undefined && replaces !== text && lines.includes(replaces);
  if (replaced)
    await save(projects, projectId, (tidy) => ({
      ...tidy,
      removed: binned(tidy, [replaces], Date.now(), entries),
    }));
  const result = await write();
  if (result.changed && !lines.includes(text)) {
    await save(projects, projectId, (tidy) => {
      const theirs = !asked && (replaces === undefined || tidy.team?.includes(replaces));
      const team = without(tidy.team, [text, ...(replaced ? [replaces] : [])]);
      return { ...tidy, team: theirs ? [...team, text] : team };
    });
  }
  return result;
}

/** The user changed memory themselves: a tidy-up under way is off, and the line is theirs. */
export async function userChanged(projects: Projects, projectId: string, line: string) {
  await save(projects, projectId, (tidy) => {
    const next = { ...tidy, team: without(tidy.team, [line]) };
    delete next.askedAt;
    return next;
  });
}

/** The user's side of the tidy-up, from the Project's settings. */
export async function changeTidy(
  projects: Writer,
  projectId: string,
  change: Extract<
    ProjectContextChange,
    { kind: 'tidy-every' | 'tidy-now' | 'tidy-undo' | 'restore' }
  >,
): Promise<void> {
  if (projects.find(projectId)?.archivedAt !== undefined)
    throw new Error('Restore the Project to change its memory.');
  if (change.kind === 'tidy-now') {
    await askTidy(projects, projectId, true);
    return;
  }
  if (change.kind === 'tidy-every') {
    await setSchedule(projects, projectId, change.days);
    return;
  }
  const { content, version, entries } = await readMemory(projects, projectId);
  const tidy = projects.find(projectId)?.tidy;
  const undo = tidy?.undo;
  if (change.kind === 'tidy-undo' && !undo) throw new Error('There is no tidy-up to undo.');
  const back = change.kind === 'restore' ? [change.text] : (undo?.removed ?? []);
  const drop = change.kind === 'restore' ? [] : (undo?.added ?? []);
  for (const line of drop) if (tidy?.team?.includes(line)) entries.delete(line);
  for (const line of back) {
    const stored = tidy?.removed?.find(({ text }) => text === line);
    if (!entries.has(line) && stored) entries.set(line, stored.stored ?? line);
  }
  const next = setTeamSection(content, 'decisions', [...entries.values()]);
  if (next !== content) await projects.writeFile(projectId, 'TEAM.md', next, version);
  // What was brought back is the user's now, so the next tidy-up leaves it.
  await save(projects, projectId, (tidy) => {
    const done: ProjectTidy = {
      ...tidy,
      team: without(tidy.team, [...back, ...drop]),
      removed: (tidy.removed ?? []).filter(({ text }) => !back.includes(text)),
    };
    delete done.askedAt;
    if (change.kind === 'tidy-undo') delete done.undo;
    return done;
  });
}

async function setSchedule(projects: Projects, projectId: string, days: ProjectTidyDays | null) {
  await save(projects, projectId, (tidy) => {
    const next: ProjectTidy = { ...tidy, everyDays: days ?? undefined };
    next.dueAt = days === null ? undefined : Date.now() + days * DAY_MS;
    if (days === null) delete next.askedAt;
    return next;
  });
}
