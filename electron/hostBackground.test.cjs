const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  PREFERENCE_FILENAME,
  createHostBackground,
  loadHostBackgroundPreferences,
  parseHostBackgroundPreferences,
  preferenceFilePath,
} = require('./hostBackground.cjs');
const { createWindowsTray } = require('./windowsTray.cjs');
const { installAppQuit } = require('./appQuit.cjs');

const settle = () => new Promise((resolve) => setImmediate(resolve));

function createFakeTrayClass() {
  const instances = [];
  class FakeTray extends EventEmitter {
    constructor(image) {
      super();
      this.image = image;
      this.toolTip = '';
      this.menu = null;
      this.destroyed = false;
      instances.push(this);
    }
    setToolTip(text) {
      this.toolTip = text;
    }
    setContextMenu(menu) {
      this.menu = menu;
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
  }
  const Menu = {
    buildFromTemplate: (template) => ({ template }),
  };
  const nativeImage = {
    createFromPath: (iconPath) => ({
      iconPath,
      isEmpty: () => false,
      resize: (size) => ({ iconPath, size }),
    }),
  };
  return { FakeTray, Menu, nativeImage, instances };
}

function createFakeWindow() {
  let visible = true;
  let destroyed = false;
  let focusCount = 0;
  let hideCount = 0;
  return {
    isVisible: () => visible && !destroyed,
    isDestroyed: () => destroyed,
    hide() {
      hideCount += 1;
      visible = false;
    },
    show() {
      visible = true;
    },
    focus() {
      focusCount += 1;
    },
    destroy() {
      destroyed = true;
      visible = false;
    },
    stats: () => ({ visible, destroyed, focusCount, hideCount }),
  };
}

test('windowsTray creates icon with Open/Quit menu, restores on click/double-click/menu, and destroys cleanly', () => {
  const { FakeTray, Menu, nativeImage, instances } = createFakeTrayClass();
  let opened = 0;
  let quitCalls = 0;
  const controller = createWindowsTray({
    appName: 'DROIDEX',
    iconPath: '/assets/icon.png',
    Tray: FakeTray,
    Menu,
    nativeImage,
    openWindow: () => {
      opened += 1;
    },
    quit: () => {
      quitCalls += 1;
    },
  });

  assert.equal(controller.hasIcon(), false);
  assert.equal(controller.ensureIcon(), true);
  assert.equal(controller.ensureIcon(), true);
  assert.equal(instances.length, 1);
  assert.equal(controller.hasIcon(), true);
  assert.equal(instances[0].toolTip, 'DROIDEX');

  const menuLabels = instances[0].menu.template.map((item) => item.label ?? item.type);
  assert.deepEqual(menuLabels, ['Open DROIDEX', 'separator', 'Quit DROIDEX']);

  instances[0].emit('click');
  instances[0].emit('double-click');
  instances[0].menu.template[0].click();
  assert.equal(opened, 3);

  instances[0].menu.template[2].click();
  assert.equal(quitCalls, 1);

  controller.destroy();
  assert.equal(controller.hasIcon(), false);
  assert.equal(instances[0].destroyed, true);
  controller.destroy(); // idempotent
});

test('closing main window stays in tray when Computer Remote or tray residency is on, and exits normally when both are off', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-tray-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const { FakeTray, Menu, nativeImage, instances } = createFakeTrayClass();
  const powerMonitor = new EventEmitter();
  const win = createFakeWindow();
  let remoteEnabled = false;
  let openCalls = 0;
  let quitCalls = 0;

  const tray = createWindowsTray({
    appName: 'DROIDEX',
    iconPath: '/assets/icon.png',
    Tray: FakeTray,
    Menu,
    nativeImage,
    openWindow: () => {
      openCalls += 1;
      win.show();
      win.focus();
    },
    quit: () => {
      quitCalls += 1;
    },
  });

  const bg = createHostBackground({
    app: { isPackaged: false, getPath: () => '/app/DROIDEX.exe' },
    powerMonitor,
    platform: 'win32',
    userDataPath: dir,
    isIsolatedProfile: true,
    tray,
    isComputerRemoteEnabled: () => remoteEnabled,
    isMainWindowVisible: () => win.isVisible(),
  });
  t.after(() => bg.dispose());
  await bg.initialize();

  // Default: both Computer Remote and keepInTrayOnClose are off -> window close is NOT prevented.
  assert.equal(bg.shouldStayInTray(), false);
  assert.equal(bg.hasTrayIcon(), false);
  let prevented = false;
  assert.equal(bg.handleWindowClose({ preventDefault: () => (prevented = true) }, win), false);
  assert.equal(prevented, false);
  assert.equal(win.isVisible(), true);

  // Enable Computer Remote -> tray appears; closing window hides into tray instead of closing!
  remoteEnabled = true;
  bg.syncTray();
  assert.equal(bg.shouldStayInTray(), true);
  assert.equal(bg.hasTrayIcon(), true);
  assert.equal(bg.snapshot().stayInTrayActive, true);

  prevented = false;
  assert.equal(bg.handleWindowClose({ preventDefault: () => (prevented = true) }, win), true);
  assert.equal(prevented, true);
  assert.equal(win.isVisible(), false);

  // If Computer Remote is disabled while window is still hidden, keep the tray icon so the user is never stranded!
  remoteEnabled = false;
  bg.syncTray();
  assert.equal(bg.hasTrayIcon(), true);

  // Clicking the tray restores the window, and once visible again, the tray icon cleans up.
  instances[0].emit('click');
  assert.equal(openCalls, 1);
  assert.equal(win.isVisible(), true);
  bg.syncTray();
  assert.equal(bg.hasTrayIcon(), false);

  // Explicitly enabling keepInTrayOnClose works even when Computer Remote is off.
  await bg.updateSettings({ keepInTrayOnClose: true });
  assert.equal(bg.shouldStayInTray(), true);
  assert.equal(bg.hasTrayIcon(), true);
  prevented = false;
  assert.equal(bg.handleWindowClose({ preventDefault: () => (prevented = true) }, win), true);
  assert.equal(prevented, true);
  assert.equal(win.isVisible(), false);

  // Tray quit triggers quit callback.
  instances.at(-1).menu.template[2].click();
  assert.equal(quitCalls, 1);
});

