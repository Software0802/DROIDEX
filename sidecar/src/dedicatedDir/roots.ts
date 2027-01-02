import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep, win32 } from 'node:path';
import { droidexUserDataDir, nonEmptyEnv } from '../droidexPaths.js';
import { canonicalPath, samePath } from '../filesystemPaths.js';

/** Release channel of a dedicated `~/.droidex` namespace. */
export type DedicatedChannel = 'prod' | 'dev' | 'custom';

/** Top-level namespaces under a dedicated data root. Shared by B3 (bot) and B4 (project). */
export type DedicatedNamespace = 'bot' | 'project';

export interface DedicatedRootResolution {
  /** Root holding `bot/`, `project/`, `.root.json`, `.writer.lock`, and `.migration/`. */
  root: string;
  channel: DedicatedChannel;
  /** Owning Electron/sidecar profile directory (`DROIDEX_USER_DATA_DIR`). */
  profileDir: string;
  /** Stable per-profile instance identity (`<profileDir>/instance-id`). */
  instanceId: string;
}

export interface DedicatedRootOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  profileDir?: string;
  instanceId?: string;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEV_APP_NAME = 'droidex dev';

function isAbsoluteAnyPlatform(target: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? win32.isAbsolute(target) : isAbsolute(target);
}

/** Platform default userData directory for the production DROIDEX app. */
export function defaultProdUserDataDir(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'win32') {
    const appData = nonEmptyEnv(env.APPDATA, win32.join(home, 'AppData', 'Roaming'));
    return win32.join(appData, 'DROIDEX');
  }
  if (platform === 'linux') {
    const configHome = nonEmptyEnv(env.XDG_CONFIG_HOME, join(home, '.config'));
    return join(configHome, 'DROIDEX');
  }
  return join(home, 'Library', 'Application Support', 'DROIDEX');
}

/** Whether `profileDir` names the packaged DROIDEX Dev profile. */
export function isDevProfileDir(profileDir: string): boolean {
  const normalized = profileDir.replace(/[\\/]+$/, '');
  const lastSegment = normalized.split(/[\\/]/).pop() ?? '';
  return lastSegment.toLowerCase() === DEV_APP_NAME;
}

/** Reads or atomically creates `<profileDir>/instance-id`, matching `electron/instanceIdentity.cjs`. */
function readOrCreateProfileInstanceId(profileDir: string): string {
  const file = join(profileDir, 'instance-id');
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (UUID_SHAPE.test(existing)) return existing;
  } catch {
    // First boot for this profile; create below.
  }
  try {
    mkdirSync(profileDir, { recursive: true });
    const tmp = join(profileDir, `.instance-id-${String(process.pid)}-${randomUUID()}`);
    writeFileSync(tmp, `${randomUUID()}\n`, { mode: 0o600 });
    try {
      linkSync(tmp, file);
    } catch {
      // Another creator won, or hard links are unavailable on this filesystem.
    }
    try {
      unlinkSync(tmp);
    } catch {
      // Best-effort scratch cleanup.
    }
  } catch {
    // Profile directory is unwritable; fall through to re-read or random fallback.
  }
  try {
    const winner = readFileSync(file, 'utf8').trim();
    if (UUID_SHAPE.test(winner)) return winner;
  } catch {
    // Fall through to non-persistent fallback.
  }
  return randomUUID();
}

/**
 * Resolves the dedicated data root for Bots (`bot/`) and Projects (`project/`):
 * - Explicit `DROIDEX_DATA_ROOT` (absolute path) overrides the root directly.
 * - Dev (`DROIDEX_PROFILE_CHANNEL=dev` or `DROIDEX Dev` profile) -> `<home>/.droidex/profiles/dev`.
 * - Prod (`DROIDEX_PROFILE_CHANNEL=prod`, default profile, or unset) -> `<home>/.droidex`.
 * - Custom isolated `DROIDEX_USER_DATA_DIR` -> `<profileDir>/dedicated`.
 */
