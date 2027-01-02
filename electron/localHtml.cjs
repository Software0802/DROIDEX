const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { childEnv } = require('./childEnv.cjs');
const { canonicalDirectory, resolveWithin } = require('./filesPathSecurity.cjs');

const execFileAsync = promisify(execFile);

const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DESKTOP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.desktop$/;
const PROG_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
const WINDOWS_FORBIDDEN_EXECUTABLES = new Set([
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'wscript.exe',
  'cscript.exe',
  'mshta.exe',
  'rundll32.exe',
]);
const WINDOWS_URL_ASSOCIATIONS =
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations';
const UNAUTHORIZED_LOCAL_HTML_MESSAGE =
  'This local HTML file is outside authorized project folders.';

// Queries LaunchServices directly for the default web browser (https/http
// handler) rather than the public.html file association, which developers often
// point at an editor.
const MAC_DEFAULT_BROWSER_JXA = [
  "ObjC.import('AppKit');",
  'const ws = $.NSWorkspace.sharedWorkspace;',
  "const app = ws.URLForApplicationToOpenURL($.NSURL.URLWithString('https://')) ||",
  "  ws.URLForApplicationToOpenURL($.NSURL.URLWithString('http://'));",
  "app ? ObjC.unwrap(app.path) : '';",
].join('\n');