test('lock-screen keeps service online; suspend, session-end, and explicit quit send distinct offline reasons and clean up listeners', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-power-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const { FakeTray, Menu, nativeImage } = createFakeTrayClass();
  const powerMonitor = new EventEmitter();
  const offlineReasons = [];
  let onlineCalls = 0;
  let sessionEndCalls = 0;

  const tray = createWindowsTray({
    appName: 'DROIDEX',
    iconPath: '/assets/icon.png',
    Tray: FakeTray,
    Menu,
    nativeImage,
    openWindow: () => {},
    quit: () => {},
  });

  const bg = createHostBackground({
    app: { isPackaged: false },
    powerMonitor,
    platform: 'win32',
    userDataPath: dir,
    isIsolatedProfile: true,
    tray,
    isComputerRemoteEnabled: () => true,
    onNotifyOffline: async (reason) => {
      offlineReasons.push(reason);
    },
    onNotifyOnline: async () => {
      onlineCalls += 1;
    },
    onSessionEnd: () => {
      sessionEndCalls += 1;
    },
  });
  await bg.initialize();

  // Lock screen MUST NOT send any offline reason or drop tray/service.
  powerMonitor.emit('lock-screen');
  await settle();
  assert.equal(bg.snapshot().screenLocked, true);
  assert.deepEqual(offlineReasons, []);
  assert.equal(bg.snapshot().lastOfflineReason, null);
  assert.equal(bg.hasTrayIcon(), true);

  powerMonitor.emit('unlock-screen');
  await settle();
  assert.equal(bg.snapshot().screenLocked, false);
  assert.deepEqual(offlineReasons, []);

  // Sleep sends 'sleeping'; resume clears it and invokes onNotifyOnline.
  powerMonitor.emit('suspend');
  await settle();
  assert.deepEqual(offlineReasons, ['sleeping']);
  assert.equal(bg.snapshot().lastOfflineReason, 'sleeping');

  powerMonitor.emit('resume');
  await settle();
  assert.equal(onlineCalls, 1);
  assert.equal(bg.snapshot().lastOfflineReason, null);

  // query-session-end + session-end sends 'signed_out' ONCE and triggers onSessionEnd.
  powerMonitor.emit('query-session-end');
  await settle();
  assert.deepEqual(offlineReasons, ['sleeping', 'signed_out']);
  assert.equal(bg.isSessionEnding(), false);

  powerMonitor.emit('session-end');
  await settle();
  assert.equal(bg.isSessionEnding(), true);
  assert.equal(sessionEndCalls, 1);
  // Ensuing prepareForQuit() MUST NOT overwrite 'signed_out' with 'app_exited'.
  assert.equal(await bg.prepareForQuit(), 'signed_out');
  assert.deepEqual(offlineReasons, ['sleeping', 'signed_out']);

  // Dispose removes every powerMonitor listener and destroys the tray icon.
  bg.dispose();
  assert.equal(bg.hasTrayIcon(), false);
  for (const event of [
    'lock-screen',
    'unlock-screen',
    'suspend',
    'resume',
    'query-session-end',
    'session-end',
  ]) {
    assert.equal(powerMonitor.listenerCount(event), 0, `leaked listener for ${event}`);
  }
});