export function resolveDedicatedRoot(options: DedicatedRootOptions = {}): DedicatedRootResolution {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const platform = options.platform ?? process.platform;
  const pathApi = platform === 'win32' ? win32 : { join, resolve };

  const configuredUserData = env.DROIDEX_USER_DATA_DIR?.trim()
    ? env.DROIDEX_USER_DATA_DIR
    : undefined;
  // Without a configured profile the sidecar's own default is the production one.
  const prodDefault =
    !configuredUserData &&
    platform === process.platform &&
    home === homedir() &&
    env === process.env
      ? droidexUserDataDir()
      : defaultProdUserDataDir(home, platform, env);
  const profileDir = options.profileDir ?? configuredUserData ?? prodDefault;

  const rawChannel = env.DROIDEX_PROFILE_CHANNEL?.trim().toLowerCase();
  const explicitChannel: DedicatedChannel | undefined =
    rawChannel === 'prod' || rawChannel === 'dev' || rawChannel === 'custom'
      ? rawChannel
      : undefined;

  const configuredRoot = nonEmptyEnv(env.DROIDEX_DATA_ROOT, '');
  let root: string;
  let channel: DedicatedChannel;

  if (configuredRoot) {
    if (!isAbsoluteAnyPlatform(configuredRoot, platform)) {
      throw new Error('DROIDEX_DATA_ROOT must be an absolute path.');
    }
    root = configuredRoot;
    channel = explicitChannel ?? (isDevProfileDir(profileDir) ? 'dev' : 'custom');
  } else if (
    explicitChannel === 'dev' ||
    (explicitChannel === undefined && isDevProfileDir(profileDir))
  ) {
    root = pathApi.join(home, '.droidex', 'profiles', 'dev');
    channel = 'dev';
  } else if (
    explicitChannel === 'prod' ||
    (explicitChannel === undefined &&
      ((!options.profileDir && !configuredUserData) ||
        samePath(
          platform === process.platform ? canonicalPath(profileDir) : profileDir,
          platform === process.platform ? canonicalPath(prodDefault) : prodDefault,
        )))
  ) {
    root = pathApi.join(home, '.droidex');
    channel = 'prod';
  } else {
    root = pathApi.join(profileDir, 'dedicated');
    channel = 'custom';
  }

  const instanceId =
    options.instanceId ??
    (platform === process.platform ? readOrCreateProfileInstanceId(profileDir) : randomUUID());

  return { root, channel, profileDir, instanceId };
}

export function dedicatedDataRoot(options?: DedicatedRootOptions): DedicatedRootResolution {
  return resolveDedicatedRoot(options);
}

function dedicatedNamespaceRoot(
  namespace: DedicatedNamespace,
  options?: DedicatedRootOptions,
): string {
  const { root } = resolveDedicatedRoot(options);
  const pathApi = (options?.platform ?? process.platform) === 'win32' ? win32 : { join };
  return pathApi.join(root, namespace);
}

/** Root folder holding each Bot's dedicated directory (`~/.droidex/bot` or `~/.droidex/profiles/dev/bot`). */
export function dedicatedBotsRoot(options?: DedicatedRootOptions): string {
  return dedicatedNamespaceRoot('bot', options);
}

/** Root folder holding each Project's dedicated directory (`~/.droidex/project` or `~/.droidex/profiles/dev/project`). */
export function dedicatedProjectsRoot(options?: DedicatedRootOptions): string {
  return dedicatedNamespaceRoot('project', options);
}

/**
 * Formats an absolute dedicated path for UI/Remote display without leaking the
 * host user's home directory or OS username.
 */
export function displayDedicatedPath(fullPath: string, home: string = homedir()): string {
  const trimmedHome = home.replace(/[\\/]+$/, '');
  if (!trimmedHome) return fullPath;
  if (fullPath === trimmedHome) return '~';
  const prefix = fullPath.slice(0, trimmedHome.length);
  const next = fullPath[trimmedHome.length];
  const matches =
    process.platform === 'win32'
      ? prefix.toLowerCase() === trimmedHome.toLowerCase()
      : prefix === trimmedHome;
  if (matches && (next === '/' || next === '\\' || next === sep)) {
    return `~${fullPath.slice(trimmedHome.length).replaceAll('\\', '/')}`;
  }
  return fullPath;
}
