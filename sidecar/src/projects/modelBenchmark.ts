import { homedir, userInfo } from 'node:os';
import {
  PROVIDER_KINDS,
  type ProviderKind,
  type ReasoningEffort,
  type WorkKind,
  type WorkLevel,
  type WorkerRoute,
} from '@droidex/protocol';
import { reasoningEffortSchema } from '@droidex/protocol/wire';
import { z } from 'zod';

import type { LibraryService } from '../library/LibraryService.js';

const MODEL_BENCHMARK_ARTIFACT_PREFIX = 'model-benchmark-';
export const MODEL_BENCHMARK_DEFAULT_TITLE = 'Model Performance Benchmark';
export const MODEL_BENCHMARK_TAG = 'model-benchmark';

const LEDGER_META_PREFIX = 'model_benchmark:ledger:';
const INFLIGHT_META_PREFIX = 'model_benchmark:inflight:';
const MAX_MISTAKES_PER_ENTRY = 8;
const MAX_TITLE_CHARS = 120;
const MAX_MISTAKE_CHARS = 160;

export type ModelBenchmarkRole = 'worker' | 'lead';
export type ModelBenchmarkOutcome = 'success' | 'failed' | 'interrupted';

export interface ModelBenchmarkDifficulty {
  /** Scope breadth (0-3), null when no verifiable source exists. */
  scope: number | null;
  /** Cross-process / wire boundary span (0-3), null when no verifiable source exists. */
  crossProcess: number | null;
  /** Uncertainty / exploration level (0-3), null when no verifiable source exists. */
  unknown: number | null;
  /** Risk / blast radius / governance sensitivity (0-3), null when no verifiable source exists. */
  risk: number | null;
}

interface ModelBenchmarkDifficultyInput {
  scope?: number;
  cross_process?: number;
  unknown?: number;
  risk?: number;
}

export interface WorkerDifficultyContext {
  explicit?: ModelBenchmarkDifficultyInput;
  mayTouch?: readonly string[];
  changedFiles?: number;
  dependsOn?: readonly string[];
  assumptions?: readonly string[];
  kind?: WorkKind;
  basis?: string;
  isRedo?: boolean;
  hadGate?: boolean;
  hasActiveRestrictions?: boolean;
  hasBoundConditions?: boolean;
}

export interface WorkerLaunchBenchmarkMeta {
  taskTitle?: string;
  workKind?: WorkKind;
  basis?: string;
  redoCount?: number;
  mayTouch?: readonly string[];
  assumptions?: readonly string[];
  dependsOn?: readonly string[];
  explicitDifficulty?: ModelBenchmarkDifficultyInput;
}

export interface ModelBenchmarkEntry {
  runKey: string;
  lastSettlementKey: string;
  role: ModelBenchmarkRole;
  taskId: string | null;
  workerId: string | null;
  taskTitle: string | null;
  workKind: string | null;
  difficulty: ModelBenchmarkDifficulty;
  agent: ProviderKind | null;
  model: string | null;
  effort: ReasoningEffort | null;
  startedAt: number | null;
  endedAt: number | null;
  waitMs: number | null;
  activeMs: number | null;
  outcome: ModelBenchmarkOutcome;
  reworkCount: number;
  qualityReworkCount?: number;
  mistakes: string[];
}

/** A matching assignment knows the served level even if this run queued before it was rerouted. */
export function comparableBenchmark(
  entry: ModelBenchmarkEntry,
  route: (WorkerRoute & { assignmentId?: string }) | undefined,
  kind: WorkKind,
  level: WorkLevel,
  agent: ProviderKind,
  model: string,
): boolean {
  return (
    entry.role === 'worker' &&
    entry.workKind === kind &&
    entry.agent === agent &&
    entry.model === model &&
    route !== undefined &&
    route.modelBy !== 'moved' &&
    route.modelBy !== 'unplaced' &&
    route.kind === kind &&
    (route.assignmentId
      ? entry.lastSettlementKey === `${route.assignmentId}:${entry.outcome}`
      : entry.startedAt !== null && entry.startedAt > route.at) &&
    (route.servedLevel ?? route.level) === level &&
    (entry.qualityReworkCount !== undefined || entry.reworkCount === 0)
  );
}

