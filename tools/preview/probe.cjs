'use strict';
const { app, dialog, safeStorage, BrowserWindow, utilityProcess } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const tmp = process.env.HOME;
if (!tmp?.startsWith('/private/tmp/droidex-preview-test-')) process.exit(3);
app.setActivationPolicy('prohibited');
for (const flag of ['use-mock-keychain', 'no-sandbox']) assert(app.commandLine.hasSwitch(flag));
app.commandLine.appendSwitch('disable-background-networking');
const product = 'DROIDEX Preview 3';
const expected =
  process.env.DROIDEX_USER_DATA_DIR ??
  path.join(tmp, 'Library', 'Application Support', product, 'Profile');
const checkName = (stage) => {
  assert.equal(app.getName(), product);
  console.log(stage, app.getName());
};
checkName('entry');
const setName = app.setName.bind(app);
app.setName = (name) => {
  assert.equal(name, product);
  setName(name);
  checkName('setName');
};
const fork = utilityProcess.fork.bind(utilityProcess);
utilityProcess.fork = (entry, args, options) => {
  const { env } = options;
  assert.equal(env.HOME, path.join(expected, 'Home'));
  assert.equal(env.DROIDEX_USER_DATA_DIR, expected);
  assert.equal(env.DROIDEX_HISTORY_DIR, path.join(expected, 'history'));
  console.log('history', env.DROIDEX_HISTORY_DIR);
  return fork(entry, args, options);
};
for (const name of ['show', 'showInactive', 'focus', 'restore'])
  BrowserWindow.prototype[name] = () => {};
for (const name of ['showErrorBox', 'showMessageBoxSync', 'showMessageBox'])
  dialog[name] = () => {
    throw Error('unexpected dialog');
  };
safeStorage.isEncryptionAvailable = () => false;
for (const name of ['encryptString', 'decryptString'])
  safeStorage[name] = () => {
    throw Error('unexpected safeStorage call');
  };
for (const event of ['uncaughtException', 'unhandledRejection'])
  process.on(event, (error) => {
    console.error('FAIL', error);
    app.exit(2);
  });
setTimeout(() => {
  console.error('Timeout');
  app.exit(2);
}, 60000);
for (const event of ['ready', 'before-quit', 'will-quit', 'quit'])
  app.on(event, () => checkName(event));
app.on('browser-window-created', (_, win) => {
  for (const name of ['show', 'showInactive', 'focus', 'restore']) win[name] = () => {};
  win.on('show', () => app.exit(4));
  win.webContents.once('did-finish-load', async () => {
    const result = await win.webContents.executeJavaScript(`(async()=>{
      const api=window.droidex;
      for (let i=0;i<100;i++) {
        if ((await api.sidecarStatus()).bridgeResponsive) break;
        await new Promise(r=>setTimeout(r,320));
      }
      return [(await api.sidecarStatus()).lifecycle,(await api.getOnboarding()).appAutoUpdate,document.title];
    })()`);
    console.log('hidden', !win.isVisible(), JSON.stringify(result));
    assert.deepEqual(result, ['healthy', false, product]);
    assert(!win.isVisible());
    checkName('loaded');
    app.quit();
  });
});
require('./preview.cjs');
checkName('main');
for (const [name, subdir] of Object.entries({
  home: 'Home',
  userData: '',
  sessionData: '',
  logs: 'Logs',
  crashDumps: 'Crashpad',
  appData: 'Home/Library/Application Support',
})) {
  console.log(name, app.getPath(name));
  assert.equal(app.getPath(name), path.join(expected, subdir));
}
assert.equal(process.env.HOME, path.join(expected, 'Home'));
assert.equal(process.env.CFFIXED_USER_HOME, process.env.HOME);
process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const settings = JSON.parse(fs.readFileSync(path.join(expected, 'onboarding.json')));
for (const key of ['appAutoUpdate', 'cliAutoUpdate', 'harnessCliAutoUpdate'])
  assert.equal(settings[key], false);
