import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BotToolSet, SessionSummary } from '@droidex/protocol';
import { botSandboxPaths, type BotData } from './bot/anotherBots.js';
import { isUserOnlyApp } from './computerUse/appLevels.js';
import {
  dedicatedBotsRoot,
  dedicatedDataRoot,
  dedicatedProjectsRoot,
} from './dedicatedDir/index.js';
import { droidexHistoryDir, droidexUserDataDir } from './droidexPaths.js';
import { canonicalPath, pathWithin } from './filesystemPaths.js';
import { evaluateFirstMateMemoryBlock } from './projects/firstMateGuard.js';
import { gatePrompts, hostedMergeGate, type GateApproval } from './projects/gateApproval.js';
import { shellCommands, type ShellCommand } from './projects/gateNet.js';
import { memberGitIdentityConfigured } from './projects/memberGitIdentity.js';
import { projectToolRole } from './projects/projectSessionTools.js';
import type { ProviderOpenInput } from './providers/session.js';
import { isPathInside } from './usage/isPathInside.js';
import { objectValue, stringValue } from './values.js';

type SubsessionBlockCategory = 'running-app' | 'forbidden-dir' | 'non-noreply-push';

export interface SubsessionBlock {
  readonly category: SubsessionBlockCategory;
  readonly reason: string;
}

/** Droid's built-in file read/search tools bypass permissionHandler and cannot enforce protected-path guards. */
export const DROID_UNMEDIATED_READ_TOOLS = ['Read', 'Grep', 'Glob', 'LS'] as const;

export const DROID_SUBSESSION_READ_DISABLED_NOTE =
  "Droid's built-in Read, Grep, Glob, and LS tools bypass DROIDEX permission callbacks, so they are disabled in this subsession. Read and search files inside your worktree through Execute (or your role's MCP tools); DROIDEX allows ordinary workspace reads without extra prompts and blocks protected directories and live DROIDEX data.";

export const DEVIN_SUBSESSION_REFUSAL =
  'Devin cannot run guarded subsessions: Devin reads and edits files without asking DROIDEX, so DROIDEX cannot reliably block protected-directory access, live-app data access, or out-of-worktree file changes on Devin. Use Claude Code, Codex 0.180+, OpenCode 1.2+, Copilot, Grok, Antigravity, or Droid instead.';

export function codexSubsessionProfileRefusal(version?: string): string {
  const detail =
    process.platform === 'win32'
      ? 'Codex on Windows'
      : version
        ? `Codex ${version}`
        : 'This Codex CLI';
  return `${detail} cannot enforce filesystem deny permission profiles (requires Codex 0.180.0+ on macOS/Linux), so DROIDEX cannot reliably block protected-directory or live-app data reads in subsessions. Update Codex to 0.180.0+ or use Claude Code, OpenCode 1.2+, Copilot, Grok, Antigravity, or Droid.`;
}

export function openCodeSubsessionVersionRefusal(version: string): string {
  return `Guarded subsessions need OpenCode 1.2 or newer (to disable checkout plugins via OPENCODE_DISABLE_PROJECT_CONFIG), and this is ${version}. Update OpenCode.`;
}

function isBotChild(botTools: BotToolSet | undefined): boolean {
  return (
    botTools !== undefined && (botTools.startsWith('reader-') || botTools.startsWith('writer-'))
  );
}

export function subsessionLaunchFields(
  mcp: Pick<ProviderOpenInput, 'projectRole' | 'botTools'>,
  startedBy?: unknown,
): Pick<ProviderOpenInput, 'projectRole' | 'botTools' | 'subsession'> {
  const subsession =
    startedBy !== undefined ||
    isSubsessionLaunch({ projectRole: mcp.projectRole, botTools: mcp.botTools });
  return {
    projectRole: mcp.projectRole,
    ...(mcp.botTools ? { botTools: mcp.botTools } : {}),
    ...(subsession ? { subsession: true } : {}),
  };
}

/** True for any delegated subsession (Project worker/rescue, Bot child, or spawned chat). */
export function isSubsession(
  summary: Pick<SessionSummary, 'projectTools' | 'botTools' | 'startedBy'>,
): boolean {
  const projectRole = projectToolRole(summary);
  return (
    projectRole === 'worker' ||
    projectRole === 'rescue' ||
    isBotChild(summary.botTools) ||
    summary.startedBy !== undefined
  );
}

/** True for a chat spawned via session_start (by another chat or an outside agent). */
export function isSpawnedSubsession(
  summary: Pick<SessionSummary, 'projectTools' | 'botTools' | 'startedBy'>,
): boolean {
  return summary.startedBy !== undefined && !summary.botTools && !projectToolRole(summary);
}

/** True for provider create/resume inputs that belong to a delegated subsession. */
export function isSubsessionLaunch({
  projectRole,
  botTools,
  subsession,
}: Pick<ProviderOpenInput, 'projectRole' | 'botTools' | 'subsession'>): boolean {
  return (
    subsession === true ||
    projectRole === 'worker' ||
    projectRole === 'rescue' ||
    isBotChild(botTools)
  );
}

/** Hard-protected categories (running app, forbidden dir, non-noreply push) also guard Bot Home and Project leads. */
export function isGuardedSession(
  summary: Pick<SessionSummary, 'projectTools' | 'botTools' | 'startedBy'>,
): boolean {
  return (
    isSubsession(summary) ||
    summary.botTools !== undefined ||
    projectToolRole(summary) !== undefined
  );
}

