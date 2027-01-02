// Real Electron isolated integration check for A7 Host Background Lifecycle:
//   1. Close main window with Computer Remote on -> hides to tray, sidecar +
//      terminal + live Mac session continue uninterrupted.
//   2. Lock screen (`lock-screen` / `unlock-screen`) -> service stays online,
//      Mac keeps sending/receiving without disconnect.
//   3. Reopen window (tray click + second-instance from hidden and destroyed
//      window) -> same single sidecar PID, same terminal, same remote host.
//   4. Settings + paired remote credentials survive a simulated version upgrade
//      and restart. Starting at login is never touched by an isolated profile; on
//      a disposable CI runner the real Windows setting is turned on, turned off
//      from outside, refused, and turned off again.
//   5. Sleep (`suspend` -> `sleeping`), Windows sign-out (`query-session-end`
//      -> `signed_out`), and explicit tray quit (`app_exited`) each reach the
//      Mac client over the encrypted tunnel and clear on resume/reconnect.
//      On Windows these start from the native messages Windows sends.
//   6. Explicit normal quit stops remote host, sidecar process (verified gone),
//      terminals, tray icon, and powerMonitor listeners cleanly with exit 0.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, nativeImage, powerMonitor, safeStorage, Tray } =
  require('electron');
const { createComputerRemote } = require('../../electron/computerRemote.cjs');
const { createHostBackground } = require('../../electron/hostBackground.cjs');
const { createWindowsTray, remoteTrayStatus } = require('../../electron/windowsTray.cjs');
const { createSidecarSupervisor } = require('../../electron/sidecar.cjs');
const { createTerminalManager } = require('../../electron/terminal.cjs');
const { installAppQuit } = require('../../electron/appQuit.cjs');
const { readLoopbackTailscale } = require('./computerRemoteTailscaleFixture.cjs');
const { powershell, sendWindowsMessage } = require('./nativeWindowsEvents.cjs');

const hostModule = path.resolve(__dirname, '../../sidecar/dist/remoteHost.mjs');
const iconPath = path.resolve(__dirname, '../../electron/assets/icon.png');
const useFakeSafeStorage = process.env.DROIDEX_TEST_FAKE_SAFE_STORAGE === '1';

function createTestSafeStorage() {
  if (!useFakeSafeStorage) return safeStorage;
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test_stub',
    encryptString: (text) => Buffer.from(Buffer.from(text, 'utf8').map((byte) => byte ^ 0x5a)),
    decryptString: (bytes) => Buffer.from(bytes.map((byte) => byte ^ 0x5a)).toString('utf8'),
  };
}

function createStubTrayClass() {
  class StubTray extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
    }
    setToolTip() {}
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
  return StubTray;
}

