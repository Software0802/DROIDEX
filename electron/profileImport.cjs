// Brings an installed DROIDEX's data into a build that keeps its own, such as DROIDEX Dev.
//
// The other app's files are only ever read: they are cloned into a folder beside this
// profile, prepared there, and swapped in by the next start, before anything opens them.
// Until that swap the profile is untouched, so a failed import can simply be run again.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { runFile } = require('./executable.cjs');

const READY = 'import-ready.json';
const RESULT = 'import-result.json';

// What DROIDEX keeps in its data folder and would miss. Caches, browser state and saved
// sign-ins stay behind: they are rebuilt, or only the app that wrote them can open them.
const DATA = [
  'Local Storage',
  'automation-attachments',
  'automations.json',
  'bot',
  'browser-profiles.json',
  'canvas-fonts',
  'canvas-library',
  'canvas-tool-bindings',
  'canvases',
  'chat-attachments',
  'chats',
  'computer-use',
  'computer-use.json',
  'design-references',
  'diagnostics-preferences.json',
  'droid-deliveries',
  'habits.json',
  'hardware-acceleration-preferences.json',
  // Whose temporary worktrees these are. Without it none of them could be cleaned up.
  'instance-id',
  'last-folder.json',
  'library',
  'local-privacy-mode.json',
  'mcp-switches.json',
  'onboarding.json',
  'pr-watches.sqlite',
  'projects',
  'provider-sessions',
  'session-lineage.json',
  'session-notices',
  'simulator-folders.json',
  'skill-switches.json',
  'suggested-tasks.sqlite',
  'suggestions.json',
  'turn-usage',
  'usage-analytics-preferences.json',
  'usage.sqlite',
  'window-appearance-preferences.json',
];
const HISTORY = [
  'bot',
  'chat-organization.json',
  'needs-you.sqlite',
  'report-back.sqlite',
  'session-index.sqlite',
  // Not a cache alone: it holds the summaries of chats whose transcript is gone.
  'session-search.sqlite',
];
const SIGN_INS = {
  'factory-api-key.bin': 'Factory API key',
  'agent-secrets.bin': 'Passwords & keys',
  'agent-secret-clients.bin': 'Agents outside DROIDEX',
  'connectors.bin': 'Connected services',
  'browser-credentials.enc': 'Saved website logins',
  Partitions: 'Websites signed in to in the browser',
  'remote-access.bin': 'Remote and its paired devices',
};

// Where each store keeps folder and file addresses. Titles and messages are never changed.
const ADDRESSES = {
  'history/session-index.sqlite': { app_sessions: ['cwd'] },
  'history/session-search.sqlite': {
    session_file_cache: ['path'],
    history_search_state: ['path'],
  },
  'library/library.db': {
    artifacts: ['source_path'],
    memories: ['workspace_key'],
    memory_refusals: ['workspace_key'],
    memory_suggestions: ['workspace_key'],
    session_context: ['outputs_dir', 'workspace_key'],
  },
  'suggested-tasks.sqlite': {
    chats_opened_with_brief: ['workspace'],
    hidden_tasks: ['workspace'],
    idea_readings: ['workspace'],
    open_tasks: ['workspace'],
    passed_on: ['workspace'],
    written_tasks: ['workspace'],
  },
};

const exists = (target) => fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined;
const stagedPath = (profile) => `${profile}.import`;

function source() {
  const home = os.homedir();
  return {
    data: path.join(home, 'Library', 'Application Support', 'DROIDEX'),
    history: path.join(home, '.factory', 'droidex'),
  };
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') return false;
  }
  // A number left by a crash may belong to another program by now.
  const { status, stdout } = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], {
    encoding: 'utf8',
  });
  return status !== 0 || stdout.includes('DROIDEX') || stdout.includes('Electron');
}

