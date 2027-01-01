import {
  PROJECT_MEMORY_CATEGORIES,
  PROJECT_MEMORY_LINE_LIMIT,
  PROJECT_MEMORY_TITLE_LIMIT,
  PROJECT_MEMORY_LAYERS,
  PROJECT_MEMORY_LAYER_KEYS,
  PROJECT_MEMORY_TITLE_BYTES,
  MEMORY_BUDGET,
  isProjectMemorySummary,
  memoryBudgetError,
  memoryBytes,
  memorySection,
  prepareProjectMemory,
  projectMemoryText,
  readProjectMemoryText,
  type ProjectContext,
  type ProjectMemoryCategory,
  type ProjectMemoryFields,
  type ProjectMemoryLayer,
  type ProjectMemoryDraft,
} from '@droidex/protocol';
import { z } from 'zod';
import { approxTokens } from '../library/approxTokens.js';
import { parseTeam, parseTeamRouting, renderTeam, setTeamSection, type Team } from './formats.js';
import { fileVersion } from './projectFolder.js';

type Details = NonNullable<ProjectContext['memoryDetails']>[string] & {
  inferredCategory?: true;
  expiresWhenTaskDone?: string;
};
const detailsSchema = z.object({
  category: z.enum(PROJECT_MEMORY_CATEGORIES),
  source: z.string(),
  at: z.number().finite(),
  original: z.string().optional(),
  authorship: z.enum(['user', 'lead']).optional(),
  lifetime: z.enum(['lasting', '30-days', '7-days']).optional(),
  lastUsedAt: z.number().finite().optional(),
  expiresWhenTaskDone: z.string().optional(),
  inferredCategory: z.literal(true).optional(),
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

export function memoryLines(content: string, layer: ProjectMemoryLayer = 'decisions') {
  const team = parseTeam(content);
  if (!team.ok) throw new Error(team.problems.join('\n'));
  return new Map((team.value[layer] ?? []).map((stored) => [readMemoryEntry(stored).text, stored]));
}

const layers = PROJECT_MEMORY_LAYER_KEYS;

function entryText(stored: string) {
  const entry = readMemoryEntry(stored);
  return (
    entry.text +
    (entry.details && !entry.details.inferredCategory ? ` [${entry.details.category}]` : '')
  );
}

export function memoryTitle(text: string): string {
  const { title } = readProjectMemoryText(text, 'decision');
  let short = '';
  for (const char of title) {
    if (memoryBytes(short + char) > PROJECT_MEMORY_TITLE_BYTES) break;
    short += char;
  }
  return short.trimEnd();
}

export function teamForAgent(content: string, lead = false): string {
  const team = parseTeam(content);
  if (!team.ok) return 'The user needs to review TEAM.md in Project Memory.';
  const text = (entry: string) => readMemoryEntry(entry).text;
  return [
    memorySection('Instructions', team.value.rules.map(text)),
    lead && memorySection('Lead instructions', (team.value.leadRules ?? []).map(text)),
    memorySection(
      'Feature decisions',
      team.value.decisions.map((entry) => memoryTitle(text(entry))),
    ),
  ]
    .filter(Boolean)
    .join('\n')
    .trimEnd();
}

export function projectMemoryUsage(
  content: string | undefined,
  library: { global: number; projectLibrary: number },
) {
  const team = content === undefined ? undefined : parseTeam(content);
  const layer = (key: ProjectMemoryLayer) => {
    const entries = team?.ok ? (team.value[key] ?? []) : [];
    return {
      bytes:
        key === 'rules' && team && !team.ok
          ? memoryBytes(content ?? '')
          : memoryBytes(memorySection(PROJECT_MEMORY_LAYERS[key].label, entries.map(entryText))),
      entries: entries.length,
    };
  };
  const rules = layer('rules');
  const leadRules = layer('leadRules');
  const decisions = layer('decisions');
  const project = rules.bytes + leadRules.bytes + decisions.bytes + library.projectLibrary;
  return {
    global: library.global,
    projectLibrary: library.projectLibrary,
    rules,
    leadRules,
    decisions,
    project,
    total: library.global + project,
  };
}

type Usage = ReturnType<typeof projectMemoryUsage>;

export function projectMemoryProblems(after: Usage): string[] {
  const problems: string[] = [];
  const bytes = (label: string, used: number, limit: number) => {
    if (used > limit)
      problems.push(
        `${label} uses ${String(used)} B of ${String(limit)} B (${String(used - limit)} B over).`,
      );
  };
  bytes('Project memory', after.project, MEMORY_BUDGET.project);
  for (const key of layers) {
    const limit = PROJECT_MEMORY_LAYERS[key];
    bytes(limit.label, after[key].bytes, limit.bytes);
    if (after[key].entries > limit.entries)
      problems.push(
        `${limit.label} has ${String(after[key].entries)} entries. Keep ${String(limit.entries)} or fewer.`,
      );
  }
  return problems;
}

function titleKey(title: string) {
  return title.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}

export function requireMemoryTeam(content: string): Team {
  const team = parseTeam(content);
  if (!team.ok) throw new Error(team.problems.join('\n'));
  return team.value;
}

export function checkMemoryTeam(
  content: string,
  previous: string | undefined,
  library: Parameters<typeof projectMemoryUsage>[1],
  strict = false,
  restoredDecisions: readonly string[] = [],
) {
  const team = requireMemoryTeam(content);
  const old = previous === undefined ? undefined : parseTeam(previous);
  const before = projectMemoryUsage(previous, library);
  const after = projectMemoryUsage(content, library);
  const changed = layers.filter((key) => {
    const prior = old?.ok ? (old.value[key] ?? []) : [];
    const next = team[key] ?? [];
    return JSON.stringify(prior.map(entryText)) !== JSON.stringify(next.map(entryText));
  });
  const problems = strict ? projectMemoryProblems(after) : [];
  if (
    !strict &&
    changed.length &&
    after.project > MEMORY_BUDGET.project &&
    after.project >= before.project
  )
    problems.push(
      memoryBudgetError('Project memory', before.project, after.project, MEMORY_BUDGET.project),
    );
  for (const key of layers) {
    const limit = PROJECT_MEMORY_LAYERS[key];
    if (!strict && changed.includes(key)) {
      if (after[key].bytes > limit.bytes && after[key].bytes >= before[key].bytes)
        problems.push(
          memoryBudgetError(limit.label, before[key].bytes, after[key].bytes, limit.bytes),
        );
      if (
        after[key].entries > limit.entries &&
        (after[key].entries > before[key].entries ||
          (after[key].entries === before[key].entries && after[key].bytes >= before[key].bytes))
      )
        problems.push(
          `${limit.label} has ${String(after[key].entries)} entries. Keep ${String(limit.entries)} or fewer.`,
        );
    }
    const entries = (team[key] ?? []).map(readMemoryEntry);
    const prior = new Set(
      (old?.ok ? (old.value[key] ?? []) : []).map((entry) => readMemoryEntry(entry).text),
    );
    const titles = entries.map(({ text }) => titleKey(memoryTitle(text)));
    for (const [i, { text }] of entries.entries()) {
      if (!strict && (prior.has(text) || (key === 'decisions' && restoredDecisions.includes(text))))
        continue;
      const { title, body } = readProjectMemoryText(text, 'decision');
      if (!/^[^:：\r\n]+(?:：|: +)\S/.test(text) || memoryBytes(title) > PROJECT_MEMORY_TITLE_BYTES)
        problems.push(
          `Use a short title (up to ${String(PROJECT_MEMORY_TITLE_BYTES)} B), followed by a colon and a summary.`,
        );
      else if (!isProjectMemorySummary(body))
        problems.push('Use one or two sentences for the summary.');
      const duplicated =
        titles.lastIndexOf(titles[i]) !== titles.indexOf(titles[i]) ||
        layers.some(
          (other) =>
            other !== key &&
            (team[other] ?? []).some(
              (entry) => titleKey(memoryTitle(readMemoryEntry(entry).text)) === titles[i],
            ),
        );
      if (duplicated)
        problems.push(
          `“${title}” already exists in ${PROJECT_MEMORY_LAYERS[key].label}. Edit that entry instead.`,
        );
    }
  }
  if (problems.length) throw new Error([...new Set(problems)].join('\n'));
  return after;
}

function memorySource(details?: Details): string {
  if (details?.authorship === 'user') return 'Written by you';
  if (details?.authorship === 'lead') return 'Lead proposal · approved by you';
  return 'Legacy · source unconfirmed';
}

export function makeMemory(
  original: string,
  source: string,
  at: number,
  options: { category?: ProjectMemoryCategory; format?: ProjectMemoryFields } & Pick<
    Details,
    'authorship' | 'lifetime' | 'lastUsedAt'
  > = {},
) {
  const format = options.format ?? prepareProjectMemory(original, options.category);
  const { title, body } = format;
  const text = projectMemoryText(format);
  if (
    !title.trim() ||
    /[:：\r\n]/.test(title) ||
    title.length > PROJECT_MEMORY_TITLE_LIMIT ||
    memoryBytes(title) > PROJECT_MEMORY_TITLE_BYTES ||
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
    ...(options.authorship && { authorship: options.authorship }),
    ...(options.lifetime && { lifetime: options.lifetime }),
    ...(options.lastUsedAt !== undefined && { lastUsedAt: options.lastUsedAt }),
  };
  return { text, stored: storedEntry(text, details) };
}

function storedEntry(text: string, details: Details) {
  const json = JSON.stringify(details).replaceAll('--', '\\u002d\\u002d');
  return text + MARK + json + ' -->';
}

export function memoryCleanupEntries(content: string) {
  const parsed = parseTeam(content);
  const grouped = parsed.ok ? parsed.value : { rules: [content], leadRules: [], decisions: [] };
  return layers.flatMap((layer) =>
    (grouped[layer] ?? []).map((stored, index) => {
      const { text, details } = readMemoryEntry(stored);
      return {
        entry: {
          id: `${layer}-${String(index)}`,
          layer,
          text,
          source: memorySource(details),
          original: details?.original,
        },
        stored,
      };
    }),
  );
}

export const memoryCleanupJournal = z.object({
  at: z.number().finite(),
  before: z.string(),
  afterVersion: z.string(),
  shared: z.array(z.object({ id: z.string(), text: z.string() })),
});

export function planMemoryCleanup(
  content: string,
  draft: ProjectMemoryDraft,
  library: Parameters<typeof projectMemoryUsage>[1],
  at: number,
) {
  const canShare = parseTeam(content).ok;
  const original = memoryCleanupEntries(content);
  const entries = (layer: ProjectMemoryLayer) =>
    draft[layer]
      .split(/\r\n?|\n/)
      .map((line) => line.trim().replace(/^-\s+/, ''))
      .filter(Boolean)
      .map(
        (line) =>
          original.find(({ entry }) => entry.layer === layer && entry.text === line)?.stored ??
          storedEntry(line, {
            source: 'You',
            authorship: 'user',
            at,
            inferredCategory: true,
            category: layer === 'decisions' ? prepareProjectMemory(line).category : 'rule',
          }),
      );
  const team: Team = {
    rules: entries('rules'),
    leadRules: entries('leadRules'),
    decisions: entries('decisions'),
    routing: parseTeamRouting(content),
  };
  const next = renderTeam(team);
  const usage = projectMemoryUsage(next, library);
  const problems: string[] = [];
  try {
    checkMemoryTeam(next, content, library, true);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    problems.push(error.message);
  }
  const kept = layers.flatMap((layer) =>
    (team[layer] ?? []).map((stored) => ({ layer, text: readMemoryEntry(stored).text })),
  );
  const privateEntries = new Set(draft.privateEntries);
  const discard = new Set(draft.discardEntries);
  const changes = original.map(({ entry }) => {
    const match = kept.find(({ layer, text }) => layer === entry.layer && text === entry.text);
    const replacement = kept.find(
      ({ text }) => titleKey(memoryTitle(text)) === titleKey(memoryTitle(entry.text)),
    );
    const action = match
      ? 'keep'
      : discard.has(entry.id)
        ? 'delete'
        : replacement
          ? 'merge'
          : 'archive';
    if (match && discard.has(entry.id))
      problems.push(`Remove “${memoryTitle(entry.text)}” from the draft before deleting it.`);
    return {
      ...entry,
      action,
      replacement: action === 'merge' ? replacement?.text : undefined,
      shared:
        (action === 'archive' || action === 'merge') &&
        entry.layer !== 'leadRules' &&
        canShare &&
        !privateEntries.has(entry.id),
    } as const;
  });
  return { next, usage, problems, changes, kept };
}

export function memoryCleanupRevision(
  content: string,
  plan: ReturnType<typeof planMemoryCleanup>,
  at: number,
) {
  const shared = plan.changes
    .filter(({ shared }) => shared)
    .map(({ id, text, original }) => ({ id, text: original ?? text }));
  const id = fileVersion(
    JSON.stringify([
      content,
      plan.kept,
      plan.changes.map(({ id, action, shared }) => [id, action, shared]),
    ]),
  );
  const next = plan.next.replace('# TEAM\n', `# TEAM\n<!-- droidex-memory-cleanup ${id} -->\n`);
  const journal = { at, before: content, afterVersion: fileVersion(next), shared };
  return { id, next, journal };
}

export function memoryFits(text: string, previous: string): boolean {
  return text.length <= previous.length && approxTokens(text) <= approxTokens(previous);
}

export function writeMemoryEntry(
  content: string,
  section: ProjectMemoryLayer,
  entry: ReturnType<typeof makeMemory>,
  replaces?: string,
): string {
  const lines = memoryLines(content, section);
  if (replaces !== undefined && !lines.has(replaces))
    throw new Error('This memory changed. Reopen it and try again.');
  if (lines.has(entry.text) && entry.text !== replaces) {
    if (replaces !== undefined) throw new Error('This memory already exists.');
    return content;
  }
  const next = Array.from(lines, ([text, stored]) => (text === replaces ? entry.stored : stored));
  if (replaces === undefined) next.push(entry.stored);
  return setTeamSection(content, section, next);
}