function createAccessError(message) {
  const error = new Error(message);
  error.code = 'EACCES';
  return error;
}

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isHtmlPath(filePath) {
  return HTML_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function decodeUriSegments(value) {
  return value.replace(/(?:%[0-9a-f]{2})+/gi, (sequence) => {
    try {
      return decodeURIComponent(sequence);
    } catch {
      return sequence;
    }
  });
}

function splitQueryAndHash(reference) {
  const hashIndex = reference.indexOf('#');
  const beforeHash = hashIndex >= 0 ? reference.slice(0, hashIndex) : reference;
  const hash = hashIndex >= 0 ? reference.slice(hashIndex) : '';
  const queryIndex = beforeHash.indexOf('?');
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const search = queryIndex >= 0 ? beforeHash.slice(queryIndex) : '';
  return { pathPart, search, hash };
}

function normalizeQueryAndHash(search, hash) {
  const probe = new URL('file:///probe');
  if (search) probe.search = search;
  if (hash) probe.hash = hash;
  return { search: probe.search, hash: probe.hash };
}

// Local HTML targets only: localhost/empty-host file:// URLs or local absolute
// / home-relative paths, preserving query parameters and fragments.
function parseLocalHtmlTarget(url, { platform = process.platform, homeDir = os.homedir() } = {}) {
  if (typeof url !== 'string' || !url || hasControlChars(url)) return null;
  let filePath;
  let search = '';
  let hash = '';
  if (/^file:\/\//i.test(url)) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'file:' || parsed.username || parsed.password) return null;
    if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null;
    if (/%(?:2f|5c)/i.test(parsed.pathname)) return null;
    try {
      filePath = fileURLToPath(parsed);
    } catch {
      return null;
    }
    search = parsed.search;
    hash = parsed.hash;
  } else {
    if (url.startsWith('//') || url.startsWith('\\\\')) return null;
    if (!/^[a-z]:[\\/]/i.test(url) && /^[a-z][a-z\d+.-]*:/i.test(url)) return null;
    const parts = splitQueryAndHash(url);
    const decoded = decodeUriSegments(parts.pathPart);
    filePath =
      decoded.startsWith('~/') || (platform === 'win32' && decoded.startsWith('~\\'))
        ? path.join(homeDir, decoded.slice(2))
        : decoded;
    ({ search, hash } = normalizeQueryAndHash(parts.search, parts.hash));
  }
  if (
    filePath.startsWith('//') ||
    filePath.startsWith('\\\\') ||
    hasControlChars(filePath) ||
    hasControlChars(search) ||
    hasControlChars(hash) ||
    !path.isAbsolute(filePath) ||
    !isHtmlPath(filePath)
  ) {
    return null;
  }
  return { filePath, search, hash };
}

function lexicalAncestors(target) {
  const ancestors = [];
  let current = path.resolve(target);
  while (true) {
    ancestors.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  ancestors.reverse();
  return ancestors;
}

function relativeWithinAlias(alias, candidate, caseInsensitive) {
  const prefix = alias.endsWith(path.sep) ? alias : `${alias}${path.sep}`;
  const comparablePrefix = caseInsensitive ? prefix.toLowerCase() : prefix;
  const comparableCandidate = caseInsensitive ? candidate.toLowerCase() : candidate;
  if (!comparableCandidate.startsWith(comparablePrefix)) return null;
  const relative = candidate.slice(prefix.length);
  return relative || null;
}

function aliasesForRoot(real, lexical, platform) {
  const aliases = new Set([real]);
  if (lexical) aliases.add(lexical);
  if (
    platform === 'darwin' &&
    (real === '/private/tmp' ||
      real.startsWith('/private/tmp/') ||
      real === '/private/var' ||
      real.startsWith('/private/var/'))
  ) {
    aliases.add(real.slice('/private'.length));
  }
  return aliases;
}

function buildRootPairs(aliasesByReal) {
  const pairs = [];
  for (const [real, aliases] of aliasesByReal) {
    for (const alias of aliases) pairs.push({ real, alias });
  }
  pairs.sort((a, b) => b.alias.length - a.alias.length);
  return pairs;
}

function addRootAliases(aliasesByReal, real, lexical, platform) {
  let aliases = aliasesByReal.get(real);
  if (!aliases) {
    aliases = new Set();
    aliasesByReal.set(real, aliases);
  }
  for (const alias of aliasesForRoot(real, lexical, platform)) {
    aliases.add(alias);
  }
}

async function hasRealGitEntry(dir) {
  let stat;
  try {
    stat = await fsp.lstat(path.join(dir, '.git'));
  } catch {
    return false;
  }
  return !stat.isSymbolicLink() && (stat.isFile() || stat.isDirectory());
}

// Verifies a registered directory (project cwd or worker worktree) is a real
// directory and that every registered subdirectory stays inside its enclosing
// real Git worktree, preventing a symlinked subdirectory from elevating an
// out-of-tree folder into an authorized root.
async function verifyRegisteredDirectory(
  rawDir,
  { enclosingRoot = null, platform = process.platform } = {},
) {
  if (
    typeof rawDir !== 'string' ||
    !rawDir ||
    hasControlChars(rawDir) ||
    !path.isAbsolute(rawDir) ||
    rawDir.split(/[\\/]/).includes('..')
  ) {
    throw new Error('Invalid registered project directory.');
  }
  const lexical = path.resolve(rawDir);
  const leafStat = await fsp.lstat(lexical);
  if (leafStat.isSymbolicLink() || !leafStat.isDirectory()) {
    throw new Error('Registered directory is not a real directory.');
  }
  const realDir = await canonicalDirectory(lexical);
  for (const ancestor of lexicalAncestors(lexical)) {
    let ancestorStat;
    try {
      ancestorStat = await fsp.lstat(ancestor);
    } catch {
      continue;
    }
    if (ancestorStat.isSymbolicLink() || !ancestorStat.isDirectory()) continue;
    if (!(await hasRealGitEntry(ancestor))) continue;
    const realWorktree = await canonicalDirectory(ancestor);
    const relativeSubpath = path.relative(ancestor, lexical);
    const verified = await resolveWithin(realWorktree, relativeSubpath);
    if (verified.target !== realDir) {
      throw new Error('Registered directory escapes its worktree.');
    }
  }
  if (enclosingRoot) {
    const caseInsensitive = platform === 'darwin' || platform === 'win32';
    const relativeToProject = relativeWithinAlias(enclosingRoot.lexical, lexical, caseInsensitive);
    if (relativeToProject !== null) {
      const verified = await resolveWithin(enclosingRoot.real, relativeToProject);
      if (verified.target !== realDir) {
        throw new Error('Registered directory escapes its project folder.');
      }
    }
  }
  return { real: realDir, lexical };
}

async function readVerifiedProjectRecord(projectId, projectsRecordsPath) {
  if (typeof projectsRecordsPath !== 'string' || !projectsRecordsPath) {
    throw createAccessError('Could not verify the current project record.');
  }
  let raw;
  try {
    raw = await fsp.readFile(projectsRecordsPath, 'utf8');
  } catch {
    throw createAccessError('Could not verify the current project record.');
  }
  let records;
  try {
    records = JSON.parse(raw);
  } catch {
    throw createAccessError('Could not verify the current project record.');
  }
  if (!Array.isArray(records)) {
    throw createAccessError('Could not verify the current project record.');
  }
  const record = records.find(
    (entry) => entry && typeof entry === 'object' && entry.id === projectId,
  );
  if (!record) {
    throw createAccessError('Could not verify the current project record.');
  }
  return record;
}

async function collectProjectAuthorizedRoots({
  projectId,
  activeProjectId,
  projectsRecordsPath,
  platform = process.platform,
}) {
  if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)) {
    throw new Error('Invalid project context.');
  }
  if (
    typeof activeProjectId !== 'string' ||
    !UUID_PATTERN.test(activeProjectId) ||
    activeProjectId !== projectId
  ) {
    throw createAccessError('Current project context could not be verified.');
  }
  const record = await readVerifiedProjectRecord(activeProjectId, projectsRecordsPath);
  let projectRoot;
  try {
    projectRoot = await verifyRegisteredDirectory(record.cwd, { platform });
  } catch {
    throw createAccessError('Could not verify the current project folder.');
  }
  const aliasesByReal = new Map();
  addRootAliases(aliasesByReal, projectRoot.real, projectRoot.lexical, platform);

  const workerWorktrees = new Set();
  if (Array.isArray(record.tasks)) {
    for (const task of record.tasks) {
      if (!task || !Array.isArray(task.workers)) continue;
      for (const worker of task.workers) {
        if (typeof worker?.worktree === 'string' && worker.worktree) {
          workerWorktrees.add(worker.worktree);
        }
      }
    }
  }
  for (const worktree of workerWorktrees) {
    try {
      const verified = await verifyRegisteredDirectory(worktree, {
        enclosingRoot: projectRoot,
        platform,
      });
      addRootAliases(aliasesByReal, verified.real, verified.lexical, platform);
    } catch {
      // Skip removed or non-conforming worker worktrees without elevating them.
    }
  }
  return buildRootPairs(aliasesByReal);
}