/** Whether the other app, or work it left finishing in the background, still runs. */
function isRunning({ data }) {
  const pids = [];
  try {
    pids.push(Number(/-(\d+)$/.exec(fs.readlinkSync(path.join(data, 'SingletonLock')))?.[1]));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    const journal = fs.readFileSync(path.join(data, 'live-runtime-v2.json'), 'utf8');
    pids.push(JSON.parse(journal).owner?.pid);
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return pids.some((pid) => Number.isSafeInteger(pid) && pid > 0 && isAlive(pid));
}

function assertQuit(from) {
  if (isRunning(from)) throw new ImportRefusal('Quit DROIDEX first, then import again.');
}

/** A reason the user can act on; its message is shown as it is. */
class ImportRefusal extends Error {}

/** Every file to copy with what would tell that it changed. */
async function fingerprint(files) {
  const seen = [];
  const visit = async (file) => {
    const info = await fsp.lstat(file);
    if (info.isDirectory()) {
      for (const name of (await fsp.readdir(file)).sort()) await visit(path.join(file, name));
    } else if (info.isFile()) seen.push(`${file}\0${info.ino}\0${info.size}\0${info.mtimeMs}`);
  };
  for (const file of files) await visit(file);
  return seen.join('\n');
}

/** The listed entries there are, and a database's journal files with it: they hold its last writes. */
function present(root, names) {
  return names
    .flatMap((name) => (/\.sqlite$/.test(name) ? [name, `${name}-wal`, `${name}-shm`] : [name]))
    .filter((name) => exists(path.join(root, name)));
}

async function clone(root, names, target) {
  await fsp.mkdir(target, { recursive: true, mode: 0o700 });
  if (names.length === 0) return;
  // Clones share their blocks with the original, and keep its dates, which are the chats' dates.
  const files = names.map((name) => path.join(root, name));
  const { code, stderr } = await runFile('/bin/cp', ['-cRp', ...files, target], {
    timeout: 30 * 60_000,
  });
  if (code !== 0) throw new Error(`Copying failed: ${stderr}`);
}

function mover(from, profile) {
  const roots = [
    [from.history, path.join(profile, 'history')],
    [from.data, profile],
  ];
  return (value) => {
    const root = roots.find(([old]) => value === old || value.startsWith(`${old}/`));
    return root ? root[1] + value.slice(root[0].length) : value;
  };
}

function readJson(file) {
  return exists(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}

function withDatabase(file, change) {
  if (!exists(file)) return undefined;
  const db = new DatabaseSync(file);
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = change(db);
    db.exec('COMMIT');
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok')
      throw new ImportRefusal(`DROIDEX's ${path.basename(file)} is damaged and cannot be copied.`);
    return result;
  } finally {
    db.close();
  }
}

function columns(db, table) {
  return db
    .prepare('SELECT name FROM pragma_table_info(?)')
    .all(table)
    .map(({ name }) => name);
}

function moveAddresses(db, tables, move) {
  for (const [table, wanted] of Object.entries(tables)) {
    const names = columns(db, table);
    for (const column of wanted.filter((name) => names.includes(name))) {
      const update = db.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE rowid = ?`);
      for (const { id, value } of db
        .prepare(`SELECT rowid AS id, "${column}" AS value FROM "${table}"`)
        .all()) {
        if (typeof value === 'string' && move(value) !== value) update.run(move(value), id);
      }
    }
  }
}

/**
 * Moves and pauses every Project, both in the shared list and in each Project's own
 * file: a Project that older versions must not write is only in the latter. One in a
 * shape this version does not know is copied as it is, and the app says it cannot read it.
 */
function holdProjects(folder, move) {
  const items = (value) => (Array.isArray(value) ? value : []);
  const hold = (record) => {
    if (typeof record?.cwd !== 'string') return;
    record.cwd = move(record.cwd);
    for (const worker of items(record.tasks).flatMap((task) => items(task?.workers)))
      if (typeof worker?.worktree === 'string') worker.worktree = move(worker.worktree);
    if (record.archivedAt !== undefined) return;
    record.archivedAt = Date.now();
    record.paused = true;
  };
  const read = (file) => {
    try {
      return readJson(file);
    } catch (error) {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    }
  };
  const list = path.join(folder, 'records.json');
  const records = items(read(list));
  records.forEach(hold);
  if (records.length) writeJson(list, records);
  for (const entry of exists(folder) ? fs.readdirSync(folder, { withFileTypes: true }) : []) {
    const file = path.join(folder, entry.name, 'record.json');
    if (!entry.isDirectory() || !exists(file)) continue;
    const saved = read(file);
    if (!saved) continue;
    hold(saved.record ?? saved);
    writeJson(file, saved);
  }
}

/** Points the copy at its own folders and holds everything that would start by itself. */
function prepare(staged, from, profile) {
  const move = mover(from, profile);
  const at = (...parts) => path.join(staged, ...parts);
  for (const [file, tables] of Object.entries(ADDRESSES))
    withDatabase(at(file), (db) => moveAddresses(db, tables, move));
  withDatabase(at('history/session-search.sqlite'), (db) => {
    if (!columns(db, 'session_file_cache').includes('summary_json')) return;
    const update = db.prepare('UPDATE session_file_cache SET summary_json = ? WHERE rowid = ?');
    for (const { id, json } of db
      .prepare('SELECT rowid AS id, summary_json AS json FROM session_file_cache')
      .all()) {
      const value = json && JSON.parse(json);
      if (!value?.summary?.cwd || move(value.summary.cwd) === value.summary.cwd) continue;
      value.summary.cwd = move(value.summary.cwd);
      update.run(JSON.stringify(value), id);
    }
  });

  holdProjects(at('projects'), move);

  const automations = readJson(at('automations.json'));
  const automationsOff = [];
  for (const automation of automations?.automations ?? []) {
    if (automation.workspaceCwd) automation.workspaceCwd = move(automation.workspaceCwd);
    if (automation.enabled === false) continue;
    automation.enabled = false;
    automationsOff.push(automation.title);
  }
  if (automations) writeJson(at('automations.json'), automations);

  // One file a Bot: DROIDEX's own is bot.json, every other is named by its id.
  const bots = at('history/bot');
  let botPaused = false;
  for (const name of exists(bots) ? fs.readdirSync(bots) : []) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(bots, name);
    const saved = readJson(file);
    if (!saved?.bot) continue;
    const { bot } = saved;
    const busy =
      bot.home?.queued?.length > 0 ||
      ['commitments', 'intents', 'watches', 'chatWatches'].some((key) => bot[key]?.length);
    if (bot.paused === false && busy) {
      bot.paused = true;
      botPaused = true;
    }
    if (bot.homeFolder) bot.homeFolder = move(bot.homeFolder);
    if (bot.delegation?.workspaces) bot.delegation.workspaces = bot.delegation.workspaces.map(move);
    if (bot.removedWorkspaces) bot.removedWorkspaces = bot.removedWorkspaces.map(move);
    writeJson(file, saved);
  }

  const autoFixesOff = withDatabase(at('pr-watches.sqlite'), (db) => {
    let off = 0;
    if (!columns(db, 'pr_watches').length) return off;
    const update = db.prepare('UPDATE pr_watches SET watch = ? WHERE pr_url = ?');
    for (const { pr_url: url, watch } of db.prepare('SELECT * FROM pr_watches').all()) {
      const { autoFix, ...rest } = JSON.parse(watch);
      if (!autoFix) continue;
      update.run(JSON.stringify(rest), url);
      off += 1;
    }
    return off;
  });
  // A chat's report still on its way would start a turn in the chat it is for.
  withDatabase(at('history/report-back.sqlite'), (db) => {
    if (columns(db, 'report_inbox').length) db.exec('DELETE FROM report_inbox');
  });
  withDatabase(at('history/needs-you.sqlite'), () => {});
  withDatabase(at('usage.sqlite'), () => {});

  const onboarding = readJson(at('onboarding.json')) ?? { version: 1 };
  // Which app updates itself belongs to the app, not to its data.
  writeJson(at('onboarding.json'), {
    ...onboarding,
    completed: true,
    localAppAutoUpdate: false,
  });
  return { automationsOff, botPaused, autoFixesOff: autoFixesOff ?? 0 };
}

// Only the Mac had an earlier install to import. Elsewhere that history folder
// is the one this app writes itself.
const available = (from, profile) =>
  process.platform === 'darwin' &&
  profile !== from.data &&
  exists(path.join(from.history, 'session-index.sqlite'));

/** Whether anything was done in this app already, which an import sets aside. */
function hasOwnWork(profile) {
  if (exists(path.join(profile, 'projects', 'records.json'))) return true;
  const index = path.join(profile, 'history', 'session-index.sqlite');
  if (!exists(index)) return false;
  const db = new DatabaseSync(index, { readOnly: true });
  try {
    return db.prepare('SELECT 1 FROM app_sessions LIMIT 1').get() !== undefined;
  } finally {
    db.close();
  }
}

function status(profile) {
  const from = source();
  if (!available(from, profile)) return { available: false };
  return {
    available: true,
    running: isRunning(from),
    replaces: hasOwnWork(profile),
  };
}

/** Leaves a checked copy beside the profile for the next start to swap in. */
async function stage(profile) {
  const from = source();
  if (!available(from, profile)) throw new ImportRefusal('There is no DROIDEX data to import.');
  assertQuit(from);
  const staged = stagedPath(profile);
  await fsp.rm(staged, { recursive: true, force: true });
  try {
    const data = present(from.data, DATA);
    const history = present(from.history, HISTORY);
    const files = [
      ...data.map((name) => path.join(from.data, name)),
      ...history.map((name) => path.join(from.history, name)),
    ];
    const before = await fingerprint(files);
    await clone(from.data, data, staged);
    await clone(from.history, history, path.join(staged, 'history'));
    assertQuit(from);
    if ((await fingerprint(files)) !== before)
      throw new ImportRefusal('DROIDEX changed its data during the import. Quit it and try again.');
    const held = prepare(staged, from, profile);
    const signIns = Object.keys(SIGN_INS)
      .filter((name) => exists(path.join(from.data, name)))
      .map((name) => SIGN_INS[name]);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const ready = {
      result: { ...held, signIns },
      replaced: hasOwnWork(profile),
      previous: `${profile}.before-import-${stamp}`,
    };
    // Written last and whole: a copy without it is never used.
    const file = path.join(staged, READY);
    const handle = await fsp.open(`${file}.tmp`, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(ready));
    await handle.sync();
    await handle.close();
    await fsp.rename(`${file}.tmp`, file);
  } catch (error) {
    await fsp.rm(staged, { recursive: true, force: true });
    throw error;
  }
}

/** Claude Code files a conversation under the folder it ran in, so those DROIDEX gave it move too. */
function carryClaudeChats(from, profile) {
  const root = path.join(
    process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
    'projects',
  );
  const key = (folder) => path.join(root, folder.replace(/[^a-zA-Z0-9]/g, '-'));
  const homes = path.join(profile, 'bot', 'home');
  const botHomes = exists(homes) ? fs.readdirSync(homes).map((name) => `bot/home/${name}`) : [];
  for (const folder of ['chats', 'bot/home', ...botHomes]) {
    const old = key(path.join(from.data, folder));
    if (exists(old)) spawnSync('/bin/cp', ['-cRpn', `${old}/.`, key(path.join(profile, folder))]);
  }
}

/** Runs before anything opens the profile. A crash at any point is picked up by the next start. */
function finish(profile) {
  const staged = stagedPath(profile);
  if (exists(path.join(staged, READY))) {
    const { previous } = readJson(path.join(staged, READY));
    if (exists(previous))
      fs.rmSync(profile, { recursive: true, force: true }); // Made empty by this start.
    else fs.renameSync(profile, previous);
    try {
      fs.renameSync(staged, profile);
    } catch (error) {
      fs.renameSync(previous, profile);
      throw error;
    }
  }
  const ready = readJson(path.join(profile, READY));
  if (!ready) return;
  const { result, replaced, previous } = ready;
  carryClaudeChats(source(), profile);
  writeJson(path.join(profile, RESULT), { ...result, ...(replaced && { previous }) });
  fs.rmSync(path.join(profile, READY));
}

// On ipcMain rather than desktopIpc, so a paired Remote browser can neither start nor read it.
function registerProfileImportIpc({ ipcMain, assertRenderer, profile, restart, logError }) {
  // This process alone owns the profile now, so a copy found here was cut off.
  void fsp
    .rm(stagedPath(profile), { recursive: true, force: true })
    .catch((error) => logError('could not remove an unfinished import', error));
  let running = null;
  const handle = (channel, run) =>
    ipcMain.handle(channel, (event) => {
      assertRenderer(event);
      return run();
    });
  handle('profile-import-status', () => status(profile));
  handle('profile-import-start', async () => {
    try {
      await (running ??= stage(profile).finally(() => (running = null)));
    } catch (error) {
      if (error instanceof ImportRefusal) return { error: error.message };
      logError('import failed', error);
      return { error: 'The import did not finish. Nothing was changed, so you can try again.' };
    }
    await restart();
    return {};
  });
  handle('profile-import-result', () => readJson(path.join(profile, RESULT)) ?? null);
  handle('profile-import-seen', () => fsp.rm(path.join(profile, RESULT), { force: true }));
}

module.exports = { finish, registerProfileImportIpc, stage, status };
