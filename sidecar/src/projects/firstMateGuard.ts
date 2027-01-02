import { lstatSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dedicatedDataRoot, dedicatedProjectsRoot } from '../dedicatedDir/index.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { isPathInside } from '../usage/isPathInside.js';
import { objectValue, stringValue } from '../values.js';
import { gatePrompts, type GateApproval } from './gateApproval.js';
import { shellCommands, type ShellCommand } from './gateNet.js';

const FIRST_MATE_BLOCK_REASON =
  'Blocked: Project private memory is restricted to its active Project lead session.';

export interface FirstMateMemoryBlock {
  readonly category: 'first-mate-memory';
  readonly reason: string;
}

const FIRST_MATE_FILE_TARGET =
  /(?:^|[/\\*?\s'"])(?:[^/\\*?\s'"]*FirstMateMemory[^/\\*?\s'"]*\.md|FirstMateMemory\.md)(?:$|[/\\*?\s'"])/i;
const FIRST_MATE_GLOB_TARGET = /FirstMateMemory[*?[\]]/i;

function namesFirstMateFile(value: string): boolean {
  return FIRST_MATE_FILE_TARGET.test(value) || FIRST_MATE_GLOB_TARGET.test(value);
}

export function isPrivateLegacyProjectNote(path: string): boolean {
  return /(?:^|[/\\])notes[/\\](?:lead-handoff-[a-f0-9]{16}|from-memory)\.md$/i.test(path);
}

/**
 * Canonical roots that store Project private memory (`FirstMateMemory.md`, private handoffs,
 * and unassigned legacy archives) across prod, dev, and isolated custom profiles.
 */
export function protectedFirstMateRoots(home = homedir()): string[] {
  const roots = new Set<string>();
  const add = (dir: string | undefined) => {
    if (!dir) return;
    roots.add(canonicalPath(dir));
  };
  try {
    add(dedicatedProjectsRoot({ home, instanceId: 'path-only' }));
    add(join(dedicatedDataRoot({ home, instanceId: 'path-only' }).root, '.migration'));
  } catch {
    // Ignore invalid custom env; standard paths below still protect `~/.droidex/project`.
  }
  add(join(home, '.droidex', 'project'));
  add(join(home, '.droidex', '.migration'));
  add(join(home, '.droidex', 'profiles', 'dev', 'project'));
  add(join(home, '.droidex', 'profiles', 'dev', '.migration'));
  return [...roots];
}

/** Canonical dedicated parent roots (`~/.droidex`, `<profileDir>/dedicated`) whose recursive scans reach `project/`. */
function dedicatedParentRoots(home = homedir()): string[] {
  const parents = new Set<string>();
  try {
    parents.add(canonicalPath(dedicatedDataRoot({ home, instanceId: 'path-only' }).root));
  } catch {
    // Ignore invalid custom env.
  }
  parents.add(canonicalPath(join(home, '.droidex')));
  parents.add(canonicalPath(join(home, '.droidex', 'profiles', 'dev')));
  return [...parents];
}

function localPath(written: string): string {
  if (!written.startsWith('file:')) return written;
  try {
    return fileURLToPath(written);
  } catch {
    return written;
  }
}

function matchesGlob(pattern: string, name: string): boolean {
  const source = pattern
    .replace(/[.+^$()|\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
    .replace(/\{([^{}]*)\}/g, (_, list: string) => `(?:${list.replaceAll(',', '|')})`);
  try {
    return new RegExp(`^${source}$`, process.platform === 'linux' ? '' : 'i').test(name);
  } catch {
    return true;
  }
}

/**
 * Returns true if `candidate` (including globs and symlink hops) points at or recursively
 * traverses any Project private memory root.
 */
export function pathReachesFirstMateMemory(
  candidate: string,
  from = homedir(),
  home = homedir(),
  deep = false,
  cwd?: string,
  depth = 0,
): boolean {
  if (!candidate || candidate.length > 4_096 || depth > 8) return false;
  const cleaned = localPath(candidate);

  const expanded = cleaned.replace(/^~(?=[\\/]|$)/, home);
  const parts = resolve(from, expanded).split(sep);
  const wild = parts.findIndex((part) => /[*?[{]/.test(part));
  const named = wild < 0 ? parts : parts.slice(0, wild);
  const lexicalBase = named.join(sep) || sep;
  const base = canonicalPath(lexicalBase);
  const patterns = wild < 0 ? [] : parts.slice(wild);

  const roots = protectedFirstMateRoots(home);
  const parents = dedicatedParentRoots(home);
  const canonicalCwd = cwd ? canonicalPath(cwd) : undefined;
  const canonicalHome = canonicalPath(home);

  for (const root of roots) {
    if (pathWithin(root, base)) return true;
    if (!isPathInside(base, root)) continue;
    // Allow normal searches rooted at a workspace worktree that happens to contain a temp profile.
    if (
      patterns.length === 0 &&
      canonicalCwd &&
      base === canonicalCwd &&
      canonicalCwd !== canonicalHome &&
      !parents.includes(base)
    ) {
      continue;
    }
    if (patterns.length === 0) {
      if (deep || parents.includes(base)) return true;
      continue;
    }
    const below = root.slice(base.length).split(sep).filter(Boolean);
    const anyDepth = patterns.indexOf('**');
    const compared = Math.min(below.length, anyDepth < 0 ? patterns.length : anyDepth);
    if (
      patterns.slice(0, compared).every((part, i) => matchesGlob(part, below[i])) &&
      (deep || anyDepth >= 0 || patterns.length >= below.length)
    ) {
      return true;
    }
  }

  // Follow intermediate symlinks to catch symlinks inside a workspace pointing into `~/.droidex/project`.
  let current = lexicalBase.startsWith(sep) ? sep : '';
  const segments = lexicalBase.split(sep).filter(Boolean);
  for (let i = 0; i < segments.length; i += 1) {
    current = current ? join(current, segments[i]) : segments[i];
    const st = lstatSync(current, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) {
      let target: string;
      try {
        target = readlinkSync(current);
      } catch {
        break;
      }
      const next = resolve(dirname(current), target, ...segments.slice(i + 1));
      return pathReachesFirstMateMemory(next, dirname(current), home, deep, cwd, depth + 1);
    }
  }
  return false;
}

const TAKES_ALL = new Set(
  'rm rmdir mv cp rsync ditto tar zip find fd grep egrep fgrep rg ag ack chmod chown chgrp chflags ln du tree diff ls'.split(
    ' ',
  ),
);
const SEARCHES_HERE = new Set(['find', 'fd', 'rg', 'ag', 'ack', 'du', 'tree', 'ls']);
// These take the file name as text to look for or record.
const TAKES_TEXT = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'git', 'gh', 'echo']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'eval']);
const BEFORE_A_PROGRAM = new Set(
  'sudo env command time nohup exec nice caffeinate xargs if then elif else while until do { !'.split(
    ' ',
  ),
);

function findProgramIndex(words: readonly string[]): number {
  return words.findIndex((word) => !BEFORE_A_PROGRAM.has(word) && !/^(-|\w+=)/.test(word));
}

function expandShellWords(
  words: readonly string[],
  here: string,
  variables: ReadonlyMap<string, string>,
): string[] {
  return words.map((word) =>
    word
      .replaceAll('$()', '*')
      .replace(/\$(?:\{(\w+)[^}]*\}|(\w+)|[@*#?0-9])/g, (_, braced?: string, bare?: string) => {
        const name = braced ?? bare ?? '';
        return name === 'PWD' ? here : (variables.get(name) ?? '*');
      }),
  );
}

function pathsIn(word: string): string[] {
  const quoted = [...word.matchAll(/['"]([^'"]+)['"]/g)].map(([, inner]) => inner);
  const carried = /^(?:-[a-zA-Z]|[^=/\s]*=@?|@)([/~].*)$/s.exec(word)?.[1];
  const gitSpec = /^[^:\s]+:(.+)$/.exec(word)?.[1];
  return [word, ...quoted, ...(carried ? [carried] : []), ...(gitSpec ? [gitSpec] : [])].map(
    localPath,
  );
}

function shellReachesFirstMate(
  commands: ShellCommand[],
  cwd: string,
  worktree: string,
  home: string,
  variables = new Map([['HOME', home]]),
): boolean {
  let here = cwd;
  return commands.some(({ words, targets = [], nested }) => {
    if (nested.some((inner) => shellReachesFirstMate(inner, here, worktree, home, variables))) {
      return true;
    }
    const expanded = expandShellWords(words, here, variables);
    const expandedTargets = expandShellWords(targets, here, variables);
    const programAt = findProgramIndex(expanded);
    const program = programAt < 0 ? '' : basename(expanded[programAt]);
    const flags = expanded.filter((word) => /^-[a-zA-Z]/.test(word)).join('');
    const deep = TAKES_ALL.has(program) && (program !== 'ls' || flags.includes('R'));
    const runsText = expanded.some((word) => SHELLS.has(basename(word)));

    for (const word of [...expanded, ...expandedTargets]) {
      const [, name, value] = /^([a-z_]\w*)=(.*)$/is.exec(word) ?? [];
      if (name) variables.set(name, value);
      if (!TAKES_TEXT.has(program) && !/\s/.test(word) && namesFirstMateFile(word)) return true;
      if (
        pathsIn(word).some((candidate) =>
          pathReachesFirstMateMemory(candidate, here, home, deep, worktree),
        )
      ) {
        return true;
      }
      if (
        runsText &&
        /\s/.test(word) &&
        shellReachesFirstMate(shellCommands(word), here, worktree, home, new Map(variables))
      ) {
        return true;
      }
    }

    const searches =
      SEARCHES_HERE.has(program) &&
      (program !== 'ls' || flags.includes('R') || expanded.length <= programAt + 1);
    const recursive = program !== 'ls' || flags.includes('R');
    if (searches && pathReachesFirstMateMemory('.', here, home, recursive, worktree)) {
      return true;
    }

    if (program === 'cd' || program === 'pushd') {
      const nextDir = (expanded[programAt + 1] ?? home).replace(/^~(?=[\\/]|$)/, home);
      if (pathReachesFirstMateMemory(nextDir, here, home, false, worktree)) return true;
      here = resolve(here, nextDir);
    }
    return false;
  });
}

function reachesAnyValue(
  value: unknown,
  cwd: string,
  worktree: string,
  home: string,
  deep: boolean,
): boolean {
  const visit = (item: unknown, key: string): boolean => {
    if (typeof item === 'string') {
      const isPath =
        (/path|folder|dir|file|root|target/i.test(key) && !/pattern|query|regex/i.test(key)) ||
        /^(\/|~|\.\.?\/|file:)/.test(item);
      return (
        isPath &&
        !item.includes('\n') &&
        (namesFirstMateFile(item) ||
          pathReachesFirstMateMemory(localPath(item), cwd, home, deep, worktree))
      );
    }
    if (Array.isArray(item)) return item.some((entry) => visit(entry, key));
    return Object.entries(objectValue(item) ?? {}).some(([name, entry]) => visit(entry, name));
  };
  return visit(value, '');
}

function toolInputsReachFirstMate(
  raw: Record<string, unknown>,
  cwd: string,
  worktree: string,
  home: string,
): boolean {
  if (reachesAnyValue(raw.permissions, cwd, worktree, home, true)) return true;
  if (
    typeof raw.grantRoot === 'string' &&
    pathReachesFirstMateMemory(raw.grantRoot, cwd, home, true, worktree)
  ) {
    return true;
  }
  const toolUses: unknown[] = Array.isArray(raw.toolUses) ? raw.toolUses : [];
  const calls = [
    { name: raw.toolName ?? raw.name ?? raw.kind, input: raw.input ?? raw.rawInput },
    ...toolUses.map((use) => {
      const toolUse = objectValue(objectValue(use)?.toolUse);
      return { name: toolUse?.name, input: toolUse?.input };
    }),
  ];
  return calls.some(({ name, input }) => {
    const fields = objectValue(input);
    if (!fields) return false;
    if (reachesAnyValue(fields, cwd, worktree, home, false)) return true;
    const tool = stringValue(name)?.toLowerCase() ?? '';
    if (!/^(grep|glob|search|ls|list_dir|find_by_name|grep_search)/.test(tool)) return false;
    const root =
      stringValue(fields.path) ??
      stringValue(fields.folder) ??
      stringValue(fields.directory) ??
      stringValue(fields.Directory) ??
      stringValue(fields.SearchPath) ??
      stringValue(fields.SearchDirectory) ??
      cwd;
    if (pathReachesFirstMateMemory(root, cwd, home, true, worktree)) return true;
    const patterns = [fields.pattern, fields.patterns, fields.Pattern].flat();
    return patterns.some(
      (pattern) =>
        typeof pattern === 'string' &&
        /^(glob|find_by_name)/.test(tool) &&
        (namesFirstMateFile(pattern) ||
          pathReachesFirstMateMemory(pattern, resolve(cwd, root), home, false, worktree)),
    );
  });
}

/**
 * Evaluates whether ANY session tool call or shell command attempts to directly read,
 * search, list, or modify Project private memory (`~/.droidex/project/.../FirstMateMemory.md`).
 * Applies across all roles (ordinary chats, Bots, workers, validators, rescue, other leads).
 */
export function evaluateFirstMateMemoryBlock(
  approval: GateApproval,
  context: { cwd: string; homeDir?: string },
): FirstMateMemoryBlock | undefined {
  const home = context.homeDir ?? homedir();
  const raw = objectValue(approval.request.raw) ?? {};
  const start = stringValue(raw.cwd) ?? context.cwd;
  const prompts = gatePrompts(approval);

  for (const { command, filePaths, cwd: at } of prompts) {
    const from = resolve(context.cwd, at ?? start);
    if (command && shellReachesFirstMate(shellCommands(command), from, context.cwd, home)) {
      return { category: 'first-mate-memory', reason: FIRST_MATE_BLOCK_REASON };
    }
    if (
      filePaths?.some((pathValue) =>
        pathReachesFirstMateMemory(pathValue, from, home, false, context.cwd),
      )
    ) {
      return { category: 'first-mate-memory', reason: FIRST_MATE_BLOCK_REASON };
    }
  }

  if (toolInputsReachFirstMate(raw, start, context.cwd, home)) {
    return { category: 'first-mate-memory', reason: FIRST_MATE_BLOCK_REASON };
  }
  return undefined;
}
