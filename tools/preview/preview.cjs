'use strict';
// Entry of the DROIDEX Dev build. It keeps the user's HOME, so every CLI finds its own
// sessions and sign-ins, and keeps DROIDEX's own data in one fixed folder of its own.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const NAME = 'DROIDEX Dev';

function configure() {
  if (app.getName() !== NAME || app.commandLine.hasSwitch('user-data-dir'))
    throw new Error('Unexpected configuration');
  // macOS appData can ignore HOME, so the test copy's folder comes from HOME too.
  const support = path.join(process.env.HOME, 'Library', 'Application Support');
  const data = path.join(support, NAME);
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  // A link here could lead into another DROIDEX's data.
  if (!fs.lstatSync(data).isDirectory()) throw new Error('Unexpected link');
  for (const key of Object.keys(process.env))
    if (/^(DROIDEX_|BRIDGE_)/.test(key)) delete process.env[key];
  process.env.DROIDEX_USER_DATA_DIR = data;
  process.env.DROIDEX_PROFILE_CHANNEL = 'dev';
  process.env.DROIDEX_DISABLE_USAGE_ANALYTICS = '1';
  for (const [key, dir] of Object.entries({
    appData: support,
    userData: data,
    sessionData: data,
    logs: path.join(data, 'Logs'),
    crashDumps: path.join(data, 'Crashpad'),
  })) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    app.setPath(key, dir);
  }
  // Nothing updates by itself until the user turns it on.
  const settings = path.join(data, 'onboarding.json');
  if (!fs.existsSync(settings))
    fs.writeFileSync(
      settings,
      JSON.stringify({
        version: 1,
        completed: false,
        cliAutoUpdate: false,
        harnessCliAutoUpdate: false,
        localAppAutoUpdate: false,
      }),
      { mode: 0o600 },
    );
}

try {
  configure();
} catch (error) {
  console.error('DROIDEX Dev refused startup.', error.message);
  app.exit(1);
  return;
}
require('./electron/main.cjs');