function collectWorkspaceAuthorizedRoots({
  accessToken,
  filesRootAccess,
  platform = process.platform,
}) {
  if (
    typeof accessToken !== 'string' ||
    !accessToken ||
    typeof filesRootAccess?.resolve !== 'function'
  ) {
    throw createAccessError('Files access has not been authorized for this workspace.');
  }
  const rootReal = filesRootAccess.resolve(accessToken);
  const aliasesByReal = new Map();
  addRootAliases(aliasesByReal, rootReal, null, platform);
  return buildRootPairs(aliasesByReal);
}

async function resolveAuthorizedHtmlFile(
  candidatePath,
  authorizedRoots,
  { platform = process.platform } = {},
) {
  const resolvedCandidate = path.resolve(candidatePath);
  const caseInsensitive = platform === 'darwin' || platform === 'win32';
  for (const { real, alias } of authorizedRoots) {
    const relative = relativeWithinAlias(alias, resolvedCandidate, caseInsensitive);
    if (relative === null) continue;
    const resolved = await resolveWithin(real, relative);
    if (!isHtmlPath(resolved.target)) {
      throw new Error('Refusing to open non-HTML local file.');
    }
    return resolved.target;
  }
  throw createAccessError(UNAUTHORIZED_LOCAL_HTML_MESSAGE);
}

function formatProcessError(error, fallback) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
  if (stderr) return stderr;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

async function openInMacDefaultBrowser(fileUrl, env) {
  let stdout;
  try {
    ({ stdout } = await execFileAsync(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', MAC_DEFAULT_BROWSER_JXA],
      { env, timeout: 5_000 },
    ));
  } catch {
    throw new Error('Could not determine the default web browser.');
  }
  const browserApp = stdout.trim();
  if (
    !browserApp ||
    hasControlChars(browserApp) ||
    !path.isAbsolute(browserApp) ||
    !browserApp.toLowerCase().endsWith('.app')
  ) {
    throw new Error('Could not determine the default web browser.');
  }
  try {
    await execFileAsync('/usr/bin/open', ['-a', browserApp, fileUrl], { env, timeout: 10_000 });
  } catch (error) {
    throw new Error(formatProcessError(error, 'Could not open local HTML in the default browser.'));
  }
}

async function queryWindowsRegistryValue(key, valueName, env) {
  const args = valueName ? ['query', key, '/v', valueName] : ['query', key, '/ve'];
  try {
    const { stdout } = await execFileAsync('reg.exe', args, { env, timeout: 5_000 });
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^\s*\S[\s\S]*?\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i.exec(line);
      if (match) return match[1].trim();
    }
    return '';
  } catch {
    return '';
  }
}

function expandWindowsEnvVars(value, env) {
  return value.replace(/%([A-Za-z0-9_()]+)%/g, (full, name) => {
    const key = Object.keys(env).find((entry) => entry.toLowerCase() === name.toLowerCase());
    return key ? env[key] : full;
  });
}