test('explicit quit broadcasts app_exited before stopping sidecar, while cancelled quit stays online and reopens window', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-quit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const { FakeTray, Menu, nativeImage } = createFakeTrayClass();
  const powerMonitor = new EventEmitter();
  const app = new EventEmitter();
  app.getName = () => 'DROIDEX';
  const order = [];
  let dialogAnswer = 0; // Cancel first
  let mainWindow = createFakeWindow();
  mainWindow.hide(); // Hidden in tray!

  app.quit = () => {
    let prevented = false;
    app.emit('before-quit', { preventDefault: () => (prevented = true) });
    if (!prevented) order.push('app-exited');
  };

  let sidecarAlive = true;
  let sidecarSpawns = 1;
  const sidecar = {
    isStopping: () => false,
    snapshot: () => ({
      lifecycle: sidecarAlive ? 'healthy' : 'stopped',
      processAlive: sidecarAlive,
    }),
    workLeft: async () => ({ working: 1, wakesDue: 0 }),
    stop: async () => {
      order.push('sidecar-stop');
      sidecarAlive = false;
    },
  };

  const tray = createWindowsTray({
    appName: 'DROIDEX',
    iconPath: '/assets/icon.png',
    Tray: FakeTray,
    Menu,
    nativeImage,
    openWindow: () => {
      order.push('tray-open');
      mainWindow.show();
    },
    quit: () => app.quit(),
  });

  const bg = createHostBackground({
    app,
    powerMonitor,
    platform: 'win32',
    userDataPath: dir,
    isIsolatedProfile: true,
    tray,
    isComputerRemoteEnabled: () => true,
    isExiting: () => appQuit.isExiting(),
    isMainWindowVisible: () => mainWindow.isVisible(),
    onNotifyOffline: async (reason) => {
      order.push(`offline:${reason}`);
    },
  });

  const appQuit = installAppQuit({
    app,
    dialog: {
      showMessageBox: async () => ({ response: dialogAnswer }),
    },
    platform: 'win32',
    sidecar,
    getMainWindow: () => mainWindow,
    openMainWindow: async () => {
      order.push('open-window');
      mainWindow.show();
    },
    keepsSidecarWithoutWindows: () => true,
    hasTrayIcon: () => bg.hasTrayIcon(),
    isRestartConfirmed: () => false,
    isForcedQuit: () => bg.isSessionEnding(),
    needsAsyncQuit: () => true,
    prepareQuit: async () => {
      await bg.prepareForQuit();
      order.push('computer-remote-close');
      bg.dispose();
    },
    hideWindows: () => {
      order.push('hide-windows');
      mainWindow.hide();
    },
    saveDocuments: async () => [],
    closeSimulators: async () => {},
    closeServices: () => {
      order.push('close-services');
    },
    logError: () => {},
  });

  await bg.initialize();

  // Attempt quit while an agent is working and user clicks Cancel -> NO offline broadcast, window restored!
  app.quit();
  await settle();
  assert.deepEqual(order, ['open-window']);
  assert.equal(mainWindow.isVisible(), true);
  assert.equal(sidecarAlive, true);
  assert.equal(sidecarSpawns, 1);
  assert.equal(bg.hasTrayIcon(), true);

  // Confirm quit -> broadcasts app_exited BEFORE stopping sidecar, disposes tray, then exits cleanly!
  order.length = 0;
  dialogAnswer = 1;
  app.quit();
  await settle();
  assert.deepEqual(order, [
    'hide-windows',
    'offline:app_exited',
    'computer-remote-close',
    'sidecar-stop',
    'close-services',
    'sidecar-stop',
    'app-exited',
  ]);
  assert.equal(bg.hasTrayIcon(), false);
  assert.equal(sidecarAlive, false);
});

