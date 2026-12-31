'use strict';
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

function checkPath(dir) {
  if (
    !path.isAbsolute(dir) ||
    dir
      .split('/')
      .some(
        (part) =>
          part === '..' ||
          /^(?:\.droidex|\.factory|DROIDEX)$/i.test(part) ||
          (/^DROIDEX Preview/i.test(part) && part !== 'DROIDEX Preview 4'),
      )
  )
    throw new Error('Unsafe Preview directory');
}

function profile() {
  // macOS appData can ignore HOME. Check both the requested path and the
  // existing ancestors before creating anything through a symlink.
  const dir =
    process.env.DROIDEX_USER_DATA_DIR ??
    path.join(process.env.HOME, 'Library', 'Application Support', app.getName(), 'Profile');
  checkPath(dir);
  let parent = dir;
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  checkPath(fs.realpathSync.native(parent));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const data = fs.realpathSync.native(dir);
  checkPath(data);
  const marker = path.join(data, '.droidex-preview-4');
  if (fs.readdirSync(data).length === 0) fs.mkdirSync(marker, { mode: 0o700 });
  if (!fs.lstatSync(marker).isDirectory()) throw new Error('Unrecognized Preview directory');
  return data;
}

function configure() {
  if (app.getName() !== 'DROIDEX Preview 4' || app.commandLine.hasSwitch('user-data-dir')) {
    throw new Error('Unexpected Preview configuration');
  }
  const data = profile();
  const home = path.join(data, 'Home');
  const bins = path.join(process.env.HOME, '.local', 'bin');
  for (const key of Object.keys(process.env)) {
    if (
      /^(DROIDEX_|DROID_|COPILOT_|GROK_|FACTORY_|CLAUDE_|CODEX_|AGY_|ANTIGRAVITY_|XDG_|GH_|GITHUB_|ANTHROPIC_|OPENAI_|GEMINI_|GOOGLE_|BRIDGE_|SSH_|ZDOTDIR$)/.test(
        key,
      )
    )
      delete process.env[key];
  }
  Object.assign(process.env, {
    HOME: home,
    CFFIXED_USER_HOME: home,
    PATH: [
      bins,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
    ].join(':'),
    DROIDEX_USER_DATA_DIR: data,
    DROIDEX_DISABLE_USAGE_ANALYTICS: '1',
  });
  const paths = {
    home,
    appData: path.join(home, 'Library', 'Application Support'),
    userData: data,
    sessionData: data,
    logs: path.join(data, 'Logs'),
    crashDumps: path.join(data, 'Crashpad'),
  };
  for (const [key, dir] of Object.entries(paths)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.realpathSync.native(dir) !== dir) throw new Error('Unexpected Preview link');
    app.setPath(key, dir);
  }
  process.chdir(home);
  try {
    fs.writeFileSync(
      path.join(data, 'onboarding.json'),
      JSON.stringify({
        version: 1,
        completed: false,
        cliAutoUpdate: false,
        harnessCliAutoUpdate: false,
        localAppAutoUpdate: false,
      }),
      { flag: 'wx', mode: 0o600 },
    );
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

try {
  configure();
} catch {
  console.error('Preview refused startup. Use a fresh, absolute Preview profile directory.');
  app.exit(1);
  return;
}
require('./electron/main.cjs');