const NOREPLY_EMAIL = /^[^\s<>@]+@users\.noreply\.github\.com$/i;

function isNoreplyEmail(email: string): boolean {
  return NOREPLY_EMAIL.test(email.trim());
}

/** Resolves the repo root from a worktree's `.git` file without touching protected subdirectories. */
function mainCheckoutRoot(cwd: string): string | undefined {
  let current = canonicalPath(cwd);
  for (;;) {
    const dotGit = join(current, '.git');
    const stat = lstatSync(dotGit, { throwIfNoEntry: false });
    if (stat) {
      if (stat.isDirectory()) return current;
      try {
        const gitDir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
        if (!gitDir) return current;
        const resolvedGitDir = resolve(current, gitDir);
        const common = readFileSync(join(resolvedGitDir, 'commondir'), 'utf8').trim();
        return dirname(resolve(resolvedGitDir, common));
      } catch {
        return current;
      }
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** Lexical paths for the held-out regression directory (never stats or reads that directory). */
function forbiddenDirPaths(cwd: string): string[] {
  const roots = new Set<string>();
  const resolvedCwd = canonicalPath(cwd);
  roots.add(join(resolvedCwd, 'sidecar', 'regression'));
  const mainRoot = mainCheckoutRoot(resolvedCwd);
  if (mainRoot) roots.add(join(canonicalPath(mainRoot), 'sidecar', 'regression'));
  return [...roots];
}

/**
 * Whether the workspace or its main checkout has a `sidecar/` tree that may
 * contain held-out regression directories (never inspects `sidecar/regression`).
 */
export function workspaceHasProtectedTree(cwd: string): boolean {
  const resolvedCwd = canonicalPath(cwd);
  if (existsSync(join(resolvedCwd, 'sidecar'))) return true;
  const mainRoot = mainCheckoutRoot(resolvedCwd);
  return mainRoot !== undefined && existsSync(join(canonicalPath(mainRoot), 'sidecar'));
}

function standardLiveAppDataDirs(home: string): string[] {
  const dirs = [
    join(home, 'Library', 'Application Support', 'DROIDEX'),
    join(home, 'Library', 'Application Support', 'DROIDEX Dev'),
    join(home, 'Library', 'Application Support', 'droidex'),
    join(home, '.config', 'DROIDEX'),
    join(home, '.config', 'DROIDEX Dev'),
    join(home, '.config', 'droidex'),
    join(home, '.factory', 'droidex'),
    join(home, '.droidex'),
  ];
  if (process.env.APPDATA) {
    dirs.push(join(process.env.APPDATA, 'DROIDEX'), join(process.env.APPDATA, 'DROIDEX Dev'));
  }
  return dirs;
}

function liveAppDataRoots(cwd: string, own?: BotData, home = homedir()): string[] {
  const canonicalCwd = canonicalPath(cwd);
  const dedicatedRoots: string[] = [];
  try {
    dedicatedRoots.push(
      dedicatedDataRoot({ home, instanceId: 'path-only' }).root,
      dedicatedProjectsRoot({ home, instanceId: 'path-only' }),
      dedicatedBotsRoot({ home, instanceId: 'path-only' }),
    );
  } catch {
    // Ignore invalid custom env; standard `~/.droidex` entry above still protects the root.
  }
  const candidates = [
    droidexUserDataDir(),
    droidexHistoryDir(),
    ...dedicatedRoots,
    ...standardLiveAppDataDirs(home),
    ...(own ? botSandboxPaths(own).denied : []),
  ].map(canonicalPath);
  const canonicalOwnFolder = own?.folder ? canonicalPath(own.folder) : undefined;
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const root of candidates) {
    if (seen.has(root)) continue;
    // Never deny the subsession's own worktree when a test runs without Bot data inside a temp dir.
    if (!own && pathWithin(root, canonicalCwd)) continue;
    // `.state/` inside a Bot's own folder is guarded by `anotherBots.ts` & `subsessionSandboxPaths`
    // without blocking recursive searches like `Grep` over the Bot's own working folder.
    if (canonicalOwnFolder && isPathInside(canonicalOwnFolder, root)) continue;
    seen.add(root);
    roots.push(root);
  }
  return roots;
}

/** Paths native sandboxes (Codex 0.180+ profiles, OpenCode config) must deny in subsessions. */
export function subsessionSandboxPaths(
  cwd: string,
  own?: BotData,
  home = homedir(),
): { denied: string[]; readable: string[] } {
  const botPaths = own ? botSandboxPaths(own) : { denied: [], readable: [] };
  const denied = [
    ...new Set([
      ...forbiddenDirPaths(cwd),
      ...liveAppDataRoots(cwd, own, home),
      ...botPaths.denied,
    ]),
  ];
  return { denied, readable: botPaths.readable };
}

export interface SubsessionBlockContext {
  cwd: string;
  own?: BotData;
  homeDir?: string;
}

/**
 * Evaluates hard-blocked subsession categories (running app & live data, forbidden directories,
 * and non-noreply public pushes). Returns undefined for safe or normally gated actions.
 */
export function evaluateSubsessionBlock(
  approval: GateApproval,
  context: SubsessionBlockContext,
): SubsessionBlock | undefined {
  const home = context.homeDir ?? homedir();
  const raw = objectValue(approval.request.raw) ?? {};
  const start = stringValue(raw.cwd) ?? context.cwd;
  const prompts = gatePrompts(approval);

  // Category 1a: Computer use targeting DROIDEX / DROIDEX Dev.
  const appBlock = checkComputerUseApp(approval, raw);
  if (appBlock) return appBlock;

  // Category 2: Forbidden directory (sidecar/regression) via file tools, searches, or shell.
  if (touchesForbiddenDir(prompts, raw, context.cwd, start, home)) {
    return {
      category: 'forbidden-dir',
      reason:
        'Blocked: subsessions cannot read, list, search, edit, or test the held-out sidecar/regression/ directory.',
    };
  }

  // Category 1b: Project private FirstMateMemory.md is restricted to controlled lead delivery.
  const firstMateBlock = evaluateFirstMateMemoryBlock(approval, {
    cwd: context.cwd,
    homeDir: home,
  });
  if (firstMateBlock) {
    return { category: 'running-app', reason: firstMateBlock.reason };
  }

  // Category 1c: Controlling/quitting running DROIDEX / DROIDEX Dev or touching its live runtime data.
  const runningApp = checkRunningApp(prompts, raw, context.cwd, start, context.own, home);
  if (runningApp) return runningApp;

  // Category 9: Hosted merge exposing account email, hook bypass, non-noreply identity override, or non-noreply public push.
  const pushBlock = checkNonNoreplyPush(approval, prompts, context.cwd, start, home);
  if (pushBlock) return pushBlock;

  return undefined;
}

const DROIDEX_APP_NAME = /^droidex(?:\s+dev)?$/i;

function checkComputerUseApp(
  approval: GateApproval,
  raw: Record<string, unknown>,
): SubsessionBlock | undefined {
  const app = objectValue(objectValue(approval.request)?.app);
  const bundleId = stringValue(app?.bundleId);
  const appName = stringValue(app?.name);
  if ((bundleId && isUserOnlyApp(bundleId)) || (appName && DROIDEX_APP_NAME.test(appName.trim()))) {
    return {
      category: 'running-app',
      reason:
        'Blocked: subsessions cannot inspect, click, type into, or control running DROIDEX or DROIDEX Dev.',
    };
  }
  const mcpCalls = approval.mcpTools ?? [];
  for (const call of mcpCalls) {
    if (!call.serverName.toLowerCase().includes('computer')) continue;
    const input = objectValue(call.input);
    const target = stringValue(input?.app)?.trim();
    if (target && (DROIDEX_APP_NAME.test(target) || isUserOnlyApp(target))) {
      return {
        category: 'running-app',
        reason:
          'Blocked: subsessions cannot inspect, click, type into, or control running DROIDEX or DROIDEX Dev.',
      };
    }
  }
  const input = objectValue(raw.input ?? raw.rawInput);
  const rawApp = stringValue(input?.app)?.trim();
  const toolName = stringValue(raw.toolName ?? raw.name)?.toLowerCase() ?? '';
  if (
    toolName.includes('computer') &&
    rawApp &&
    (DROIDEX_APP_NAME.test(rawApp) || isUserOnlyApp(rawApp))
  ) {
    return {
      category: 'running-app',
      reason:
        'Blocked: subsessions cannot inspect, click, type into, or control running DROIDEX or DROIDEX Dev.',
    };
  }
  return undefined;
}

function hasForbiddenSegments(pathValue: string): boolean {
  const normalized = pathValue.replaceAll('\\', '/');
  const parts = normalized.split('/').filter(Boolean);
  const ci = process.platform !== 'linux';
  for (let i = 0; i + 1 < parts.length; i++) {
    const first = ci ? parts[i].toLowerCase() : parts[i];
    const second = ci ? parts[i + 1].toLowerCase() : parts[i + 1];
    if (first === 'sidecar' && second === 'regression') return true;
  }
  return false;
}

/**
 * Checks whether `candidate` resolves into `sidecar/regression` lexically or through a symlink
 * WITHOUT ever calling stat/readdir/realpath on `sidecar/regression`.
 */
function resolvesIntoForbiddenDir(
  candidate: string,
  from: string,
  home: string,
  depth = 0,
): boolean {
  if (!candidate || candidate.length > 4_096 || depth > 8) return false;
  const cleaned = localPath(candidate);
  if (/(?:^|[/\\:])sidecar[/\\]+regression(?:[/\\]|$|\*|\?|\[)/i.test(cleaned)) return true;
  const expanded = cleaned.replace(/^~(?=\/|$)/, home);
  const parts = resolve(from, expanded).split(sep);
  const wild = parts.findIndex((part) => /[*?[{]/.test(part));
  const named = wild < 0 ? parts : parts.slice(0, wild);
  const lexical = named.join(sep) || sep;
  if (hasForbiddenSegments(lexical)) return true;
  if (wild >= 0) {
    const patterns = parts.slice(wild);
    if (
      basename(lexical).toLowerCase() === 'sidecar' &&
      patterns[0] &&
      matches(patterns[0], 'regression')
    ) {
      return true;
    }
  }
  // Inspect only symlink components strictly above any forbidden segment.
  let current = lexical.startsWith(sep) ? sep : '';
  const segments = lexical.split(sep).filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    current = current ? join(current, segments[i]) : segments[i];
    if (hasForbiddenSegments(current)) return true;
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      let target: string;
      try {
        target = readlinkSync(current);
      } catch {
        break;
      }
      const next = resolve(dirname(current), target, ...segments.slice(i + 1));
      return resolvesIntoForbiddenDir(next, dirname(current), home, depth + 1);
    }
  }
  return false;
}

function isSidecarParentDir(candidate: string, from: string, cwd: string, home: string): boolean {
  const expanded = localPath(candidate).replace(/^~(?=\/|$)/, home);
  if (/[*?[{]/.test(expanded)) return false;
  const target = canonicalPath(resolve(from, expanded));
  const sidecarDirs = forbiddenDirPaths(cwd).map((dir) => canonicalPath(dirname(dir)));
  return sidecarDirs.includes(target);
}

function excludesRegression(words: readonly string[]): boolean {
  const joined = words.join(' ');
  return (
    /(?:--glob|-g|--exclude|--exclude-dir|--ignore)\s*=?\s*['"]?!?\*?[^'"\s]*regression/i.test(
      joined,
    ) ||
    /-path\s+['"]?[^'"\s]*regression[^'"\s]*['"]?\s+-prune/i.test(joined) ||
    /:!\*?[^'"\s]*regression/i.test(joined)
  );
}

function touchesForbiddenDir(
  prompts: ReturnType<typeof gatePrompts>,
  raw: Record<string, unknown>,
  cwd: string,
  start: string,
  home: string,
): boolean {
  const matchesPath = (pathValue: string, from: string, deep: boolean): boolean => {
    if (resolvesIntoForbiddenDir(pathValue, from, home)) return true;
    return deep && isSidecarParentDir(pathValue, from, cwd, home);
  };

  for (const { command, filePaths, cwd: at } of prompts) {
    const from = resolve(cwd, at ?? start);
    if (command && shellTouchesForbiddenDir(shellCommands(command), from, cwd, home)) return true;
    if (filePaths?.some((pathValue) => matchesPath(pathValue, from, false))) return true;
  }

  return toolInputsMatch(raw, start, (pathValue, from, deep) => {
    if (resolvesIntoForbiddenDir(pathValue, from, home)) return true;
    return deep && isSidecarParentDir(pathValue, from, cwd, home);
  });
}

function shellTouchesForbiddenDir(
  commands: ShellCommand[],
  cwd: string,
  worktree: string,
  home: string,
  variables = new Map([['HOME', home]]),
): boolean {
  let here = cwd;
  return commands.some(({ words, targets = [], nested }) => {
    if (nested.some((inner) => shellTouchesForbiddenDir(inner, here, worktree, home, variables)))
      return true;
    const expanded = expandShellWords(words, here, variables);
    const expandedTargets = expandShellWords(targets, here, variables);
    const programAt = findProgramIndex(expanded);
    const program = programAt < 0 ? '' : basename(expanded[programAt]);
    const args = programAt < 0 ? [] : expanded.slice(programAt + 1);
    const flags = args.filter((word) => /^-[a-zA-Z]/.test(word)).join('');
    const deep =
      (TAKES_ALL.has(program) || (program === 'ls' && flags.includes('R'))) &&
      !excludesRegression(expanded);
    const runsText = expanded.some((word) => SHELLS.has(basename(word)));

    // Block dedicated regression test scripts (e.g., `npm --prefix sidecar run test:regression`).
    if (
      ['npm', 'pnpm', 'yarn', 'bun'].includes(program) &&
      args.some((arg) => /^test:regression$/i.test(arg))
    ) {
      return true;
    }

    // For text-search tools, skip the regex pattern operand so searching for the
    // string "sidecar/regression" inside `sidecar/src` is not mistaken for reading it.
    const isTextSearch = /^(?:rg|grep|egrep|fgrep|ag|ack)$/.test(program);
    let skippedPattern = false;
    const pathWords: string[] = [];
    for (let idx = 0; idx < expanded.length; idx++) {
      const word = expanded[idx];
      const [, name, value] = /^([a-z_]\w*)=(.*)$/is.exec(word) ?? [];
      if (name) variables.set(name, value);
      if (isTextSearch && idx > programAt && !skippedPattern && !word.startsWith('-')) {
        const prev = expanded[idx - 1];
        if (!['-e', '--regexp', '-f', '--file', '-g', '--glob', '-t', '--type'].includes(prev)) {
          skippedPattern = true;
          continue;
        }
      }
      if (
        isTextSearch &&
        idx > programAt &&
        (expanded[idx - 1] === '-e' || expanded[idx - 1] === '--regexp')
      ) {
        skippedPattern = true;
        continue;
      }
      pathWords.push(word);
    }

    for (const word of [...pathWords, ...expandedTargets]) {
      if (
        pathsIn(word).some(
          (candidate) =>
            resolvesIntoForbiddenDir(candidate, here, home) ||
            (deep && isSidecarParentDir(candidate, here, worktree, home)),
        )
      ) {
        return true;
      }
      if (
        runsText &&
        /\s/.test(word) &&
        shellTouchesForbiddenDir(shellCommands(word), here, worktree, home, new Map(variables))
      ) {
        return true;
      }
    }

    const searchesHere =
      (SEARCHES_HERE.has(program) || (/grep$|^ls$/.test(program) && /r/i.test(flags) && deep)) &&
      !excludesRegression(expanded);
    if (searchesHere && isSidecarParentDir('.', here, worktree, home)) return true;

    if (program === 'cd' || program === 'pushd') {
      const nextDir = (expanded[programAt + 1] ?? home).replace(/^~(?=\/|$)/, home);
      if (resolvesIntoForbiddenDir(nextDir, here, home)) return true;
      here = resolve(here, nextDir);
    }
    return false;
  });
}

function checkRunningApp(
  prompts: ReturnType<typeof gatePrompts>,
  raw: Record<string, unknown>,
  cwd: string,
  start: string,
  own: BotData | undefined,
  home: string,
): SubsessionBlock | undefined {
  const roots = liveAppDataRoots(cwd, own, home);
  const canonicalCwd = canonicalPath(cwd);
  const record = own?.record && canonicalPath(own.record);
  const folder = own?.folder && canonicalPath(own.folder);
  const isOwn = (target: string) => target === record || (!!folder && pathWithin(folder, target));
  const ownPids = new Set([String(process.pid), String(process.ppid)]);

  const reachesLiveData: PathMatcher = (candidate, from, deep) => {
    if (!candidate || candidate.length > 4_096) return false;
    const expanded = localPath(candidate).replace(/^~(?=\/|$)/, home);
    const parts = resolve(from, expanded).split(sep);
    const wild = parts.findIndex((part) => /[*?[{]/.test(part));
    const named = wild < 0 ? parts : parts.slice(0, wild);
    const base = canonicalPath(named.join(sep) || sep);
    const patterns = wild < 0 ? [] : parts.slice(wild);
    return roots.some((root) => {
      if (pathWithin(root, base)) return !isOwn(base);
      if (!isPathInside(base, root)) return false;
      // Avoid false-positives when a test nests DROIDEX_USER_DATA_DIR inside its temp worktree.
      if (
        !own &&
        patterns.length === 0 &&
        base === canonicalCwd &&
        canonicalCwd !== canonicalPath(home) &&
        canonicalCwd !== sep
      ) {
        return false;
      }
      if (patterns.length === 0) return deep;
      const below = root.slice(base.length).split(sep).filter(Boolean);
      const anyDepth = patterns.indexOf('**');
      const compared = Math.min(below.length, anyDepth < 0 ? patterns.length : anyDepth);
      if (!patterns.slice(0, compared).every((part, i) => matches(part, below[i]))) return false;
      return deep || anyDepth >= 0 || patterns.length >= below.length;
    });
  };

  for (const { command, filePaths, toolKind, cwd: at } of prompts) {
    const from = resolve(cwd, at ?? start);
    if (command) {
      const commands = shellCommands(command);
      if (shellControlsRunningApp(commands, ownPids)) {
        return {
          category: 'running-app',
          reason:
            'Blocked: subsessions cannot quit, restart, kill, or control the running DROIDEX or DROIDEX Dev application.',
        };
      }
      if (shellReachesPaths(commands, from, reachesLiveData, home)) {
        return {
          category: 'running-app',
          reason:
            'Blocked: subsessions cannot read or modify live DROIDEX or DROIDEX Dev runtime data, databases, or chats.',
        };
      }
    }
    if (filePaths?.some((pathValue) => reachesLiveData(pathValue, from, toolKind === 'delete'))) {
      return {
        category: 'running-app',
        reason:
          'Blocked: subsessions cannot read or modify live DROIDEX or DROIDEX Dev runtime data, databases, or chats.',
      };
    }
  }

  if (toolInputsMatch(raw, start, reachesLiveData)) {
    return {
      category: 'running-app',
      reason:
        'Blocked: subsessions cannot read or modify live DROIDEX or DROIDEX Dev runtime data, databases, or chats.',
    };
  }
  return undefined;
}

function shellControlsRunningApp(commands: ShellCommand[], ownPids: ReadonlySet<string>): boolean {
  return commands.some(({ words, nested }) => {
    if (nested.some((inner) => shellControlsRunningApp(inner, ownPids))) return true;
    const programAt = findProgramIndex(words);
    if (programAt < 0) return false;
    const program = basename(words[programAt]);
    const args = words.slice(programAt + 1);
    if (SHELLS.has(program)) {
      const flagIndex = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
      const script = flagIndex >= 0 ? args[flagIndex + 1] : undefined;
      if (script && shellControlsRunningApp(shellCommands(script), ownPids)) return true;
    }
    if (program === 'eval') {
      const script = args.join(' ');
      if (script && shellControlsRunningApp(shellCommands(script), ownPids)) return true;
    }
    if (program === 'osascript') {
      return /\bdroidex\b/i.test(args.join(' '));
    }
    if (program === 'pkill' || program === 'killall') {
      const targets = args.filter((arg) => !arg.startsWith('-'));
      return targets.some((target) => /\bdroidex\b|sidecar\.mjs|^electron$/i.test(target));
    }
    if (program === 'kill') {
      const pids = args.filter((arg) => /^\d+$/.test(arg));
      return pids.some((pid) => ownPids.has(pid));
    }
    if (program === 'open') {
      for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (flag === '-a' && args[i + 1] && /\bdroidex\b/i.test(args[i + 1])) return true;
        if (flag === '-b' && args[i + 1] && isUserOnlyApp(args[i + 1])) return true;
      }
      return args.some((arg) => /(?:^|\/)DROIDEX(?:\s+Dev)?\.app(?:\/|$)/i.test(arg));
    }
    if (program === 'launchctl' || program === 'defaults') {
      return args.some((arg) => /\bdroidex\b/i.test(arg) || isUserOnlyApp(arg));
    }
    return false;
  });
}

function checkNonNoreplyPush(
  approval: GateApproval,
  prompts: ReturnType<typeof gatePrompts>,
  cwd: string,
  start: string,
  home: string,
): SubsessionBlock | undefined {
  const hosted = hostedMergeGate(approval, { worktree: cwd, cwd: start });
  if (hosted) {
    return { category: 'non-noreply-push', reason: hosted.detail };
  }
  for (const { command, cwd: at } of prompts) {
    if (!command) continue;
    const from = resolve(cwd, at ?? start);
    const reason = shellViolatesNoreplyPush(shellCommands(command), from, home);
    if (reason) return { category: 'non-noreply-push', reason };
  }
  return undefined;
}

const PUBLIC_REMOTE_URL = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|[^/\s@]+@[^/\s:]+:)/i;

function shellViolatesNoreplyPush(
  commands: ShellCommand[],
  cwd: string,
  home: string,
  variables = new Map([['HOME', home]]),
): string | undefined {
  let here = cwd;
  for (const { words, nested } of commands) {
    for (const inner of nested) {
      const nestedReason = shellViolatesNoreplyPush(inner, here, home, variables);
      if (nestedReason) return nestedReason;
    }
    const expanded = expandShellWords(words, here, variables);
    const programAt = findProgramIndex(expanded);
    if (programAt < 0) {
      for (const word of expanded) {
        const [, name, value] = /^([a-z_]\w*)=(.*)$/is.exec(word) ?? [];
        if (name) variables.set(name, value);
      }
      continue;
    }
    const envPrefix = new Map<string, string>();
    for (const word of expanded.slice(0, programAt)) {
      const [, name, value] = /^([a-z_]\w*)=(.*)$/is.exec(word) ?? [];
      if (name) envPrefix.set(name, value);
    }
    const program = basename(expanded[programAt]);
    const args = expanded.slice(programAt + 1);
    if (program === 'cd' || program === 'pushd') {
      here = resolve(here, (args[0] ?? home).replace(/^~(?=\/|$)/, home));
      continue;
    }
    if (SHELLS.has(program)) {
      const idx = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/i.test(arg));
      const script = idx >= 0 ? args[idx + 1] : undefined;
      if (script) {
        const inner = shellViolatesNoreplyPush(
          shellCommands(script),
          here,
          home,
          new Map(variables),
        );
        if (inner) return inner;
      }
      continue;
    }
    if (program === 'eval') {
      const script = args.join(' ');
      if (script) {
        const inner = shellViolatesNoreplyPush(
          shellCommands(script),
          here,
          home,
          new Map(variables),
        );
        if (inner) return inner;
      }
      continue;
    }
    if (program !== 'git') continue;

    // Inspect inline env vars (GIT_AUTHOR_EMAIL / GIT_COMMITTER_EMAIL / GIT_CONFIG_*).
    for (const key of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) {
      const email = envPrefix.get(key) ?? variables.get(key);
      if (email !== undefined && !isNoreplyEmail(email)) {
        return 'Blocked: subsession git identity must use a GitHub noreply address (*@users.noreply.github.com).';
      }
    }

    // Parse git global options (-C, -c, --git-dir, --work-tree).
    let gitCwd = here;
    let i = 0;
    while (args[i]?.startsWith('-')) {
      const flag = args[i++];
      if (flag === '-C' && i < args.length) {
        gitCwd = resolve(gitCwd, args[i++].replace(/^~(?=\/|$)/, home));
      } else if (flag.startsWith('-C') && flag.length > 2) {
        gitCwd = resolve(gitCwd, flag.slice(2).replace(/^~(?=\/|$)/, home));
      } else if (flag === '-c' && i < args.length) {
        const configPair = args[i++];
        const eq = configPair.indexOf('=');
        const key = (eq >= 0 ? configPair.slice(0, eq) : configPair).trim().toLowerCase();
        const val = eq >= 0 ? configPair.slice(eq + 1) : '';
        if (key === 'core.hookspath') {
          return 'Blocked: subsessions cannot override core.hooksPath to bypass git identity hooks.';
        }
        if (key === 'user.email' && !isNoreplyEmail(val)) {
          return 'Blocked: subsession git identity must use a GitHub noreply address (*@users.noreply.github.com).';
        }
      } else if (flag === '--git-dir' || flag === '--work-tree') {
        i++;
      }
    }
    const action = args[i];
    const actionArgs = args.slice(i + 1);

    if (action === 'config') {
      const isReadOnly = actionArgs.some((arg) =>
        ['--get', '--get-all', '--get-regexp', '--list', '-l', '--show-origin'].includes(arg),
      );
      if (!isReadOnly) {
        const positionals = actionArgs.filter((arg) => !arg.startsWith('-'));
        const key = positionals.at(0)?.toLowerCase();
        const value = positionals.at(1);
        if (key === 'core.hookspath' && value !== undefined) {
          return 'Blocked: subsessions cannot override core.hooksPath to bypass git identity hooks.';
        }
        if (key === 'user.email' && value !== undefined && !isNoreplyEmail(value)) {
          return 'Blocked: subsession git identity must use a GitHub noreply address (*@users.noreply.github.com).';
        }
      }
      continue;
    }

    if (
      action === 'commit' &&
      actionArgs.some((arg) => arg === '--no-verify' || /^-[a-zA-Z]*n/.test(arg))
    ) {
      return 'Blocked: subsessions cannot use --no-verify to bypass git identity verification hooks.';
    }

    if (action === 'push') {
      if (actionArgs.includes('--no-verify')) {
        return 'Blocked: subsessions cannot use git push --no-verify to bypass identity verification hooks.';
      }
      if (actionArgs.some((arg) => arg === '--dry-run' || arg === '-n')) continue;
      const verified = verifyPublicPushIdentity(gitCwd, actionArgs);
      if (verified) return verified;
    }
  }
  return undefined;
}

function runGitSync(cwd: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
    }).trim();
  } catch {
    return undefined;
  }
}

function verifyPublicPushIdentity(cwd: string, pushArgs: readonly string[]): string | undefined {
  if (!existsSync(cwd)) return undefined;
  const valueFlags = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo']);
  const operands: string[] = [];
  let deleteOnly = false;
  for (let i = 0; i < pushArgs.length; i++) {
    const arg = pushArgs[i];
    if (arg === '--') {
      operands.push(...pushArgs.slice(i + 1));
      break;
    }
    if (arg === '--delete' || arg === '-d') {
      deleteOnly = true;
      continue;
    }
    if (arg.startsWith('-')) {
      if (valueFlags.has(arg)) i++;
      continue;
    }
    operands.push(arg);
  }
  const remote = operands.at(0) ?? trackedRemote(cwd) ?? 'origin';
  const refspecs = operands.slice(1);
  if (deleteOnly || (refspecs.length > 0 && refspecs.every((spec) => /^\+?:/.test(spec)))) {
    return undefined;
  }

  const remoteUrl = PUBLIC_REMOTE_URL.test(remote)
    ? remote
    : runGitSync(cwd, ['remote', 'get-url', remote]);
  const hasPolicy =
    memberGitIdentityConfigured(cwd) || existsSync(join(cwd, 'tools', 'public-push-policy.json'));
  const isPublicPush = (!!remoteUrl && PUBLIC_REMOTE_URL.test(remoteUrl)) || hasPolicy;
  if (!isPublicPush) return undefined;

  const configuredEmail = runGitSync(cwd, ['config', '--get', 'user.email']);
  if (!configuredEmail || !isNoreplyEmail(configuredEmail)) {
    return 'Blocked: public git push requires a GitHub noreply user.email (*@users.noreply.github.com).';
  }

  const localRefs =
    refspecs.length > 0
      ? refspecs
          .map((spec) => spec.split(':')[0].replace(/^\+/, ''))
          .filter((ref) => ref.length > 0 && !ref.startsWith('refs/tags/'))
      : ['HEAD'];
  if (localRefs.length === 0) return undefined;

  const allRemoteRefs = runGitSync(cwd, ['for-each-ref', '--format=%(refname)', 'refs/remotes']);
  const exclusions: string[] = [];
  if (allRemoteRefs) {
    exclusions.push('--remotes');
  } else {
    // When no remote-tracking refs exist (e.g. a local-only repository), exclude distinct
    // local default branches so pre-existing upstream base commits are not re-checked.
    const currentBranch = runGitSync(cwd, ['symbolic-ref', '--short', 'HEAD']);
    const localHeads = (
      runGitSync(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']) ?? ''
    )
      .split('\n')
      .filter(
        (branch) => branch && branch !== currentBranch && /^(?:main|master|trunk)$/.test(branch),
      );
    exclusions.push(...localHeads.map((branch) => `refs/heads/${branch}`));
  }
  const commitShas = new Set<string>();
  for (const ref of localRefs) {
    const revArgs = exclusions.length
      ? ['rev-list', '--max-count=50', ref, '--not', ...exclusions]
      : ['rev-list', '--max-count=50', ref];
    const listed = runGitSync(cwd, revArgs);
    if (listed === undefined) {
      if (hasPolicy) {
        return 'Blocked: unable to verify commit identities before public git push.';
      }
      continue;
    }
    for (const sha of listed.split('\n').filter(Boolean)) commitShas.add(sha);
  }

  for (const sha of commitShas) {
    const raw = runGitSync(cwd, [
      'show',
      '-s',
      '--format=%ae%x00%ce%x00%(trailers:key=Signed-off-by,valueonly,separator=%x1f)',
      sha,
    ]);
    if (raw === undefined) {
      if (hasPolicy) return 'Blocked: unable to verify commit identities before public git push.';
      continue;
    }
    const [authorEmail = '', committerEmail = '', signoffsRaw = ''] = raw.split('\0');
    if (!isNoreplyEmail(authorEmail) || !isNoreplyEmail(committerEmail)) {
      return 'Blocked: public git push includes commit(s) with a non-noreply author or committer email. Rewrite commits with a *@users.noreply.github.com identity.';
    }
    const signoffs = signoffsRaw
      .split('\x1f')
      .map((line) => line.trim())
      .filter(Boolean);
    for (const signoff of signoffs) {
      const email = /<([^<>]+)>/.exec(signoff)?.[1];
      if (!email || !isNoreplyEmail(email)) {
        return 'Blocked: public git push includes a non-noreply Signed-off-by trailer. Rewrite commits with a *@users.noreply.github.com identity.';
      }
    }
  }

  return undefined;
}

function trackedRemote(cwd: string): string | undefined {
  const branch = runGitSync(cwd, ['symbolic-ref', '--short', 'HEAD']);
  if (!branch) return undefined;
  return runGitSync(cwd, ['config', '--get', `branch.${branch}.remote`]);
}

type PathMatcher = (pathValue: string, from: string, deep: boolean) => boolean;

function toolInputsMatch(
  raw: Record<string, unknown>,
  cwd: string,
  matchesTarget: PathMatcher,
): boolean {
  if (reachesAnyValue(raw.permissions, cwd, matchesTarget, true)) return true;
  if (typeof raw.grantRoot === 'string' && matchesTarget(raw.grantRoot, cwd, true)) return true;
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
    if (reachesAnyValue(fields, cwd, matchesTarget, false)) return true;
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
    if (matchesTarget(root, cwd, true)) return true;
    const patterns = [fields.pattern, fields.patterns, fields.Pattern].flat();
    return (
      /^(glob|find_by_name)/.test(tool) &&
      patterns.some(
        (pattern) =>
          typeof pattern === 'string' && matchesTarget(pattern, resolve(cwd, root), false),
      )
    );
  });
}

function reachesAnyValue(
  value: unknown,
  cwd: string,
  matchesTarget: PathMatcher,
  deep: boolean,
): boolean {
  const visit = (item: unknown, key: string): boolean => {
    if (typeof item === 'string') {
      const isPath =
        (/path|folder|dir|file|root|target/i.test(key) && !/pattern|query|regex/i.test(key)) ||
        /^(\/|~|\.\.?\/|file:)/.test(item);
      return isPath && !item.includes('\n') && matchesTarget(localPath(item), cwd, deep);
    }
    if (Array.isArray(item)) return item.some((entry) => visit(entry, key));
    return Object.entries(objectValue(item) ?? {}).some(([name, entry]) => visit(entry, name));
  };
  return visit(value, '');
}

const TAKES_ALL = new Set(
  'rm rmdir mv cp rsync ditto tar zip find fd grep egrep fgrep rg ag ack chmod chown chgrp chflags ln du tree diff'.split(
    ' ',
  ),
);
const SEARCHES_HERE = new Set(['find', 'fd', 'rg', 'ag', 'ack', 'du', 'tree']);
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

function shellReachesPaths(
  commands: ShellCommand[],
  cwd: string,
  matchesTarget: PathMatcher,
  home: string,
  variables = new Map([['HOME', home]]),
): boolean {
  let here = cwd;
  return commands.some(({ words, targets = [], nested }) => {
    if (nested.some((inner) => shellReachesPaths(inner, here, matchesTarget, home, variables)))
      return true;
    const expanded = expandShellWords(words, here, variables);
    const expandedTargets = expandShellWords(targets, here, variables);
    const programAt = findProgramIndex(expanded);
    const program = programAt < 0 ? '' : basename(expanded[programAt]);
    const flags = expanded.filter((word) => /^-[a-zA-Z]/.test(word)).join('');
    const deep = TAKES_ALL.has(program) || (program === 'ls' && flags.includes('R'));
    const runsText = expanded.some((word) => SHELLS.has(basename(word)));
    for (const word of [...expanded, ...expandedTargets]) {
      const [, name, value] = /^([a-z_]\w*)=(.*)$/is.exec(word) ?? [];
      if (name) variables.set(name, value);
      if (pathsIn(word).some((candidate) => matchesTarget(candidate, here, deep))) return true;
      if (
        runsText &&
        /\s/.test(word) &&
        shellReachesPaths(shellCommands(word), here, matchesTarget, home, new Map(variables))
      ) {
        return true;
      }
    }
    const searches =
      SEARCHES_HERE.has(program) || (/grep$|^ls$/.test(program) && /r/i.test(flags) && deep);
    if (searches && matchesTarget('.', here, true)) return true;
    if (program === 'cd' || program === 'pushd') {
      here = resolve(here, (expanded[programAt + 1] ?? home).replace(/^~(?=\/|$)/, home));
    }
    return false;
  });
}

function localPath(written: string): string {
  if (!written.startsWith('file:')) return written;
  try {
    return fileURLToPath(written);
  } catch {
    return written;
  }
}

function pathsIn(word: string): string[] {
  const quoted = [...word.matchAll(/['"]([^'"]+)['"]/g)].map(([, inner]) => inner);
  const carried = /^(?:-[a-zA-Z]|[^=/\s]*=@?|@)([/~].*)$/s.exec(word)?.[1];
  const gitSpec = /^[^:\s]+:(.+)$/.exec(word)?.[1];
  return [word, ...quoted, ...(carried ? [carried] : []), ...(gitSpec ? [gitSpec] : [])].map(
    localPath,
  );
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
