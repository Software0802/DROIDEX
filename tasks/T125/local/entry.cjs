// Local, hidden instance of the unpackaged app for developing the walkthrough.
const path = require('node:path');
const { app, BrowserWindow, Notification, dialog } = require('electron');
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('remote-debugging-port', '4130');
app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
app.setActivationPolicy?.('accessory');
for (const name of ['show', 'showInactive', 'focus', 'moveTop', 'maximize', 'restore'])
  BrowserWindow.prototype[name] = function () {};
app.focus = () => {};
Notification.prototype.show = function () {};
dialog.showMessageBox = async (...args) => {
  console.log('[dialog]', JSON.stringify(args.at(-1)?.message));
  return { response: Number(process.env.T125_DIALOG_ANSWER || 0) };
};
dialog.showErrorBox = (...args) => console.log('[errorbox]', ...args);
require(path.join(__dirname, '../../../electron/main.cjs'));
