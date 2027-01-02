export const MEMORY_BUDGET = { global: 1500, project: 4500, total: 6000 } as const;

/** Hard Unicode code-point ceiling for each Project's private `FirstMateMemory.md`. */
export const FIRST_MATE_MEMORY_MAX_CHARS = 2000;

export function normalizeFirstMateMemoryText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Counts Unicode code points (headings, Markdown, spaces, and LF newlines all included). */
export function countFirstMateMemoryChars(text: string): number {
  return Array.from(normalizeFirstMateMemoryText(text)).length;
}

export const PROJECT_MEMORY_LAYERS = {
  rules: { label: 'Instructions', bytes: 2000, entries: 10 },
  leadRules: { label: 'Lead instructions', bytes: 1400, entries: 10 },
  decisions: { label: 'Feature decisions', bytes: 2000, entries: 16 },
} as const;

export type ProjectMemoryLayer = keyof typeof PROJECT_MEMORY_LAYERS;
export const PROJECT_MEMORY_LAYER_KEYS = ['rules', 'leadRules', 'decisions'] as const;
export const PROJECT_MEMORY_TITLE_BYTES = 30;
export const PROJECT_MEMORY_ENTRY_GUIDE_BYTES = 300;

export interface ProjectMemoryDraft {
  rules: string;
  leadRules: string;
  decisions: string;
  privateEntries: string[];
  discardEntries: string[];
}

export function memoryBytes(text: string): number {
  return new TextEncoder().encode(text.replace(/\r\n?/g, '\n')).byteLength;
}

export function memorySection(title: string, entries: readonly string[]): string {
  return entries.length
    ? `## ${title}\n\n${entries.map((entry) => `- ${entry.replaceAll('\n', '\n  ')}\n`).join('')}`
    : '';
}

export function memoryBudgetError(label: string, before: number, after: number, limit: number) {
  return `${label} uses ${String(before)} B, would use ${String(after)} B of ${String(limit)} B (${String(after - limit)} B over). Shorten or merge entries to make room.`;
}