test('Windows session-end skips interactive quit dialogs and sends signed_out without overwriting with app_exited', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-session-end-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const { FakeTray, Menu, nativeImage } = createFakeTrayClass();
  const powerMonitor = new EventEmitter();
  const app = new EventEmitter();
  app.getName = () => 'DROIDEX';
  const offlineReasons = [];
  let dialogShown = 0;
  let exited = false;
  let sidecarAlive = true;

  app.quit = () => {
    let prevented = false;
    app.emit('before-quit', { preventDefault: () => (prevented = true) });
    if (!prevented) exited = true;
  };

  const sidecar = {
    isStopping: () => false,
    snapshot: () => ({
      lifecycle: sidecarAlive ? 'healthy' : 'stopped',
      processAlive: sidecarAlive,
    }),
    workLeft: async () => ({ working: 2, wakesDue: 0 }),
    stop: async () => {
      sidecarAlive = false;
    },
  };

  const tray = createWindowsTray({
    appName: 'DROIDEX',
    iconPath: '/assets/icon.png',
    Tray: FakeTray,
    Menu,
    nativeImage,
    openWindow: () => {},
    quit: () => app.quit(),
  });

  const bg = createHostBackground({
    app,
    powerMonitor,
    platform: 'win32',
    userDataPath: dir,
    isIsolatedProfile: true,
    tray,
    isComputerRemoteEnabled: () => true,
    isExiting: () => appQuit.isExiting(),
    onNotifyOffline: async (reason) => {
      offlineReasons.push(reason);
    },
    onSessionEnd: () => app.quit(),
  });

  const appQuit = installAppQuit({
    app,
    dialog: {
      showMessageBox: async () => {
        dialogShown += 1;
        return { response: 0 };
      },
    },
    platform: 'win32',
    sidecar,
    getMainWindow: () => createFakeWindow(),
    openMainWindow: async () => {},
    keepsSidecarWithoutWindows: () => true,
    hasTrayIcon: () => bg.hasTrayIcon(),
    isRestartConfirmed: () => false,
    isForcedQuit: () => bg.isSessionEnding(),
    needsAsyncQuit: () => true,
    prepareQuit: async () => {
      await bg.prepareForQuit();
      bg.dispose();
    },
    hideWindows: () => {},
    saveDocuments: async () => [],
    closeSimulators: async () => {},
    closeServices: () => {},
    logError: () => {},
  });

  await bg.initialize();
  powerMonitor.emit('session-end');
  await settle();
  await settle();
  assert.equal(dialogShown, 0, 'OS session-end must not block on confirmation dialogs');
  assert.equal(exited, true);
  assert.equal(sidecarAlive, false);
  assert.equal(bg.hasTrayIcon(), false);
  assert.deepEqual(offlineReasons, ['signed_out']);
});

