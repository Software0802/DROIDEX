const assert = require('node:assert/strict');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { app, BrowserWindow, safeStorage, dialog } = require('electron');

assert(process.env.HOME.includes('/node_modules/.cache/cross-pc-probe/run-'));
assert.equal(process.env.DROIDEX_USER_DATA_DIR, join(process.env.HOME, 'profile'));
assert(app.commandLine.hasSwitch('use-mock-keychain'));
if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
app.setPath('home', process.env.HOME);
const appData = join(process.env.HOME, 'app-data');
mkdirSync(appData, { recursive: true });
app.setPath('appData', appData);
for (const method of ['show', 'showInactive', 'focus', 'restore']) {
  BrowserWindow.prototype[method] = () => {};
}
app.on('browser-window-created', (_, window) => {
  window.on('show', () => app.exit(5));
});
safeStorage.isEncryptionAvailable = () => false;
for (const method of [
  'encryptString',
  'decryptString',
  'encryptStringAsync',
  'decryptStringAsync',
]) {
  safeStorage[method] = () => {
    throw Error('Keychain access is disabled in this probe');
  };
}
for (const method of ['showErrorBox', 'showMessageBox', 'showMessageBoxSync']) {
  dialog[method] = () => {
    throw Error('Unexpected desktop dialog in hidden probe');
  };
}
require('../../electron/main.cjs');