function tokenizeCommandLine(commandLine) {
  const tokens = [];
  let current = '';
  let inQuotes = false;
  let hasToken = false;
  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      hasToken = true;
    } else if (!inQuotes && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

function parseWindowsBrowserCommand(commandLine, fileUrl, env) {
  const expanded = expandWindowsEnvVars(commandLine, env);
  const tokens = tokenizeCommandLine(expanded);
  const executable = tokens[0] ?? '';
  if (
    !executable ||
    hasControlChars(executable) ||
    !path.win32.isAbsolute(executable) ||
    WINDOWS_FORBIDDEN_EXECUTABLES.has(path.win32.basename(executable).toLowerCase())
  ) {
    return null;
  }
  let replaced = false;
  const args = tokens.slice(1).map((token) => {
    if (!token.includes('%1') && !token.includes('%L') && !token.includes('%l')) return token;
    replaced = true;
    return token.replace(/%[1Ll]/g, () => fileUrl);
  });
  if (!replaced) args.push(fileUrl);
  return { executable, args };
}

function spawnDetached(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false, env });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function openInWindowsDefaultBrowser(fileUrl, env) {
  let commandLine = '';
  for (const scheme of ['https', 'http']) {
    const progId = await queryWindowsRegistryValue(
      `${WINDOWS_URL_ASSOCIATIONS}\\${scheme}\\UserChoice`,
      'ProgId',
      env,
    );
    if (progId && PROG_ID_PATTERN.test(progId)) {
      commandLine = await queryWindowsRegistryValue(
        `HKCR\\${progId}\\shell\\open\\command`,
        null,
        env,
      );
      if (commandLine) break;
    }
    commandLine = await queryWindowsRegistryValue(
      `HKCR\\${scheme}\\shell\\open\\command`,
      null,
      env,
    );
    if (commandLine) break;
  }
  const parsed = commandLine ? parseWindowsBrowserCommand(commandLine, fileUrl, env) : null;
  if (!parsed) {
    throw new Error('Could not determine the default web browser.');
  }
  try {
    await spawnDetached(parsed.executable, parsed.args, env);
  } catch (error) {
    throw new Error(formatProcessError(error, 'Could not open local HTML in the default browser.'));
  }
}

async function queryLinuxDefaultBrowserId(env) {
  const probes = [
    ['xdg-settings', ['get', 'default-web-browser']],
    ['xdg-mime', ['query', 'default', 'x-scheme-handler/https']],
    ['xdg-mime', ['query', 'default', 'x-scheme-handler/http']],
  ];
  for (const [command, args] of probes) {
    try {
      const { stdout } = await execFileAsync(command, args, { env, timeout: 5_000 });
      const desktopId = stdout.trim();
      if (DESKTOP_ID_PATTERN.test(desktopId)) return desktopId;
    } catch {
      // Try the next XDG default-browser probe.
    }
  }
  return null;
}

async function findLinuxDesktopFile(desktopId, env, homeDir) {
  const xdgDataHome =
    typeof env.XDG_DATA_HOME === 'string' && path.isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : path.join(homeDir, '.local', 'share');
  const candidates = [xdgDataHome, '/usr/local/share', '/usr/share'].map((dir) =>
    path.join(dir, 'applications', desktopId),
  );
  for (const candidate of candidates) {
    try {
      if ((await fsp.stat(candidate)).isFile()) return candidate;
    } catch {
      // Continue checking standard XDG application directories.
    }
  }
  return null;
}

async function openInLinuxDefaultBrowser(fileUrl, env, homeDir) {
  const desktopId = await queryLinuxDefaultBrowserId(env);
  if (!desktopId) {
    throw new Error('Could not determine the default web browser.');
  }
  try {
    await execFileAsync('gtk-launch', [desktopId, fileUrl], { env, timeout: 10_000 });
    return;
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error(
        formatProcessError(error, 'Could not open local HTML in the default browser.'),
      );
    }
  }
  const desktopPath = await findLinuxDesktopFile(desktopId, env, homeDir);
  if (!desktopPath) {
    throw new Error('Could not determine the default web browser.');
  }
  try {
    await execFileAsync('gio', ['launch', desktopPath, fileUrl], { env, timeout: 10_000 });
  } catch (error) {
    throw new Error(formatProcessError(error, 'Could not open local HTML in the default browser.'));
  }
}

