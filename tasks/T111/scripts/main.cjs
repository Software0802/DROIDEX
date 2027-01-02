const { app, BrowserWindow } = require('electron'); const fs = require('node:fs'); const path = require('node:path');
app.setActivationPolicy('prohibited'); app.setPath('userData', path.join(__dirname, 'data')); app.commandLine.appendSwitch('use-mock-keychain'); app.commandLine.appendSwitch('remote-debugging-port', '4105'); app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
const native = require('./textinput.node');
app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: 1440, height: 900, paintWhenInitiallyHidden: true, webPreferences: { backgroundThrottling: false, offscreen: false } });
  global.ime = (op, text = '') => native(win.getNativeWindowHandle(), op, text); global.win = win;
  win.loadURL('about:blank'); require('node:http').createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { const { op, text } = JSON.parse(b); let out; try { out = op === 'quit' ? app.quit() : op === 'visible' ? String(win.isVisible()) : global.ime(op, text); } catch (e) { out = 'ERR ' + e.message; } r.end(String(out)); }); }).listen(4106, '127.0.0.1');
});
