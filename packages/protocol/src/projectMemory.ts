export const PROJECT_MEMORY_CATEGORIES = ['rule', 'decision', 'preference', 'environment'] as const;
export type ProjectMemoryCategory = (typeof PROJECT_MEMORY_CATEGORIES)[number];

export interface ProjectMemoryFields {
  title: string;
  body: string;
  category: ProjectMemoryCategory;
}

export const PROJECT_MEMORY_TITLE_LIMIT = 90;
export const PROJECT_MEMORY_LINE_LIMIT = 300;

const TITLED = /^([^:：\n]{1,90})(?:：|: +)(\S.*)$/s;
const SENTENCE = /[。！？]+|[.!?]+(?=\s|$)/gu;
const SENTENCES = new Intl.Segmenter(undefined, { granularity: 'sentence' });

export function isProjectMemorySummary(body: string): boolean {
  const parts = SENTENCES.segment(body.trim())[Symbol.iterator]();
  parts.next();
  parts.next();
  return parts.next().done === true;
}

function shortened(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit - 1);
  const space = head.lastIndexOf(' ');
  return (space > limit * 0.75 ? head.slice(0, space) : head).trimEnd() + '…';
}

function inferCategory(text: string): ProjectMemoryCategory {
  if (
    /偏好|习惯|喜欢|\b(?:prefer|preference|like to|keep .+ (?:brief|to |under |within ))/i.test(
      text,
    )
  )
    return 'preference';
  if (
    /必须|禁止|严禁|不得|不要|只允许|\b(?:must|never|always|required|verify|do not|before)\b/i.test(
      text,
    )
  )
    return 'rule';
  if (/环境|服务器|路径|端口|\b(?:staging|environment|server|localhost|port|version)\b/i.test(text))
    return 'environment';
  return 'decision';
}

function draftTitle(first: string, line: string): string {
  const topic = /^keep (.+?) (?:to|under|within) /i.exec(first)?.[1] ?? first;
  const title = topic.replace(/[:：]/g, ' ').trim() || line.replace(/[:：]/g, '').trim();
  const cased = title.charAt(0).toUpperCase() + title.slice(1);
  if (memoryBytes(cased) <= PROJECT_MEMORY_TITLE_BYTES) return cased;
  let short = '';
  for (const char of cased) {
    if (memoryBytes(short + char + '…') > PROJECT_MEMORY_TITLE_BYTES) break;
    short += char;
  }
  return short.trimEnd() + '…';
}

/** An extractive draft. The original remains available when the draft is shortened or edited. */
export function prepareProjectMemory(
  text: string,
  category?: ProjectMemoryCategory,
): ProjectMemoryFields {
  const line = text.trim().replace(/\s+/g, ' ');
  const titled = TITLED.exec(line);
  const source = titled?.[2] ?? line;
  const ends = [...source.matchAll(SENTENCE)];
  const second = ends.at(1);
  const preview = second ? source.slice(0, second.index + second[0].length) : source;
  const first = source.slice(0, ends.at(0)?.index ?? source.length);
  const title = titled ? titled[1].trim() : draftTitle(first, line);
  return {
    title,
    body: shortened(preview, PROJECT_MEMORY_LINE_LIMIT - title.length - 1),
    category: category ?? inferCategory(line),
  };
}

export function readProjectMemoryText(
  text: string,
  category: ProjectMemoryCategory,
): ProjectMemoryFields {
  const titled = TITLED.exec(text);
  return titled
    ? { title: titled[1].trim(), body: titled[2], category }
    : prepareProjectMemory(text, category);
}

export function projectMemoryText({ title, body }: ProjectMemoryFields): string {
  return `${title.trim()}：${body.trim().replace(/\s+/g, ' ')}`;
}
import { memoryBytes, PROJECT_MEMORY_TITLE_BYTES } from './memoryBudget.js';