export interface ModelBenchmarkLedger {
  version: 1;
  projectId: string;
  projectTitle: string;
  updatedAt: number;
  entries: ModelBenchmarkEntry[];
}

export function modelBenchmarkArtifactId(projectId: string): string {
  return `${MODEL_BENCHMARK_ARTIFACT_PREFIX}${projectId}`;
}

export function modelBenchmarkLedgerMetaKey(projectId: string): string {
  return `${LEDGER_META_PREFIX}${projectId}`;
}

export function modelBenchmarkInflightMetaKey(projectId: string): string {
  return `${INFLIGHT_META_PREFIX}${projectId}`;
}

export const EMPTY_DIFFICULTY: ModelBenchmarkDifficulty = {
  scope: null,
  crossProcess: null,
  unknown: null,
  risk: null,
};

const GENERIC_USERNAMES = new Set([
  'root',
  'user',
  'admin',
  'runner',
  'node',
  'builder',
  'worker',
  'test',
  'ci',
  'ubuntu',
  'mac',
  'guest',
  'app',
  'dev',
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let cachedPersonalPatterns: { home?: RegExp; user?: RegExp } | undefined;

function personalPatterns(): { home?: RegExp; user?: RegExp } {
  if (cachedPersonalPatterns) return cachedPersonalPatterns;
  const result: { home?: RegExp; user?: RegExp } = {};
  try {
    const home = homedir();
    if (home && home.length >= 4) {
      const normalized = home.replaceAll('\\', '/').replace(/\/+$/, '');
      const win = normalized.replaceAll('/', '\\\\');
      const expr =
        win === normalized ? escapeRegExp(normalized) : `(?:${escapeRegExp(normalized)}|${win})`;
      result.home = new RegExp(`${expr}(?:[\\\\/][^\\s"'<>|\`]*)*`, 'gi');
    }
  } catch {
    // Ignore when OS home directory is unavailable.
  }
  try {
    const username = userInfo().username.trim();
    if (username.length >= 3 && !GENERIC_USERNAMES.has(username.toLowerCase())) {
      result.user = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(username)}(?![A-Za-z0-9_])`, 'gi');
    }
  } catch {
    // Ignore when OS user info is unavailable.
  }
  cachedPersonalPatterns = result;
  return result;
}

/**
 * Strips credentials, local filesystem paths, emails, tailnet/local hosts,
 * and newlines/table separators so local benchmark records never leak secrets
 * or personal data.
 */
export function sanitizeBenchmarkText(
  raw: string | null | undefined,
  maxChars = MAX_MISTAKE_CHARS,
): string | null {
  if (typeof raw !== 'string') return null;
  let text = raw
    .split(/[\r\n\u0085\u2028\u2029]\s*at\s+/, 1)[0]
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
      '[redacted]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{8,}|fk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|anthropic-[A-Za-z0-9_-]{10,})\b/g,
      '[redacted]',
    )
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '[redacted]')
    .replace(
      /(\b(?:\w*_)?(?:api[ _-]?key|secret|password|passphrase|credential|authorization|(?:(?:access|refresh|auth|session|bearer)[ _-]?)?token)["']?\s*[:=]\s*|--(?:api-key|token|password|secret)\s+(?![:=]))("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s"',;]+)/gi,
      (_match, prefix: string, value: string) => {
        const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : '';
        return `${prefix}${quote}[redacted]${quote}`;
      },
    );

  const personal = personalPatterns();
  if (personal.home) text = text.replace(personal.home, '[path]');

  text = text
    .replace(/(?:\/(?:Users|home)\/[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)*)/g, '[path]')
    .replace(/(?:\/(?:private\/(?:var|tmp)|var\/folders|tmp|Volumes)\/[^\s"'`<>|]*)/g, '[path]')
    .replace(/(?:[A-Za-z]:\\(?:Users|Temp|Windows)\\[^\s"'`<>|]*)/gi, '[path]')
    .replace(/(?:[A-Za-z]:[\\/][^\s"'`<>|]+)/g, '[path]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(/\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:ts\.net|local)\b/gi, '[host]');

  if (personal.user) text = text.replace(personal.user, '[redacted]');

  const cleaned = text
    .replace(/[\r\n\t\u0085\u2028\u2029]+/g, ' ')
    .replaceAll('|', '/')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function sanitizeBenchmarkTitle(raw: string | null | undefined): string | null {
  return sanitizeBenchmarkText(raw, MAX_TITLE_CHARS);
}

/** Parses `BRIEF.md`'s `may touch` field into repo-relative globs. */
export function parseMayTouch(field: string | undefined): string[] {
  if (!field) return [];
  const trimmed = field.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return [];
  return trimmed
    .split(/\r\n?|\n/)
    .map((line) => line.trim().replace(/^-\s+/, '').trim())
    .filter((line) => line.length > 0 && line.toLowerCase() !== 'none');
}

export function workerLaunchBenchmark(
  taskTitle: string | undefined,
  mayTouchField: string | undefined,
  assumptions?: readonly string[],
  dependsOn?: readonly string[],
): WorkerLaunchBenchmarkMeta {
  return {
    ...(taskTitle ? { taskTitle } : {}),
    mayTouch: parseMayTouch(mayTouchField),
    ...(assumptions ? { assumptions } : {}),
    ...(dependsOn?.length ? { dependsOn } : {}),
  };
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(3, Math.trunc(value)));
}

function explicitScore(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isInteger(value) || value < 0 || value > 3) return undefined;
  return value;
}

const SENSITIVE_PATH_PATTERN =
  /(?:secret|keychain|auth|permission|restrict|security|store|database|sqlite|migrat|release|preload|electron\/main|packages\/protocol)/i;
const IPC_PATH_PATTERN = /(?:preload|bridge|ipc|channel|worker)/i;

/**
 * Computes the 4-axis difficulty scores (scope, crossProcess, unknown, risk)
 * from explicit input or verifiable task metadata. Any axis with no verifiable
 * source remains `null` rather than guessing.
 */
export function deriveWorkerDifficulty(ctx: WorkerDifficultyContext): ModelBenchmarkDifficulty {
  const globs = (ctx.mayTouch ?? [])
    .map((entry) => entry.trim().replaceAll('\\', '/').replace(/^\.\//, ''))
    .filter(Boolean);

  const explicitScope = explicitScore(ctx.explicit?.scope);
  let scope: number | null;
  if (explicitScope !== undefined) {
    scope = explicitScope;
  } else if (globs.length === 0 && ctx.changedFiles === undefined) {
    scope = null;
  } else {
    const areas = new Set(globs.map((glob) => glob.split('/')[0]).filter(Boolean));
    const hasRootWildcard = globs.some((glob) => glob === '**' || glob === '*' || glob === '**/*');
    const hasWildcard = globs.some((glob) => glob.includes('*'));
    const depCount = ctx.dependsOn?.length ?? 0;
    const changed = ctx.changedFiles ?? 0;
    if (hasRootWildcard || areas.size >= 3 || globs.length > 8 || changed > 15) scope = 3;
    else if (areas.size === 2 || globs.length >= 4 || changed >= 6 || depCount >= 2) scope = 2;
    else if (hasWildcard || globs.length >= 2 || changed >= 2 || depCount === 1) scope = 1;
    else scope = 0;
  }

  const explicitCross = explicitScore(ctx.explicit?.cross_process);
  let crossProcess: number | null;
  if (explicitCross !== undefined) {
    crossProcess = explicitCross;
  } else if (globs.length === 0) {
    crossProcess = null;
  } else {
    const surfaces = new Set<string>();
    let touchesProtocol = false;
    let touchesIpc = false;
    for (const glob of globs) {
      if (/^(?:src|remote-web)(?:\/|$)/.test(glob)) surfaces.add('renderer');
      if (/^electron(?:\/|$)/.test(glob)) surfaces.add('electron');
      if (/^sidecar(?:\/|$)/.test(glob)) surfaces.add('sidecar');
      if (/^relay(?:\/|$)/.test(glob)) surfaces.add('relay');
      if (/^packages\/protocol(?:\/|$)/.test(glob)) touchesProtocol = true;
      if (IPC_PATH_PATTERN.test(glob)) touchesIpc = true;
    }
    if (surfaces.size >= 3 || (surfaces.size >= 2 && touchesProtocol)) crossProcess = 3;
    else if (surfaces.size === 2 || (surfaces.size >= 1 && touchesProtocol)) crossProcess = 2;
    else if (touchesProtocol || touchesIpc) crossProcess = 1;
    else crossProcess = 0;
  }

  const explicitUnknown = explicitScore(ctx.explicit?.unknown);
  let unknown: number | null;
  if (explicitUnknown !== undefined) {
    unknown = explicitUnknown;
  } else if (ctx.kind === undefined && ctx.assumptions === undefined && ctx.basis === undefined) {
    unknown = null;
  } else {
    let base = 0;
    if (ctx.kind === 'research' || ctx.kind === 'reproduce' || ctx.kind === 'plan') base = 2;
    else if (ctx.kind === 'implement' || ctx.kind === 'fix') base = ctx.basis ? 1 : 2;
    else if (ctx.kind === 'review' || ctx.kind === 'operation') base = 1;
    if ((ctx.assumptions?.length ?? 0) >= 2) base += 1;
    if (ctx.isRedo) base += 1;
    if (
      ctx.basis &&
      (ctx.assumptions?.length ?? 0) === 0 &&
      ctx.kind !== 'research' &&
      ctx.kind !== 'reproduce'
    ) {
      base -= 1;
    }
    unknown = clampScore(base);
  }

  const explicitRisk = explicitScore(ctx.explicit?.risk);
  let risk: number | null;
  if (explicitRisk !== undefined) {
    risk = explicitRisk;
  } else if (
    ctx.kind !== 'implement' &&
    ctx.kind !== 'fix' &&
    ctx.kind !== 'operation' &&
    globs.length === 0 &&
    !ctx.hadGate &&
    !ctx.hasActiveRestrictions &&
    !ctx.hasBoundConditions
  ) {
    risk = null;
  } else {
    let score = ctx.kind === 'implement' || ctx.kind === 'fix' || ctx.kind === 'operation' ? 1 : 0;
    if (globs.some((glob) => SENSITIVE_PATH_PATTERN.test(glob))) score += 1;
    if (ctx.hadGate || ctx.hasActiveRestrictions || ctx.hasBoundConditions) score += 1;
    if ((crossProcess !== null && crossProcess >= 2) || (scope !== null && scope >= 3)) score += 1;
    risk = clampScore(score);
  }

  return { scope, crossProcess, unknown, risk };
}

export function mergeMistakes(
  existing: readonly string[],
  incoming: readonly (string | null | undefined)[],
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of [...existing, ...incoming]) {
    const clean = sanitizeBenchmarkText(item, MAX_MISTAKE_CHARS);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= MAX_MISTAKES_PER_ENTRY) break;
  }
  return result;
}

/**
 * Idempotently inserts or updates one benchmark entry. Replaying the exact same
 * `runKey` + `lastSettlementKey` is a strict no-op.
 */
export function upsertBenchmarkEntry(
  ledger: ModelBenchmarkLedger,
  incoming: ModelBenchmarkEntry,
  now: number,
): { ledger: ModelBenchmarkLedger; changed: boolean } {
  const index = ledger.entries.findIndex((entry) => entry.runKey === incoming.runKey);
  if (index < 0) {
    return {
      changed: true,
      ledger: {
        ...ledger,
        updatedAt: now,
        entries: [...ledger.entries, incoming],
      },
    };
  }
  const existing = ledger.entries[index];
  if (existing.lastSettlementKey === incoming.lastSettlementKey) {
    return { ledger, changed: false };
  }
  const merged: ModelBenchmarkEntry = {
    ...incoming,
    startedAt:
      existing.startedAt !== null && incoming.startedAt !== null
        ? Math.min(existing.startedAt, incoming.startedAt)
        : (incoming.startedAt ?? existing.startedAt),
    mistakes: mergeMistakes(existing.mistakes, incoming.mistakes),
  };
  const entries = ledger.entries.map((entry, idx) => (idx === index ? merged : entry));
  return {
    changed: true,
    ledger: {
      ...ledger,
      updatedAt: now,
      entries,
    },
  };
}

export function formatBenchmarkDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '';
  const rounded = Math.round(ms);
  if (rounded < 1000) return `${String(rounded)}ms`;
  if (rounded < 60_000) return `${(rounded / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(rounded / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${String(minutes)}m ${String(seconds)}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return `${String(hours)}h ${String(remMinutes)}m`;
}

function formatIso(ts: number | null): string {
  return ts === null || !Number.isFinite(ts) ? '' : new Date(ts).toISOString();
}

function formatScore(score: number | null): string {
  return score === null ? '' : String(score);
}

function formatTaskCell(entry: ModelBenchmarkEntry): string {
  if (entry.role === 'lead') {
    return entry.taskTitle ?? 'Lead';
  }
  const idPart = entry.taskId ?? '';
  const titlePart = entry.taskTitle ?? '';
  const workerPart = entry.workerId ? `(${entry.workerId})` : '';
  const main = idPart && titlePart ? `${idPart} · ${titlePart}` : idPart || titlePart;
  return [main, workerPart].filter(Boolean).join(' ');
}

function sumNullable(values: readonly (number | null)[]): number | null {
  let sum = 0;
  let hasValue = false;
  for (const value of values) {
    if (value !== null && Number.isFinite(value)) {
      sum += value;
      hasValue = true;
    }
  }
  return hasValue ? sum : null;
}

function escapeCell(value: string): string {
  return value
    .replaceAll('|', '/')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

export function renderModelBenchmarkMarkdown(ledger: ModelBenchmarkLedger): string {
  const projectLabel = sanitizeBenchmarkTitle(ledger.projectTitle);
  const summaryGroups = new Map<
    string,
    {
      role: ModelBenchmarkRole;
      agent: string;
      model: string;
      effort: string;
      runs: number;
      success: number;
      failed: number;
      interrupted: number;
      reworks: number;
      waits: (number | null)[];
      actives: (number | null)[];
    }
  >();

  for (const entry of ledger.entries) {
    const agent = entry.agent ?? '';
    const model = entry.model ?? '';
    const effort = entry.effort ?? '';
    const key = `${entry.role}\0${agent}\0${model}\0${effort}`;
    let group = summaryGroups.get(key);
    if (!group) {
      group = {
        role: entry.role,
        agent,
        model,
        effort,
        runs: 0,
        success: 0,
        failed: 0,
        interrupted: 0,
        reworks: 0,
        waits: [],
        actives: [],
      };
      summaryGroups.set(key, group);
    }
    group.runs += 1;
    if (entry.outcome === 'success') group.success += 1;
    else if (entry.outcome === 'failed') group.failed += 1;
    else group.interrupted += 1;
    group.reworks += entry.reworkCount;
    group.waits.push(entry.waitMs);
    group.actives.push(entry.activeMs);
  }

  const lines: string[] = [
    `# ${MODEL_BENCHMARK_DEFAULT_TITLE}`,
    '',
    ...(projectLabel ? [`Project: ${projectLabel}`, ''] : []),
    'Local-only automatic performance log for this Project (workers and lead). Missing fields are shown as —.',
    'Difficulty rubric (0–3 each, — when unavailable): Scope, Cross-process, Uncertainty, Risk.',
    '',
    '## Summary',
    '',
    '| Role | Agent | Model | Effort | Runs | Success | Failed | Interrupted | Reworks | Wait | Active |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const group of summaryGroups.values()) {
    lines.push(
      `| ${group.role} | ${escapeCell(group.agent) || '—'} | ${escapeCell(group.model) || '—'} | ${escapeCell(group.effort) || '—'} | ${String(group.runs)} | ${String(group.success)} | ${String(group.failed)} | ${String(group.interrupted)} | ${String(group.reworks)} | ${formatBenchmarkDuration(sumNullable(group.waits)) || '—'} | ${formatBenchmarkDuration(sumNullable(group.actives)) || '—'} |`,
    );
  }

  lines.push(
    '',
    '## Runs',
    '',
    '| Role | Task | Scope | Cross-process | Uncertainty score | Risk | Agent | Model | Effort | Started | Ended | Wait | Active | Outcome | Reworks | Mistakes |',
    '| --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- | ---: | ---: | --- | ---: | --- |',
  );

  for (const entry of ledger.entries) {
    const cells = [
      entry.role,
      escapeCell(formatTaskCell(entry)),
      formatScore(entry.difficulty.scope),
      formatScore(entry.difficulty.crossProcess),
      formatScore(entry.difficulty.unknown),
      formatScore(entry.difficulty.risk),
      escapeCell(entry.agent ?? ''),
      escapeCell(entry.model ?? ''),
      escapeCell(entry.effort ?? ''),
      formatIso(entry.startedAt),
      formatIso(entry.endedAt),
      formatBenchmarkDuration(entry.waitMs),
      formatBenchmarkDuration(entry.activeMs),
      entry.outcome,
      String(entry.reworkCount),
      escapeCell(entry.mistakes.join('; ')),
    ];
    lines.push(`| ${cells.map((cell) => cell || '—').join(' | ')} |`);
  }

  lines.push('');
  return lines.join('\n');
}

const nullableScoreSchema = z.number().int().min(0).max(3).nullable();
const nullableNonNegIntSchema = z.number().int().nonnegative().nullable();

const benchmarkEntrySchema = z.object({
  runKey: z.string().min(1),
  lastSettlementKey: z.string().min(1),
  role: z.enum(['worker', 'lead']),
  taskId: z.string().nullable(),
  workerId: z.string().nullable(),
  taskTitle: z.string().nullable(),
  workKind: z.string().nullable(),
  difficulty: z.object({
    scope: nullableScoreSchema,
    crossProcess: nullableScoreSchema,
    unknown: nullableScoreSchema,
    risk: nullableScoreSchema,
  }),
  agent: z.enum(PROVIDER_KINDS).nullable(),
  model: z.string().nullable(),
  effort: reasoningEffortSchema.nullable(),
  startedAt: nullableNonNegIntSchema,
  endedAt: nullableNonNegIntSchema,
  waitMs: nullableNonNegIntSchema,
  activeMs: nullableNonNegIntSchema,
  outcome: z.enum(['success', 'failed', 'interrupted']),
  reworkCount: z.number().int().nonnegative(),
  qualityReworkCount: z.number().int().nonnegative().optional(),
  mistakes: z.array(z.string()),
});

const benchmarkLedgerSchema = z.object({
  version: z.literal(1),
  projectId: z.string().min(1),
  projectTitle: z.string(),
  updatedAt: z.number().int().nonnegative(),
  entries: z.array(benchmarkEntrySchema),
});

export function parseModelBenchmarkLedger(
  raw: string | undefined,
): ModelBenchmarkLedger | undefined {
  if (!raw) return undefined;
  try {
    const parsed = benchmarkLedgerSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function readModelBenchmarkLedger(
  library: Pick<LibraryService, 'metaValue'>,
  projectId: string,
): ModelBenchmarkLedger | undefined {
  return parseModelBenchmarkLedger(library.metaValue(modelBenchmarkLedgerMetaKey(projectId)));
}
