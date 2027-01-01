const assert = require('node:assert/strict');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

const directory = process.env.DROIDEX_SECURE_PROBE_HOME;
assert(directory?.includes('/node_modules/.cache/cross-pc-probe/electron-'));
assert(app.commandLine.hasSwitch('use-mock-keychain'));
app.setActivationPolicy('prohibited');
app.setPath('home', directory);
app.setPath('appData', directory);
app.setPath('userData', join(directory, 'profile'));
app.whenReady().then(
  async () => {
    const { createClient } = await import(
      pathToFileURL(process.env.DROIDEX_SECURE_PROBE_BUNDLE).href
    );
    const clients = new Map();
    const window = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    window.on('show', () => app.exit(5));
    globalThis.transportProbe = {
      processType: process.type,
      hidden: !window.isVisible(),
      make(name, url, pin, retry) {
        const peer = createClient(url, pin, retry);
        clients.set(name, peer);
        peer.connect();
      },
      call(name, method, args) {
        return clients.get(name)[method](...args);
      },
      async rendererContext(url) {
        await window.loadURL(url);
        return window.webContents.executeJavaScript(
          '({ secure: isSecureContext, subtle: Boolean(crypto.subtle), randomUuid: typeof crypto.randomUUID })',
        );
      },
    };
    await window.loadURL('data:text/html,<title>Isolated cross-PC transport probe</title>');
    app.on('before-quit', () => {
      for (const client of clients.values()) client.close();
    });
  },
  () => app.exit(2),
);
