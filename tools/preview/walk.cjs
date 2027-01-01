'use strict';
// Test copy only: lets Playwright drive the hidden window over a local debugging
// port, and keeps every system panel, notification and Keychain call off the Mac.
const { app, clipboard, dialog, safeStorage, shell, BrowserWindow, Notification } =
  require('electron');
const fs = require('node:fs');
const path = require('node:path');

module.exports = (dir) => {
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  const log = (call, detail) =>
    fs.appendFileSync(
      path.join(dir, 'native.jsonl'),
      JSON.stringify({ at: Date.now(), call, detail }) + '\n',
    );
  // dialogs.json holds the next answer for each system panel.
  const answer = (name, fallback) => async (...args) => {
    log(name, args.at(-1));
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, 'dialogs.json'), 'utf8'))[name] ?? fallback;
    } catch {
      return fallback;
    }
  };
  dialog.showOpenDialog = answer('showOpenDialog', { canceled: true, filePaths: [] });
  dialog.showSaveDialog = answer('showSaveDialog', { canceled: true });
  dialog.showMessageBox = answer('showMessageBox', { response: 0 });
  shell.openExternal = answer('openExternal');
  shell.openPath = answer('openPath', '');
  shell.showItemInFolder = (target) => log('showItemInFolder', target);
  shell.beep = () => {};
  clipboard.writeText = (text) => log('clipboard', text);
  Notification.prototype.show = function () {
    log('notification', { title: this.title, body: this.body });
  };
  // Reversible stand-in for the Keychain, so real reads are counted.
  safeStorage.isEncryptionAvailable = () => true;
  safeStorage.encryptString = (text) => {
    log('encrypt');
    return Buffer.from('walk:' + Buffer.from(text).toString('base64'));
  };
  safeStorage.decryptString = (bytes) => {
    log('decrypt', new Error().stack.split('\n')[2]?.trim());
    return Buffer.from(bytes.toString().slice(5), 'base64').toString();
  };
  app.on('browser-window-created', (_, win) => win.webContents.setBackgroundThrottling(false));
  // main.cjs refuses a debugging port in every packaged build, this one included.
  // This copy never leaves the test folder, so it opens one after that check. The walk
  // file can name the port, so several copies can run side by side.
  return () => {
    app.commandLine.appendSwitch(
      'remote-debugging-port',
      fs.readFileSync(path.join(dir, 'walk'), 'utf8').trim() || '4140',
    );
    app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
  };
};