async function waitFor(predicate, timeoutMs = 8_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

const ELECTRON_EVENT = {
  lock: (monitor) => monitor.emit('lock-screen'),
  unlock: (monitor) => monitor.emit('unlock-screen'),
  suspend: (monitor) => monitor.emit('suspend'),
  resume: (monitor) => monitor.emit('resume'),
  askToSignOut: (_monitor, window) => window.emit('query-session-end', { reasons: ['logoff'] }),
};

// Off Windows only the events Electron would raise are left to stand in.
async function windowsSays(name, window) {
  if (process.platform === 'win32') await sendWindowsMessage(name, window);
  else ELECTRON_EVENT[name](powerMonitor, window);
}

const RUN_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVED_KEY =
  'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';

/** Lets or forbids this account to write what Windows starts at login. */
function setRunKeyWritable(isWritable) {
  return powershell(`
$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('${RUN_KEY}', 'ReadWriteSubTree', 'ReadPermissions, ChangePermissions')
$acl = $key.GetAccessControl()
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$deny = New-Object Security.AccessControl.RegistryAccessRule($user, 'SetValue', 'Deny')
[void]$acl.${isWritable ? 'RemoveAccessRule' : 'AddAccessRule'}($deny)
$key.SetAccessControl($acl)`);
}

// Changes the account's real startup entries, so only a runner that is thrown away does it.
async function checkStartAtLogin(userDataPath) {
  const name = 'app.droidex.check-host-background';
  app.setAppUserModelId(name);
  const background = createHostBackground({
    app,
    platform: 'win32',
    userDataPath,
    canApplyLoginItem: () => true,
  });
  const set = (launchAtLogin) => background.updateSettings({ launchAtLogin });
  const reported = ({ launchAtLogin, launchAtLoginBlocked }) => ({
    launchAtLogin,
    launchAtLoginBlocked,
  });
  try {
    assert.equal((await background.initialize()).launchAtLogin, false);
    assert.deepEqual(reported(await set(true)), { launchAtLogin: true, launchAtLoginBlocked: false });
    const entry = await powershell(`(Get-ItemProperty 'HKCU:\\${RUN_KEY}').'${name}'`);
    assert.ok(entry.toLowerCase().includes(process.execPath.toLowerCase()), entry);

    // As Task Manager does it.
    await powershell(
      `Set-ItemProperty 'HKCU:\\${APPROVED_KEY}' '${name}' ([byte[]](3,0,0,0,0,0,0,0,0,0,0,0)) -Type Binary`,
    );
    assert.equal(background.snapshot().launchAtLogin, false, 'turned off in Task Manager');
    assert.equal((await set(true)).launchAtLogin, true, 'turned on again from DROIDEX');
    assert.equal((await set(false)).launchAtLogin, false);

    await setRunKeyWritable(false);
    try {
      assert.deepEqual(reported(await set(true)), {
        launchAtLogin: false,
        launchAtLoginBlocked: true,
      });
    } finally {
      await setRunKeyWritable(true);
    }
    assert.deepEqual(reported(await set(true)), { launchAtLogin: true, launchAtLoginBlocked: false });
    console.log('Start at login: on, off in Task Manager, refused by Windows and retried.');
  } finally {
    await set(false);
    background.dispose();
  }
}

// A hidden window is what is left to hear Windows while DROIDEX is in the tray.
async function checkSignOut() {
  const window = new BrowserWindow({ show: false, skipTaskbar: true });
  const heard = [];
  const background = createHostBackground({
    app,
    platform: 'win32',
    userDataPath: isolatedElectronProfile,
    isIsolatedProfile: true,
    isComputerRemoteEnabled: () => true,
    onNotifyOffline: async (reason) => heard.push(reason),
    onSessionEnd: () => {
      heard.push('quit');
      // Electron ends the process here unless it is already quitting.
      app.quit();
    },
  });
  app.once('will-quit', (event) => event.preventDefault());
  background.attachWindow(window);
  await sendWindowsMessage('askToSignOut', window);
  await sendWindowsMessage('signOut', window);
  await waitFor(() => heard.length === 2, 4_000, 'the end of the Windows session');
  assert.deepEqual(heard, ['signed_out', 'quit']);
  background.dispose();
}

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function writeFakeSidecarScript(dir) {
  const entry = path.join(dir, 'fake-sidecar.cjs');
  await fs.writeFile(
    entry,
    `const http = require('node:http');
const token = process.env.BRIDGE_TOKEN || '';
const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/health' && url.searchParams.get('token') === token) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, pid: process.pid, workingSessions: 0, reportWakesDue: 0 }));
    return;
  }
  res.writeHead(404).end('not found');
});
server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  process.stdout.write('SIDECAR_READY ' + String(addr.port) + '\\n');
});
const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`,
  );
  return entry;
}

function createFakeBackend() {
  const sessions = [
    {
      appSessionId: 'bg-session-1',
      title: 'Background Task',
      cwd: os.tmpdir(),
      provider: 'codex',
      phase: 'intake',
      streaming: true,
      createdAt: 1,
      updatedAt: 2,
    },
  ];
  const sent = [];
  const listeners = new Set();
  return {
    sent,
    emit(appSessionId, event) {
      for (const listener of listeners) listener(appSessionId, event);
    },
    listSessions: async () => sessions,
    hasKnownSession: async (id) => sessions.some((item) => item.appSessionId === id),
    loadHistory: async (id) => ({ transcripts: [{ id: `row-${id}`, text: 'running task' }] }),
    sendMessage: async (appSessionId, text) => {
      sent.push({ appSessionId, text });
    },
    subscribeEvents(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function createFakePtyLib() {
  const spawned = [];
  return {
    spawned,
    spawn() {
      const dataListeners = new Set();
      const exitListeners = new Set();
      let alive = true;
      const instance = {
        pid: 90_000 + spawned.length + 1,
        alive: () => alive,
        writes: [],
        onData: (cb) => {
          dataListeners.add(cb);
          return { dispose: () => dataListeners.delete(cb) };
        },
        onExit: (cb) => {
          exitListeners.add(cb);
          return { dispose: () => exitListeners.delete(cb) };
        },
        write(text) {
          if (!alive) throw new Error('PTY exited');
          this.writes.push(text);
          for (const cb of dataListeners) cb(`echo:${text}`);
        },
        resize() {},
        kill() {
          if (!alive) return;
          alive = false;
          for (const cb of exitListeners) cb({ exitCode: 0, signal: 0 });
        },
      };
      spawned.push(instance);
      return instance;
    },
  };
}

const isolatedElectronProfile = fsSync.mkdtempSync(
  path.join(os.tmpdir(), 'droidex-host-bg-electron-'),
);
app.setPath('userData', isolatedElectronProfile);
if (process.platform === 'darwin') app.dock?.hide();
// Keep the Electron harness alive when the script tests destroying and recreating the window.
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'droidex-host-bg-check-'));
  const hostProfile = path.join(root, 'host-profile');
  const clientProfile = path.join(root, 'client-profile');
  await fs.mkdir(hostProfile, { recursive: true });
  await fs.mkdir(clientProfile, { recursive: true });

  const storage = createTestSafeStorage();
  const fakeSidecarEntry = await writeFakeSidecarScript(root);
  const backend = createFakeBackend();
  const fakePtyLib = createFakePtyLib();

  let mainWindow = null;
  let hostRemote = null;
  let clientRemote = null;
  let hostBackground = null;
  let sidecarSupervisor = null;
  let terminalManager = null;
  let appQuit = null;
  let exitCode = 0;

  try {
    assert.equal(storage.isEncryptionAvailable(), true, 'safeStorage must be available');

    sidecarSupervisor = createSidecarSupervisor({
      entryPath: () => fakeSidecarEntry,
      cwd: () => root,
      userData: () => hostProfile,
      stdout: { write() {} },
      stderr: { write() {} },
    });
    const bridgeInfo = await sidecarSupervisor.start();
    const healthRes = await fetch(
      `http://127.0.0.1:${bridgeInfo.port}/health?token=${bridgeInfo.token}`,
    );
    const { pid: initialSidecarPid } = await healthRes.json();
    assert.ok(isPidAlive(initialSidecarPid), 'sidecar utility process must be alive');

    terminalManager = createTerminalManager({
      loadPty: () => fakePtyLib,
      defaultCwd: async () => root,
    });
    const term = await terminalManager.create({
      appSessionId: 'bg-session-1',
      cwd: root,
      cols: 80,
      rows: 24,
    });
    const terminalChunks = [];
    terminalManager.subscribe(term.id, (payload) => {
      if (payload.kind === 'data') terminalChunks.push(payload.data);
    });

    const hostHandlers = new Map();
    const clientHandlers = new Map();
    const configuredPort = Number(process.env.DROIDEX_COMPUTER_REMOTE_PORT);
    const listenPort =
      Number.isSafeInteger(configuredPort) && configuredPort >= 1 && configuredPort <= 65535
        ? configuredPort
        : 0;

    const buildHostRemote = () => {
      hostHandlers.clear();
      const remote = createComputerRemote({
        app: { getPath: () => hostProfile },
        safeStorage: storage,
        hostModule,
        defaultListenPort: listenPort || undefined,
        createBackend: () => backend,
        readTailscale: readLoopbackTailscale,
        changed: (state) => {
          windowsTray.setStatus(remoteTrayStatus(state));
          hostBackground?.syncTray({
            hasConnectedDevice: Array.isArray(state.devices) && state.devices.some((d) => d.connected),
          });
        },
      });
      remote.registerIpc({ handle: (ch, fn) => hostHandlers.set(ch, fn) });
      return remote;
    };

    hostRemote = buildHostRemote();
    clientRemote = createComputerRemote({
      app: { getPath: () => clientProfile },
      safeStorage: storage,
      hostModule,
    });
    clientRemote.registerIpc({ handle: (ch, fn) => clientHandlers.set(ch, fn) });

    // Real Windows Tray on win32; stub Tray on macOS/Linux so cross-platform local verification
    // never alters the developer's macOS menu bar while still exercising Electron BrowserWindow.
    const TrayCtor = process.platform === 'win32' ? Tray : createStubTrayClass();
    const TrayMenu =
      process.platform === 'win32'
        ? Menu
        : { buildFromTemplate: (template) => ({ template }) };

    let reopenCount = 0;
    const openWindow = () => {
      reopenCount += 1;
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (process.platform === 'win32') mainWindow.showInactive();
        return mainWindow;
      }
      mainWindow = new BrowserWindow({
        width: 480,
        height: 320,
        show: false,
        skipTaskbar: true,
        focusable: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false },
      });
      hostBackground.attachWindow(mainWindow);
      mainWindow.on('close', (event) => {
        hostBackground.handleWindowClose(event, mainWindow);
      });
      mainWindow.on('closed', () => {
        const keepBackgroundWork = hostBackground.shouldStayInTray() && !appQuit.isExiting();
        if (!keepBackgroundWork) terminalManager.closeAll();
        mainWindow = null;
      });
      return mainWindow;
    };

    const windowsTray = createWindowsTray({
      appName: 'DROIDEX',
      iconPath,
      Tray: TrayCtor,
      Menu: TrayMenu,
      nativeImage,
      openWindow,
      openRemoteSettings: openWindow,
      quit: () => quitHarnessApp.quit(),
    });

    // Dedicated EventEmitter harness for installAppQuit so we can verify full quit
    // sequencing without prematurely terminating our own verification assertions.
    const quitHarnessApp = new EventEmitter();
    quitHarnessApp.getName = () => 'DROIDEX';
    let quitAllowed = false;
    quitHarnessApp.quit = () => {
      let prevented = false;
      quitHarnessApp.emit('before-quit', { preventDefault: () => (prevented = true) });
      if (!prevented) quitAllowed = true;
    };

    hostBackground = createHostBackground({
      app: {
        isPackaged: false,
        getPath: (name) => (name === 'userData' ? hostProfile : app.getPath(name)),
        setLoginItemSettings: () => {
          throw new Error('Isolated test must never call real app.setLoginItemSettings!');
        },
      },
      powerMonitor,
      platform: 'win32',
      userDataPath: hostProfile,
      isIsolatedProfile: true,
      tray: windowsTray,
      isComputerRemoteEnabled: () => hostRemote.isEnabled(),
      isExiting: () => Boolean(appQuit?.isExiting()),
      isMainWindowVisible: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
      onNotifyOffline: (reason) => hostRemote.notifyHostOffline(reason, { disconnect: true }),
      onNotifyOnline: () => hostRemote.notifyHostOnline(),
      onSessionEnd: () => quitHarnessApp.quit(),
    });
    const bgHandlers = new Map();
    hostBackground.registerIpc({ handle: (ch, fn) => bgHandlers.set(ch, fn) });

    appQuit = installAppQuit({
      app: quitHarnessApp,
      dialog: { showMessageBox: async () => ({ response: 1 }) },
      platform: 'win32',
      sidecar: sidecarSupervisor,
      getMainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
      openMainWindow: async () => {
        openWindow();
      },
      keepsSidecarWithoutWindows: () => hostRemote.isEnabled(),
      hasTrayIcon: () => hostBackground.hasTrayIcon(),
      isRestartConfirmed: () => false,
      isForcedQuit: () => hostBackground.isSessionEnding(),
      needsAsyncQuit: () => hostRemote.isEnabled(),
      prepareQuit: async () => {
        await hostBackground.prepareForQuit();
        await hostRemote.close();
        hostBackground.dispose();
      },
      hideWindows: () => {
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) mainWindow.hide();
      },
      saveDocuments: async () => [],
      closeSimulators: async () => {},
      closeServices: () => {
        hostBackground.dispose();
        terminalManager.closeAll();
      },
      logError: () => {},
    });
    await hostBackground.initialize();

    // Enable Computer Remote & pair Mac client.
    const enabled = await hostHandlers.get('computer-remote-set-enabled')({ enabled: true });
    assert.equal(enabled.enabled, true);
    await hostHandlers.get('computer-remote-session-set')({
      appSessionId: 'bg-session-1',
      enabled: true,
    });
    const { invite } = await hostHandlers.get('computer-remote-create-invite')();
    await clientHandlers.get('computer-remote-pair-invite')({
      invite,
      deviceName: 'Mac Isolated Client',
    });
    await waitFor(
      async () => (await hostHandlers.get('computer-remote-state')()).pending.length === 1,
      6_000,
      'pending pairing',
    );
    const pendingId = (await hostHandlers.get('computer-remote-state')()).pending[0].id;
    await hostHandlers.get('computer-remote-decide')({ pendingId, approved: true });
    await waitFor(
      async () =>
        (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.status === 'connected',
      6_000,
      'Mac connected',
    );

    const { client } = await clientRemote.getRuntime();
    const hostPin = (await clientHandlers.get('computer-remote-state')()).pairedHosts[0].hostPin;

    // 1. Open main window, then close it -> stays in tray, sidecar + terminal + Mac keep working!
    openWindow();
    assert.equal(hostBackground.hasTrayIcon(), true);
    mainWindow.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(mainWindow && !mainWindow.isDestroyed(), 'window close must hide into tray instead of destroying');
    assert.equal(mainWindow.isVisible(), false, 'window must be hidden in tray');
    assert.equal(hostBackground.hasTrayIcon(), true, 'tray icon must remain active');
    assert.equal(isPidAlive(initialSidecarPid), true, 'sidecar must stay alive after window close');

    terminalManager.write(term.id, 'after-close');
    assert.ok(terminalChunks.includes('echo:after-close'), 'terminal must stay interactive in tray');
    const subAfterClose = await client.subscribeSession(hostPin, 'bg-session-1');
    backend.emit('bg-session-1', { kind: 'text', text: 'streamed-while-in-tray' });
    const replayAfterClose = await client.subscribeSession(hostPin, 'bg-session-1', subAfterClose.seq);
    assert.equal(replayAfterClose.replayed.length, 1);
    assert.deepEqual(replayAfterClose.replayed[0].event, {
      kind: 'text',
      text: 'streamed-while-in-tray',
    });
    await client.sendMessage(hostPin, 'bg-session-1', 'continue-after-close');
    assert.deepEqual(backend.sent.at(-1), {
      appSessionId: 'bg-session-1',
      text: 'continue-after-close',
    });

    // 2. Lock screen -> service stays online, Mac keeps communicating without disconnect!
    await windowsSays('lock');
    await waitFor(() => hostBackground.snapshot().screenLocked, 4_000, 'lock');
    assert.equal(
      (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.status,
      'connected',
    );
    assert.equal(
      (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.offlineReason,
      undefined,
    );
    backend.emit('bg-session-1', { kind: 'text', text: 'streamed-while-locked' });
    const replayWhileLocked = await client.subscribeSession(
      hostPin,
      'bg-session-1',
      replayAfterClose.seq,
    );
    assert.equal(replayWhileLocked.replayed.length, 1);
    assert.deepEqual(replayWhileLocked.replayed[0].event, {
      kind: 'text',
      text: 'streamed-while-locked',
    });
    await client.sendMessage(hostPin, 'bg-session-1', 'continue-while-locked');
    assert.deepEqual(backend.sent.at(-1), {
      appSessionId: 'bg-session-1',
      text: 'continue-while-locked',
    });
    await windowsSays('unlock');
    await waitFor(() => !hostBackground.snapshot().screenLocked, 4_000, 'unlock');

    // 3. Reopen window (tray restore + second-instance from destroyed window) -> single sidecar & same terminal!
    openWindow();
    const reopenedBridge = await sidecarSupervisor.start();
    assert.equal(reopenedBridge.port, bridgeInfo.port, 'must attach to same sidecar bridge');
    const reopenedHealth = await (
      await fetch(`http://127.0.0.1:${reopenedBridge.port}/health?token=${reopenedBridge.token}`)
    ).json();
    assert.equal(reopenedHealth.pid, initialSidecarPid, 'sidecar PID must stay identical (count = 1)');
    assert.equal(terminalManager.list({ appSessionId: 'bg-session-1' }).length, 1);

    // Even if window is destroyed, second-instance / tray recreate still reuses the exact same sidecar & terminal!
    const secondInstanceHandler = () => {
      if (mainWindow && !mainWindow.isDestroyed()) openWindow();
      else if (hostBackground.hasTrayIcon()) openWindow();
    };
    quitHarnessApp.on('second-instance', secondInstanceHandler);

    const beforeSecondInstance = reopenCount;
    quitHarnessApp.emit('second-instance');
    assert.equal(reopenCount, beforeSecondInstance + 1, 'second-instance must restore hidden window');

    mainWindow.destroy();
    assert.equal(mainWindow, null);
    assert.equal(terminalManager.count(), 1, 'terminal must survive window destruction while in tray');
    quitHarnessApp.emit('second-instance');
    assert.ok(mainWindow && !mainWindow.isDestroyed(), 'second-instance must recreate closed window via tray');
    assert.equal((await sidecarSupervisor.start()).port, bridgeInfo.port);
    assert.equal(terminalManager.count(), 1);

    // 4. Settings survive a simulated upgrade + restart, without touching what the OS starts.
    const initialBgState = await bgHandlers.get('host-background-state')();
    assert.equal(initialBgState.launchAtLogin, false);
    assert.equal(initialBgState.launchAtLoginSupported, false);
    await bgHandlers.get('host-background-set')({ keepInTrayOnClose: true });
    await assert.rejects(() => bgHandlers.get('host-background-set')({ launchAtLogin: true }));
    if (process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true') {
      await checkStartAtLogin(path.join(root, 'login-profile'));
    }

    // Simulate upgrade & restart on the same hostProfile (verifies both host-background & Computer Remote persistence).
    await hostRemote.close();
    const upgradedBg = createHostBackground({
      app: {
        isPackaged: false,
        getVersion: () => '2.0.0-upgraded',
        getPath: (name) => (name === 'userData' ? hostProfile : app.getPath(name)),
        setLoginItemSettings: () => {
          throw new Error('Isolated upgrade test must never touch real host OS startup!');
        },
      },
      powerMonitor: new EventEmitter(),
      platform: 'win32',
      userDataPath: hostProfile,
      isIsolatedProfile: true,
    });
    const upgradedState = await upgradedBg.initialize();
    assert.equal(upgradedState.keepInTrayOnClose, true);
    upgradedBg.dispose();

    hostRemote = buildHostRemote();
    await hostRemote.resume();
    const restoredHost = await hostHandlers.get('computer-remote-state')();
    assert.equal(restoredHost.enabled, true, 'Computer Remote enabled must survive upgrade/restart');
    assert.equal(restoredHost.devices.length, 1, 'Paired devices must survive upgrade/restart');
    const restoredPolicy = await hostHandlers.get('computer-remote-policy-get')();
    assert.equal(restoredPolicy.sessions['bg-session-1'], true, 'Session sharing policy must survive upgrade/restart');
    await clientHandlers.get('computer-remote-connect-host')({ hostPin });
    assert.equal(
      (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.status,
      'connected',
    );

    // 5. Offline reasons: sleeping -> resume/reconnect clears; signed_out -> reconnect clears; app_exited on clean quit!
    await windowsSays('suspend');
    await waitFor(
      async () =>
        (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.offlineReason ===
        'sleeping',
      6_000,
      'Mac receives sleeping offline reason',
    );
    await windowsSays('resume');
    await waitFor(() => hostBackground.snapshot().lastOfflineReason === null, 4_000, 'host resume');
    await clientHandlers.get('computer-remote-connect-host')({ hostPin });
    assert.equal(
      (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.offlineReason,
      undefined,
      'reconnect after resume must clear sleeping offlineReason',
    );

    await windowsSays('askToSignOut', mainWindow);
    await waitFor(
      async () =>
        (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.offlineReason ===
        'signed_out',
      6_000,
      'Mac receives signed_out offline reason',
    );
    // Another app stopped the sign-out: DROIDEX goes on, and the Mac reconnects and clears signed_out.
    if (process.platform === 'win32') await sendWindowsMessage('signOutCancelled', mainWindow);
    assert.equal(hostBackground.isSessionEnding(), false);
    await clientHandlers.get('computer-remote-connect-host')({ hostPin });
    assert.equal(
      (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.offlineReason,
      undefined,
      'reconnect must clear signed_out offlineReason',
    );

    // 6. Explicit normal quit -> sends app_exited FIRST, stops sidecar & terminals & tray cleanly!
    quitHarnessApp.quit();
    await waitFor(() => quitAllowed, 8_000, 'clean quit completion');
    await waitFor(
      async () =>
        (await clientHandlers.get('computer-remote-state')()).pairedHosts[0]?.offlineReason ===
        'app_exited',
      6_000,
      'Mac receives app_exited offline reason',
    );
    await waitFor(() => !isPidAlive(initialSidecarPid), 6_000, 'sidecar child process exit');
    assert.equal(terminalManager.count(), 0, 'all terminals must be closed on quit');
    assert.equal(hostBackground.hasTrayIcon(), false, 'tray icon must be destroyed on quit');
    assert.equal(hostRemote.isEnabled(), false, 'computer remote must be closed on quit');
    assert.equal(
      powerMonitor.listenerCount('suspend'),
      0,
      'powerMonitor listeners must be detached on quit',
    );

    if (process.platform === 'win32') await checkSignOut();

    console.log(
      `Host Background Electron (${process.platform}) check passed: tray close-to-background, lock-screen, single-sidecar reopen, upgrade persistence, sleeping/signed_out/app_exited offline reasons, and clean exit verified.`,
    );
  } catch (error) {
    exitCode = 1;
    console.error(error);
  } finally {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    hostBackground?.dispose();
    terminalManager?.closeAll();
    await clientRemote?.close().catch(() => {});
    await hostRemote?.close().catch(() => {});
    await sidecarSupervisor?.stop().catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    await fs.rm(isolatedElectronProfile, { recursive: true, force: true }).catch(() => {});
    app.exit(exitCode);
  }
});
