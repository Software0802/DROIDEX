import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dedicatedBotsRoot,
  dedicatedDataRoot,
  dedicatedProjectsRoot,
} from '../dedicatedDir/index.js';
import { droidexHistoryDir, droidexUserDataDir } from '../droidexPaths.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { gatePrompts, type GateApproval } from '../projects/gateApproval.js';
import { shellCommands, type ShellCommand } from '../projects/gateNet.js';
import { botCodexHomePath } from '../providers/codex/botCodexHome.js';
import { isPathInside } from '../usage/isPathInside.js';
import { objectValue, stringValue } from '../values.js';
import { BOT_STATE_DIR } from './botDirectory.js';
import { botFolder, legacyBotHomeFolder } from './childFolder.js';

/** What one Bot saved and works in. */
export interface BotData {
  record?: string;
  folder?: string;
  /** Exact files this session may read even inside denied roots (such as its own automation attachments). */
  files?: readonly string[];
}

/** Shared state files across Bots and chats, so no Bot's steps touch them. */
const SHARED_FILES = [
  'automations.json',
  'suggested-tasks.sqlite',
  'suggested-tasks.sqlite-wal',
  'suggested-tasks.sqlite-shm',
  'pr-watches.sqlite',
  'pr-watches.sqlite-wal',
  'pr-watches.sqlite-shm',
  'usage.sqlite',
  'usage.sqlite-wal',
  'usage.sqlite-shm',
  'live-runtime-v2.json',
  'needs-you.json',
  'report-back.json',
];

function deniedRoots(): string[] {
  const userData = droidexUserDataDir();
  return [
    droidexHistoryDir(),
    dedicatedDataRoot().root,
    dedicatedBotsRoot(),
    dedicatedProjectsRoot(),
    botFolder(),
    legacyBotHomeFolder(),
    join(userData, 'bot'),
    botCodexHomePath(),
    join(userData, 'projects'),
    join(userData, 'library'),
    join(userData, 'provider-sessions'),
    join(userData, 'automation-attachments'),
    join(userData, 'canvases'),
    ...SHARED_FILES.map((file) => join(userData, file)),
  ].map(canonicalPath);
}

function ownStateRoot(own: BotData): string | undefined {
  return own.folder ? canonicalPath(join(own.folder, BOT_STATE_DIR)) : undefined;
}

function ownMatcher(own: BotData): (path: string) => boolean {
  const record = own.record && canonicalPath(own.record);
  const folder = own.folder && canonicalPath(own.folder);
  const stateDir = ownStateRoot(own);
  const files = new Set((own.files ?? []).map(canonicalPath));
  return (path: string) =>
    path === record ||
    files.has(path) ||
    (!!folder && pathWithin(folder, path) && !(stateDir && pathWithin(stateDir, path)));
}

function makePathReachCheck(own: BotData): Reaches {
  const roots = deniedRoots();
  const stateDir = ownStateRoot(own);
  const isOwn = ownMatcher(own);
  return (path: string, from: string, deep: boolean): boolean => {
    if (path.length > 4_096) return false;
    const parts = resolve(from, path.replace(/^~(?=\/|$)/, homedir())).split(sep);
    const wild = parts.findIndex((part) => /[*?[{]/.test(part));
    const named = wild < 0 ? parts : parts.slice(0, wild);
    const base = canonicalPath(named.join(sep) || sep);
    const patterns = wild < 0 ? [] : parts.slice(wild);
    if (stateDir) {
      if (pathWithin(stateDir, base)) return !isOwn(base);
      if (isPathInside(base, stateDir) && patterns.length > 0) {
        const below = stateDir.slice(base.length).split(sep).filter(Boolean);
        const anyDepth = patterns.indexOf('**');
        const compared = Math.min(below.length, anyDepth < 0 ? patterns.length : anyDepth);
        if (
          patterns.slice(0, compared).every((part, i) => matches(part, below[i])) &&
          (deep || anyDepth >= 0 || patterns.length >= below.length)
        ) {
          return true;
        }
      }
    }
    return roots.some((root) => {
      if (pathWithin(root, base)) return !isOwn(base);
      if (!isPathInside(base, root)) return false;
      if (patterns.length === 0) return deep;
      const below = root.slice(base.length).split(sep).filter(Boolean);
      const anyDepth = patterns.indexOf('**');
      const compared = Math.min(below.length, anyDepth < 0 ? patterns.length : anyDepth);
      if (!patterns.slice(0, compared).every((part, i) => matches(part, below[i]))) return false;
      return deep || anyDepth >= 0 || patterns.length >= below.length;
    });
  };
}

/** Paths a Bot's native sandbox must deny, except for its own record, folder and allowed files. */
export function botSandboxPaths(own: BotData): { denied: string[]; readable: string[] } {
  const stateDir = ownStateRoot(own);
  return {
    denied: [...deniedRoots(), ...(stateDir ? [stateDir] : [])],
    readable: [own.record, own.folder, ...(own.files ?? [])]
      .filter((path): path is string => !!path)
      .map(canonicalPath),
  };
}

/** Whether a single path reaches another Bot's data, a closed Project store or DROIDEX private storage. */
export function pathReachesAnotherBot(
  path: string,
  own: BotData,
  cwd = homedir(),
  deep = false,
): boolean {
  return makePathReachCheck(own)(path, cwd, deep);
}

/**
 * Whether a step names what another Bot saved or its folder, to read, change or
 * delete it. A command is read, never confined: a path it only puts together
 * while it runs goes unseen.
 */
export function reachesAnotherBot(approval: GateApproval, own: BotData, cwd: string): boolean {
  const reaches = makePathReachCheck(own);

  const raw = objectValue(approval.request.raw) ?? {};
  const start = stringValue(raw.cwd) ?? cwd;
  const prompts = gatePrompts(approval);
  const namedByPrompt = prompts.some(({ command, filePaths, toolKind, cwd: at }) => {
    const from = resolve(cwd, at ?? start);
    if (command && commandReaches(shellCommands(command), from, reaches)) return true;
    return !!filePaths?.some((path) => reaches(path, from, toolKind === 'delete'));
  });
  return namedByPrompt || inputsReach(raw, start, reaches);
}

type Reaches = (path: string, from: string, deep: boolean) => boolean;

/** What a tool other than a shell is given: paths of its own, searches, and access it asks for. */
function inputsReach(raw: Record<string, unknown>, cwd: string, reaches: Reaches): boolean {
  if (reachesAny(raw.permissions, cwd, reaches, true)) return true;
  if (typeof raw.grantRoot === 'string' && reaches(raw.grantRoot, cwd, true)) return true;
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
    if (reachesAny(fields, cwd, reaches, false)) return true;
    const tool = stringValue(name)?.toLowerCase() ?? '';
    if (!/^(grep|glob|search)/.test(tool)) return false;
    const root = stringValue(fields.path) ?? stringValue(fields.folder) ?? cwd;
    if (reaches(root, cwd, true)) return true;
    const patterns = [fields.pattern, fields.patterns].flat();
    return (
      tool.startsWith('glob') &&
      patterns.some(
        (pattern) => typeof pattern === 'string' && reaches(pattern, resolve(cwd, root), false),
      )
    );
  });
}

