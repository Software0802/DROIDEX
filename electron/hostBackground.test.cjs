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
const { createWindowsTray, remoteTrayStatus } = require('./windowsTray.cjs');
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

/** The menu of a tray as its labels, and a way to pick one of them. */
const labels = (tray) => tray.menu.template.map((item) => item.label ?? item.type);
const pick = (tray, label) => tray.menu.template.find((item) => item.label === label).click();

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

test('the tray menu says what Remote is doing, opens the window, Remote settings or quits, and destroys cleanly', () => {
  const { FakeTray, Menu, nativeImage, instances } = createFakeTrayClass();
  let opened = 0;
  let settingsOpened = 0;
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
    openRemoteSettings: () => {
      settingsOpened += 1;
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

  const actions = ['separator', 'Open DROIDEX', 'Remote settings', 'Quit DROIDEX'];
  assert.deepEqual(labels(instances[0]), ['DROIDEX', 'Remote access is off', ...actions]);

  controller.setStatus(
    remoteTrayStatus({ enabled: true, status: 'listening', hostName: 'Cedar Studio' }),
  );
  assert.deepEqual(labels(instances[0]), [
    'DROIDEX',
    'Remote host running',
    'Cedar Studio · Signed in to Windows',
    ...actions,
  ]);
  controller.setStatus(remoteTrayStatus({ enabled: true, status: 'error', hostName: 'Cedar' }));
  assert.deepEqual(labels(instances[0]), ['DROIDEX', 'Remote host not running', ...actions]);

  instances[0].emit('click');
  instances[0].emit('double-click');
  pick(instances[0], 'Open DROIDEX');
  assert.equal(opened, 3);

  pick(instances[0], 'Remote settings');
  assert.equal(settingsOpened, 1);

  pick(instances[0], 'Quit DROIDEX');
  assert.equal(quitCalls, 1);

  controller.destroy();
  assert.equal(controller.hasIcon(), false);
  assert.equal(instances[0].destroyed, true);
  controller.destroy(); // idempotent
});

test('closing the window follows Remote access until the user picks, and then their pick', async (t) => {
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

  // Turned off, it lets the window close even with Remote access on.
  remoteEnabled = true;
  assert.equal(bg.snapshot().keepInTrayOnClose, true);
  await bg.updateSettings({ keepInTrayOnClose: false });
  assert.equal(bg.snapshot().keepInTrayOnClose, false);
  assert.equal(bg.hasTrayIcon(), false);
  assert.equal(bg.handleWindowClose({ preventDefault: () => assert.fail() }, win), false);
  remoteEnabled = false;

  // Turned on, it works even with Remote access off.
  await bg.updateSettings({ keepInTrayOnClose: true });
  assert.equal(bg.shouldStayInTray(), true);
  assert.equal(bg.hasTrayIcon(), true);
  prevented = false;
  assert.equal(bg.handleWindowClose({ preventDefault: () => (prevented = true) }, win), true);
  assert.equal(prevented, true);
  assert.equal(win.isVisible(), false);

  // Tray quit triggers quit callback.
  pick(instances.at(-1), 'Quit DROIDEX');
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
  const window = new EventEmitter();
  bg.attachWindow(window);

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
  window.emit('query-session-end', { reasons: ['logoff'] });
  await settle();
  assert.deepEqual(offlineReasons, ['sleeping', 'signed_out']);
  assert.equal(bg.isSessionEnding(), false);

  window.emit('session-end', { reasons: ['logoff'] });
  await settle();
  assert.equal(bg.isSessionEnding(), true);
  assert.equal(sessionEndCalls, 1);
  // Ensuing prepareForQuit() MUST NOT overwrite 'signed_out' with 'app_exited'.
  await bg.prepareForQuit();
  assert.deepEqual(offlineReasons, ['sleeping', 'signed_out']);

  // Dispose removes every powerMonitor listener and destroys the tray icon.
  bg.dispose();
  assert.equal(bg.hasTrayIcon(), false);
  for (const event of ['lock-screen', 'unlock-screen', 'suspend', 'resume']) {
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
  const window = new EventEmitter();
  bg.attachWindow(window);
  window.emit('query-session-end', { reasons: ['shutdown'] });
  window.emit('session-end', { reasons: ['shutdown'] });
  await settle();
  await settle();
  assert.equal(dialogShown, 0, 'OS session-end must not block on confirmation dialogs');
  assert.equal(exited, true);
  assert.equal(sidecarAlive, false);
  assert.equal(bg.hasTrayIcon(), false);
  assert.deepEqual(offlineReasons, ['signed_out']);
});

test('starting at login is what Windows says it is, never touched in dev or isolated builds, and says when Windows refuses', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-login-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const calls = [];
  const windows = { startsApp: false, refuses: false };
  const create = (overrides) => {
    const bg = createHostBackground({
      app: {
        isPackaged: true,
        getLoginItemSettings: () => ({ executableWillLaunchAtLogin: windows.startsApp }),
        setLoginItemSettings: (settings) => {
          calls.push(settings);
          if (!windows.refuses) windows.startsApp = settings.openAtLogin;
        },
      },
      powerMonitor: new EventEmitter(),
      platform: 'win32',
      userDataPath: dir,
      ...overrides,
    });
    t.after(() => bg.dispose());
    return bg;
  };

  const isolated = create({ isIsolatedProfile: true });
  assert.equal((await isolated.initialize()).launchAtLoginSupported, false);
  await assert.rejects(() => isolated.updateSettings({ launchAtLogin: true }), /installed app/);
  assert.deepEqual(calls, []);

  const bg = create();
  const initial = await bg.initialize();
  assert.equal(initial.launchAtLogin, false);
  assert.equal(initial.launchAtLoginBlocked, false);
  assert.deepEqual(calls, [], 'starting the app changes nothing in Windows');

  windows.refuses = true;
  const refused = await bg.updateSettings({ launchAtLogin: true });
  assert.equal(refused.launchAtLogin, false);
  assert.equal(refused.launchAtLoginBlocked, true);

  windows.refuses = false;
  const retried = await bg.updateSettings({ launchAtLogin: true });
  assert.equal(retried.launchAtLogin, true);
  assert.equal(retried.launchAtLoginBlocked, false);

  // Turned off in Task Manager: the app shows it, and does not turn it back on.
  windows.startsApp = false;
  calls.length = 0;
  const reopened = await create().initialize();
  assert.equal(reopened.launchAtLogin, false);
  assert.deepEqual(calls, []);
});

test('preferences keep an unmade choice unmade, load files older versions saved, and reject bad values', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-prefs-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filePath = preferenceFilePath(dir);
  assert.deepEqual(await loadHostBackgroundPreferences({ filePath }), { keepInTrayOnClose: null });

  await fs.writeFile(
    path.join(dir, PREFERENCE_FILENAME),
    JSON.stringify({ version: 1, launchAtLogin: true, keepInTrayOnClose: true }),
  );
  assert.deepEqual(await loadHostBackgroundPreferences({ filePath }), { keepInTrayOnClose: true });

  assert.equal(parseHostBackgroundPreferences('{"version":2,"keepInTrayOnClose":true}'), null);
  assert.equal(parseHostBackgroundPreferences('{"version":1,"keepInTrayOnClose":"yes"}'), null);
  const bg = createHostBackground({ app: {}, userDataPath: dir, platform: 'win32' });
  t.after(() => bg.dispose());
  await assert.rejects(() => bg.updateSettings({ launchAtLogin: 'yes' }), /boolean/i);
  await assert.rejects(() => bg.updateSettings({ keepInTrayOnClose: 1 }), /boolean/i);
  await assert.rejects(() => bg.updateSettings(null), /object/i);
});