test('launchAtLogin defaults to false, never touches host OS in dev/isolated mode, applies setLoginItemSettings in packaged mode, and survives upgrades', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-login-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // 1. Fresh isolated / dev instance -> default false, NEVER calls app.setLoginItemSettings.
  const devLoginCalls = [];
  const devBg = createHostBackground({
    app: {
      isPackaged: false,
      getPath: () => 'C:\\Users\\test\\AppData\\Local\\Programs\\DROIDEX\\DROIDEX.exe',
      setLoginItemSettings: (settings) => devLoginCalls.push(settings),
    },
    powerMonitor: new EventEmitter(),
    platform: 'win32',
    userDataPath: dir,
    isIsolatedProfile: true,
  });
  t.after(() => devBg.dispose());

  const initial = await devBg.initialize();
  assert.equal(initial.launchAtLogin, false);
  assert.equal(initial.keepInTrayOnClose, false);
  assert.equal(initial.launchAtLoginSupported, false);
  assert.deepEqual(devLoginCalls, []);

  // Even after enabling in isolated dev mode, preference persists to disk WITHOUT calling host OS API.
  const updatedDev = await devBg.updateSettings({ launchAtLogin: true, keepInTrayOnClose: true });
  assert.equal(updatedDev.launchAtLogin, true);
  assert.equal(updatedDev.keepInTrayOnClose, true);
  assert.deepEqual(devLoginCalls, []);
  const rawSaved = JSON.parse(await fs.readFile(path.join(dir, PREFERENCE_FILENAME), 'utf8'));
  assert.deepEqual(rawSaved, { version: 1, launchAtLogin: true, keepInTrayOnClose: true });
  devBg.dispose();

  // 2. Simulate upgrade to a packaged build at a new binary path -> preserves settings AND re-applies login item!
  const packagedCallsV1 = [];
  const packagedV1 = createHostBackground({
    app: {
      isPackaged: true,
      getVersion: () => '1.9.0',
      getPath: (name) => (name === 'exe' ? 'C:\\Program Files\\DROIDEX-1.9.0\\DROIDEX.exe' : dir),
      setLoginItemSettings: (settings) => packagedCallsV1.push(settings),
    },
    powerMonitor: new EventEmitter(),
    platform: 'win32',
    userDataPath: dir,
    isIsolatedProfile: false,
  });
  const afterUpgrade = await packagedV1.initialize();
  assert.equal(afterUpgrade.launchAtLogin, true);
  assert.equal(afterUpgrade.keepInTrayOnClose, true);
  assert.equal(afterUpgrade.launchAtLoginSupported, true);
  assert.deepEqual(packagedCallsV1, [
    { openAtLogin: true, path: 'C:\\Program Files\\DROIDEX-1.9.0\\DROIDEX.exe' },
  ]);

  // Turning launchAtLogin off updates the OS login item with openAtLogin: false and persists.
  await packagedV1.updateSettings({ launchAtLogin: false });
  assert.deepEqual(packagedCallsV1, [
    { openAtLogin: true, path: 'C:\\Program Files\\DROIDEX-1.9.0\\DROIDEX.exe' },
    { openAtLogin: false, path: 'C:\\Program Files\\DROIDEX-1.9.0\\DROIDEX.exe' },
  ]);
  packagedV1.dispose();

  // 3. Upgrade again while launchAtLogin is false -> keeps launchAtLogin false, keepInTrayOnClose true, and does NOT call setLoginItemSettings on boot.
  const packagedCallsV2 = [];
  const packagedV2 = createHostBackground({
    app: {
      isPackaged: true,
      getVersion: () => '2.0.0',
      getPath: (name) => (name === 'exe' ? 'C:\\Program Files\\DROIDEX-2.0.0\\DROIDEX.exe' : dir),
      setLoginItemSettings: (settings) => packagedCallsV2.push(settings),
    },
    powerMonitor: new EventEmitter(),
    platform: 'win32',
    userDataPath: dir,
    isIsolatedProfile: false,
  });
  t.after(() => packagedV2.dispose());
  const afterUpgrade2 = await packagedV2.initialize();
  assert.equal(afterUpgrade2.launchAtLogin, false);
  assert.equal(afterUpgrade2.keepInTrayOnClose, true);
  assert.deepEqual(packagedCallsV2, []);

  // 4. Backward compatibility: partial v1 file with only launchAtLogin loads cleanly.
  const legacyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-legacy-'));
  t.after(() => fs.rm(legacyDir, { recursive: true, force: true }));
  await fs.writeFile(
    preferenceFilePath(legacyDir),
    JSON.stringify({ version: 1, launchAtLogin: true }),
  );
  const loadedLegacy = await loadHostBackgroundPreferences({
    filePath: preferenceFilePath(legacyDir),
  });
  assert.deepEqual(loadedLegacy, {
    launchAtLogin: true,
    keepInTrayOnClose: false,
    persisted: true,
  });

  // 5. Validation rejects malformed files and non-boolean IPC patches.
  assert.equal(parseHostBackgroundPreferences('{"version":2,"launchAtLogin":true}'), null);
  assert.equal(parseHostBackgroundPreferences('{"version":1,"launchAtLogin":"yes"}'), null);
  await assert.rejects(() => packagedV2.updateSettings({ launchAtLogin: 'yes' }), /boolean/i);
  await assert.rejects(() => packagedV2.updateSettings({ keepInTrayOnClose: 1 }), /boolean/i);
  await assert.rejects(() => packagedV2.updateSettings(null), /object/i);
});
