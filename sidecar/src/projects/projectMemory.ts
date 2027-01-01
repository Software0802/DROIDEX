import {
  PROJECT_MEMORY_CATEGORIES,
  PROJECT_MEMORY_LINE_LIMIT,
  PROJECT_MEMORY_TITLE_LIMIT,
  isProjectMemorySummary,
  prepareProjectMemory,
  projectMemoryText,
  type ProjectContext,
  type ProjectMemoryCategory,
  type ProjectMemoryFields,
} from '@droidex/protocol';
import { z } from 'zod';
import { approxTokens } from '../library/approxTokens.js';
import { editTeamLine, parseTeam, renderTeam, setTeamSection } from './formats.js';

type Details = NonNullable<ProjectContext['memoryDetails']>[string];
const detailsSchema = z.object({
  category: z.enum(PROJECT_MEMORY_CATEGORIES),
  source: z.string(),
  at: z.number().finite(),
  original: z.string().optional(),
});
const MARK = '\n<!-- droidex-memory ';

export const MEMORY_GUIDE =
  'Use “Short title：one or two sentences”, one subject per entry. Keep the project’s language.';

/** The metadata lives with the Markdown bullet, outside the words sent to tasks. */
export function readMemoryEntry(stored: string): { text: string; details?: Details } {
  const index = stored.lastIndexOf(MARK);
  if (index < 0 || !stored.endsWith(' -->')) return { text: stored };
  try {
    const details = detailsSchema.safeParse(JSON.parse(stored.slice(index + MARK.length, -4)));
    if (details.success) return { text: stored.slice(0, index), details: details.data };
  } catch {
    // A manually edited bullet still reads in full if its metadata is invalid.
  }
  return { text: stored };
}

export function memoryLines(content: string) {
  const team = parseTeam(content);
  if (!team.ok) throw new Error(team.problems.join('\n'));
  return new Map(team.value.decisions.map((stored) => [readMemoryEntry(stored).text, stored]));
}

export function teamForAgent(content: string): string {
  const team = parseTeam(content);
  if (!team.ok) return content;
  const entries = team.value.decisions.map(readMemoryEntry);
  return entries.some(({ details }) => details)
    ? renderTeam({ ...team.value, decisions: entries.map(({ text }) => text) })
    : content;
}

export function makeMemory(
  original: string,
  source: string,
  at: number,
  options: { category?: ProjectMemoryCategory; format?: ProjectMemoryFields } = {},
) {
  const format = options.format ?? prepareProjectMemory(original, options.category);
  const { title, body } = format;
  const text = projectMemoryText(format);
  if (
    !title.trim() ||
    /[:：\r\n]/.test(title) ||
    title.length > PROJECT_MEMORY_TITLE_LIMIT ||
    !body.trim() ||
    text.length > PROJECT_MEMORY_LINE_LIMIT
  )
    throw new Error('Use a short title and summary, up to 300 characters together.');
  if (!isProjectMemorySummary(body)) throw new Error('Use one or two sentences for the summary.');
  const details: Details = {
    category: format.category,
    source,
    at,
    ...(original !== text && { original }),
  };
  const json = JSON.stringify(details).replaceAll('--', '\\u002d\\u002d');
  return { text, stored: text + MARK + json + ' -->' };
}

export function memoryFits(text: string, previous: string): boolean {
  return text.length <= previous.length && approxTokens(text) <= approxTokens(previous);
}

export function writeMemoryEntry(
  content: string,
  section: 'rules' | 'decisions',
  entry: string | ReturnType<typeof makeMemory>,
  replaces?: string,
): string {
  if (typeof entry === 'string') return editTeamLine(content, section, entry, replaces);
  const lines = memoryLines(content);
  if (replaces !== undefined && !lines.has(replaces))
    throw new Error('This memory changed. Reopen it and try again.');
  if (lines.has(entry.text) && entry.text !== replaces) {
    if (replaces !== undefined) throw new Error('This memory already exists.');
    return content;
  }
  const next = Array.from(lines, ([text, stored]) => (text === replaces ? entry.stored : stored));
  if (replaces === undefined) next.push(entry.stored);
  return setTeamSection(content, 'decisions', next);
}