/** Every string that reads as a path, by its key or by how it starts. */
function reachesAny(value: unknown, cwd: string, reaches: Reaches, deep: boolean): boolean {
  const visit = (item: unknown, key: string): boolean => {
    if (typeof item === 'string') {
      const isPath = /path|folder|dir|file|root/i.test(key) || /^(\/|~|\.\.?\/|file:)/.test(item);
      return isPath && !item.includes('\n') && reaches(localPath(item), cwd, deep);
    }
    if (Array.isArray(item)) return item.some((entry) => visit(entry, key));
    return Object.entries(objectValue(item) ?? {}).some(([name, entry]) => visit(entry, name));
  };
  return visit(value, '');
}

function localPath(written: string): string {
  if (!written.startsWith('file:')) return written;
  try {
    return fileURLToPath(written);
  } catch {
    return written;
  }
}

/** Programs that take, change or search everything under a folder they are given. */
const TAKES_ALL = new Set(
  'rm rmdir mv cp rsync ditto tar zip find fd grep egrep fgrep rg ag ack chmod chown chgrp chflags ln du tree diff'.split(
    ' ',
  ),
);
/** Of those, the ones that start from the current folder when given none. */
const SEARCHES_HERE = new Set(['find', 'fd', 'rg', 'ag', 'ack', 'du', 'tree']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'eval']);
const BEFORE_A_PROGRAM = new Set(
  'sudo env command time nohup exec nice caffeinate xargs if then elif else while until do { !'.split(
    ' ',
  ),
);

function commandReaches(
  commands: ShellCommand[],
  cwd: string,
  reaches: Reaches,
  variables = new Map([['HOME', homedir()]]),
): boolean {
  let here = cwd;
  return commands.some(({ words, targets = [], nested }) => {
    if (nested.some((inner) => commandReaches(inner, here, reaches, variables))) return true;
    // One that is not known may stand for any name.
    const expand = (word: string) =>
      word
        .replaceAll('$()', '*')
        .replace(/\$(?:\{(\w+)[^}]*\}|(\w+)|[@*#?0-9])/g, (_, braced?: string, bare?: string) => {
          const name = braced ?? bare ?? '';
          return name === 'PWD' ? here : (variables.get(name) ?? '*');
        });
    const expanded = words.map(expand);
    const programAt = expanded.findIndex(
      (word) => !BEFORE_A_PROGRAM.has(word) && !/^(-|\w+=)/.test(word),
    );
    const program = programAt < 0 ? '' : basename(expanded[programAt]);
    const flags = expanded.filter((word) => /^-[a-zA-Z]/.test(word)).join('');
    const deep = TAKES_ALL.has(program) || (program === 'ls' && flags.includes('R'));
    const runsText = expanded.some((word) => SHELLS.has(basename(word)));
    for (const word of [...expanded, ...targets.map(expand)]) {
      const [, name, value] = /^([a-z_]\w*)=(.*)$/is.exec(word) ?? [];
      if (name) variables.set(name, value);
      if (pathsIn(word).some((path) => reaches(path, here, deep))) return true;
      if (runsText && /\s/.test(word) && commandReaches(shellCommands(word), here, reaches))
        return true;
    }
    const searches =
      SEARCHES_HERE.has(program) || (/grep$|^ls$/.test(program) && /r/i.test(flags) && deep);
    if (searches && reaches('.', here, true)) return true;
    if (program === 'cd' || program === 'pushd')
      here = resolve(here, (expanded[programAt + 1] ?? homedir()).replace(/^~(?=\/|$)/, homedir()));
    return false;
  });
}

/** The word, and what it quotes or carries behind a flag, an `=` or an `@`. */
function pathsIn(word: string): string[] {
  const quoted = [...word.matchAll(/['"]([^'"]+)['"]/g)].map(([, inner]) => inner);
  const carried = /^(?:-[a-zA-Z]|[^=/\s]*=@?|@)([/~].*)$/s.exec(word)?.[1];
  return [word, ...quoted, ...(carried ? [carried] : [])].map(localPath);
}

function matches(pattern: string, name: string): boolean {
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