function openUrlInDefaultBrowser(
  fileUrl,
  { platform = process.platform, homeDir = os.homedir() } = {},
) {
  const env = childEnv();
  if (platform === 'darwin') return openInMacDefaultBrowser(fileUrl, env);
  if (platform === 'win32') return openInWindowsDefaultBrowser(fileUrl, env);
  return openInLinuxDefaultBrowser(fileUrl, env, homeDir);
}

async function openLocalHtml({ url, projectId, accessToken }, options = {}) {
  const parsed = parseLocalHtmlTarget(url, options);
  if (parsed === null) {
    throw new Error('Refusing to open non-HTML local target.');
  }
  const hasProjectId = projectId !== undefined;
  const hasAccessToken = accessToken !== undefined;
  if (hasProjectId && hasAccessToken) {
    throw new Error('Invalid local HTML authorization context.');
  }
  if (!hasProjectId && !hasAccessToken) {
    throw createAccessError(
      'Local HTML opening requires an active project or an authorized workspace.',
    );
  }
  const activeProjectId =
    typeof options.getActiveProjectId === 'function'
      ? options.getActiveProjectId()
      : options.activeProjectId;
  const authorizedRoots = hasProjectId
    ? await collectProjectAuthorizedRoots({
        projectId,
        activeProjectId,
        projectsRecordsPath: options.projectsRecordsPath,
        platform: options.platform,
      })
    : collectWorkspaceAuthorizedRoots({
        accessToken,
        filesRootAccess: options.filesRootAccess,
        platform: options.platform,
      });
  const targetReal = await resolveAuthorizedHtmlFile(parsed.filePath, authorizedRoots, options);
  const platform = options.platform ?? process.platform;
  const noFollow = platform === 'win32' ? 0 : fs.constants.O_NOFOLLOW || 0;
  const nonBlock = platform === 'win32' ? 0 : fs.constants.O_NONBLOCK || 0;
  const flags = fs.constants.O_RDONLY | noFollow | nonBlock;
  let handle;
  try {
    handle = await fsp.open(targetReal, flags);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Could not find ${path.basename(parsed.filePath)}.`);
    }
    if (error?.code === 'EISDIR') {
      throw new Error('Refusing to open non-file local HTML target.');
    }
    if (error?.code === 'ELOOP') {
      throw new Error('File changed before open.');
    }
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error('Refusing to open non-file local HTML target.');
    }
    const pathStat = await fsp.lstat(targetReal);
    if (stat.dev !== pathStat.dev || stat.ino !== pathStat.ino) {
      throw new Error('File changed before open.');
    }
    const fileUrl = pathToFileURL(targetReal);
    if (parsed.search) fileUrl.search = parsed.search;
    if (parsed.hash) fileUrl.hash = parsed.hash;
    const openUrl = options.openUrl ?? openUrlInDefaultBrowser;
    await openUrl(fileUrl.href, options);
  } finally {
    await handle.close();
  }
}

function createLocalHtmlAccess() {
  let activeProjectId = null;
  return {
    getActiveProjectId() {
      return activeProjectId;
    },
    setActiveProjectId(projectId) {
      if (projectId === null) {
        activeProjectId = null;
        return;
      }
      if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)) {
        activeProjectId = null;
        throw new Error('Invalid project context.');
      }
      activeProjectId = projectId;
    },
    clearActiveProject() {
      activeProjectId = null;
    },
  };
}

function registerLocalHtmlIpc({ ipcMain, assertRenderer, app, filesRootAccess, localHtmlAccess }) {
  const access = localHtmlAccess ?? createLocalHtmlAccess();
  ipcMain.handle('local-html-set-active-project', (event, payload) => {
    assertRenderer(event);
    const projectId = payload && typeof payload === 'object' ? payload.projectId : undefined;
    access.setActiveProjectId(projectId);
  });
  ipcMain.handle('open-local-html', (event, payload) => {
    assertRenderer(event);
    const url = payload && typeof payload === 'object' ? payload.url : undefined;
    const projectId = payload && typeof payload === 'object' ? payload.projectId : undefined;
    const accessToken = payload && typeof payload === 'object' ? payload.accessToken : undefined;
    return openLocalHtml(
      { url, projectId, accessToken },
      {
        projectsRecordsPath: path.join(app.getPath('userData'), 'projects', 'records.json'),
        filesRootAccess,
        getActiveProjectId: () => access.getActiveProjectId(),
      },
    );
  });
  return access;
}

module.exports = {
  createLocalHtmlAccess,
  openLocalHtml,
  parseLocalHtmlTarget,
  registerLocalHtmlIpc,
};
