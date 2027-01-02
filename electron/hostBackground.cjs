// Host background residency, launch-at-login preference, and power/session
// lifecycle coordination for keeping DROIDEX alive while signed in (locked
// screen or closed window in tray) and broadcasting structured offline reasons
// on sleep, sign-out, or explicit exit.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { writeJsonFile } = require('./preferenceFile.cjs');

const PREFERENCE_VERSION = 1;
const PREFERENCE_FILENAME = 'host-background-preferences.json';
const OFFLINE_NOTIFY_TIMEOUT_MS = 2_000;

function preferenceFilePath(userDataDir) {
  return path.join(userDataDir, PREFERENCE_FILENAME);
}

function parseHostBackgroundPreferences(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed.version !== PREFERENCE_VERSION
    ) {
      return null;
    }
    if (parsed.launchAtLogin !== undefined && typeof parsed.launchAtLogin !== 'boolean') {
      return null;
    }
    if (parsed.keepInTrayOnClose !== undefined && typeof parsed.keepInTrayOnClose !== 'boolean') {
      return null;
    }
    return {
      launchAtLogin: parsed.launchAtLogin === true,
      keepInTrayOnClose: parsed.keepInTrayOnClose === true,
    };
  } catch {
    return null;
  }
}

async function loadHostBackgroundPreferences(options) {
  const fileSystem = options.fs ?? fsp;
  try {
    const parsed = parseHostBackgroundPreferences(
      await fileSystem.readFile(options.filePath, 'utf8'),
    );
    if (parsed) return { ...parsed, persisted: true };
    throw new Error('Host background preference file is invalid.');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { launchAtLogin: false, keepInTrayOnClose: false, persisted: false };
    }
    throw error;
  }
}

async function saveHostBackgroundPreferences(options) {
  if (typeof options.launchAtLogin !== 'boolean') {
    throw new Error('launchAtLogin must be boolean.');
  }
  if (typeof options.keepInTrayOnClose !== 'boolean') {
    throw new Error('keepInTrayOnClose must be boolean.');
  }
  const fileSystem = options.fs ?? fsp;
  await writeJsonFile(fileSystem, options.filePath, {
    version: PREFERENCE_VERSION,
    launchAtLogin: options.launchAtLogin,
    keepInTrayOnClose: options.keepInTrayOnClose,
  });
  return {
    launchAtLogin: options.launchAtLogin,
    keepInTrayOnClose: options.keepInTrayOnClose,
  };
}

function createHostBackground(options) {
  const app = options.app;
  const powerMonitor = options.powerMonitor;
  const platform = options.platform ?? process.platform;
  const fileSystem = options.fs ?? fsp;
  const filePath = options.filePath ?? preferenceFilePath(options.userDataPath);
  const isIsolatedProfile = Boolean(options.isIsolatedProfile);
  const tray = options.tray ?? null;
  const isComputerRemoteEnabled = options.isComputerRemoteEnabled ?? (() => false);
  const isExiting = options.isExiting ?? (() => false);
  const isMainWindowVisible = options.isMainWindowVisible ?? (() => false);
  const onNotifyOffline = options.onNotifyOffline ?? (async () => {});
  const onNotifyOnline = options.onNotifyOnline ?? (async () => {});
  const onSessionEnd = options.onSessionEnd ?? (() => {});
  const onChanged = options.onChanged ?? (() => {});
  const logError = options.logError ?? (() => {});

  const canApplyLoginItem =
    options.canApplyLoginItem ??
    (() =>
      (platform === 'win32' || platform === 'darwin') &&
      Boolean(app?.isPackaged) &&
      !isIsolatedProfile &&
      typeof app?.setLoginItemSettings === 'function');

  let launchAtLogin = false;
  let keepInTrayOnClose = false;
  let screenLocked = false;
  let sessionEnding = false;
  let lastOfflineReason = null;
  let signedOutNotified = false;
  let exitOfflineSent = false;
  let disposed = false;
  let initPromise = null;
  let writes = Promise.resolve();
  let inFlightOffline = null;
  let detachPowerMonitor = null;
  let lastEmittedKey = '';

  function shouldStayInTray() {
    return (
      Boolean(tray) &&
      !disposed &&
      !sessionEnding &&
      (keepInTrayOnClose || Boolean(isComputerRemoteEnabled()))
    );
  }

  function hasTrayIcon() {
    return Boolean(tray?.hasIcon());
  }

  function snapshot() {
    return {
      launchAtLogin,
      launchAtLoginSupported: Boolean(canApplyLoginItem()),
      keepInTrayOnClose,
      stayInTrayActive: shouldStayInTray(),
      trayActive: hasTrayIcon(),
      screenLocked,
      traySupported: Boolean(tray),
      lastOfflineReason,
    };
  }

  function emitChanged(force = false) {
    const current = snapshot();
    const key = JSON.stringify(current);
    if (!force && key === lastEmittedKey) return;
    lastEmittedKey = key;
    onChanged(current);
  }

  // Only modifies the signed-in user's OS login items (never a Windows Service
  // or scheduled task), and only when running a packaged non-isolated build.
  function applyLoginItem(enabled) {
    if (!canApplyLoginItem()) return false;
    try {
      const settings = { openAtLogin: enabled };
      if (platform === 'win32' && typeof app.getPath === 'function') {
        const exePath = app.getPath('exe');
        if (exePath) settings.path = exePath;
      }
      app.setLoginItemSettings(settings);
      return true;
    } catch (error) {
      logError('Could not update launch-at-login setting', error);
      return false;
    }
  }

  function syncTray(syncOptions) {
    if (syncOptions?.hasConnectedDevice && !sessionEnding && !exitOfflineSent) {
      lastOfflineReason = null;
      signedOutNotified = false;
    }
    if (disposed || sessionEnding || isExiting()) {
      tray?.destroy();
      emitChanged();
      return;
    }
    if (shouldStayInTray()) {
      tray?.ensureIcon();
      emitChanged();
      return;
    }
    // Keep an existing tray icon alive while the window is hidden or closed so
    // the user is never stranded without a way to bring the window back.
    if (isMainWindowVisible()) {
      tray?.destroy();
    }
    emitChanged();
  }

  async function broadcastOffline(reason) {
    lastOfflineReason = reason;
    emitChanged();
    const run = Promise.resolve()
      .then(() => onNotifyOffline(reason))
      .catch((error) => logError(`Could not notify peers of ${reason}`, error));
    const bounded = Promise.race([
      run,
      new Promise((resolve) => {
        const timer = setTimeout(resolve, OFFLINE_NOTIFY_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    const tracked = bounded.finally(() => {
      if (inFlightOffline === tracked) inFlightOffline = null;
    });
    inFlightOffline = tracked;
    await tracked;
  }

  function attachPowerMonitor() {
    if (!powerMonitor || detachPowerMonitor || disposed) return;
    const handleLockScreen = () => {
      // Lock screen keeps Computer Remote, sidecar, tasks, and terminals running.
      screenLocked = true;
      emitChanged();
    };
    const handleUnlockScreen = () => {
      screenLocked = false;
      emitChanged();
    };
    const handleSuspend = () => {
      void broadcastOffline('sleeping');
    };
    const handleResume = () => {
      lastOfflineReason = null;
      signedOutNotified = false;
      emitChanged();
      void Promise.resolve()
        .then(() => onNotifyOnline())
        .catch((error) => logError('Could not notify peers after resume', error));
    };
    const handleQuerySessionEnd = () => {
      signedOutNotified = true;
      void broadcastOffline('signed_out');
    };
    const handleSessionEnd = () => {
      sessionEnding = true;
      if (!signedOutNotified || lastOfflineReason !== 'signed_out') {
        signedOutNotified = true;
        void broadcastOffline('signed_out').finally(() => onSessionEnd());
      } else {
        onSessionEnd();
      }
    };

    powerMonitor.on('lock-screen', handleLockScreen);
    powerMonitor.on('unlock-screen', handleUnlockScreen);
    powerMonitor.on('suspend', handleSuspend);
    powerMonitor.on('resume', handleResume);
    powerMonitor.on('query-session-end', handleQuerySessionEnd);
    powerMonitor.on('session-end', handleSessionEnd);

    detachPowerMonitor = () => {
      const off =
        typeof powerMonitor.off === 'function'
          ? powerMonitor.off.bind(powerMonitor)
          : powerMonitor.removeListener.bind(powerMonitor);
      off('lock-screen', handleLockScreen);
      off('unlock-screen', handleUnlockScreen);
      off('suspend', handleSuspend);
      off('resume', handleResume);
      off('query-session-end', handleQuerySessionEnd);
      off('session-end', handleSessionEnd);
      detachPowerMonitor = null;
    };
  }

  function initialize() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const loaded = await loadHostBackgroundPreferences({ filePath, fs: fileSystem });
        launchAtLogin = loaded.launchAtLogin;
        keepInTrayOnClose = loaded.keepInTrayOnClose;
        // Re-assert an enabled login item on startup so app upgrades that move
        // the executable preserve the user's opt-in without touching fresh installs.
        if (loaded.persisted && launchAtLogin) {
          applyLoginItem(true);
        }
      } catch (error) {
        logError('Could not load host background preferences; using defaults', error);
        launchAtLogin = false;
        keepInTrayOnClose = false;
      }
      attachPowerMonitor();
      syncTray();
      emitChanged(true);
      return snapshot();
    })();
    return initPromise;
  }

  function updateSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return Promise.reject(new Error('Host background settings patch must be an object.'));
    }
    if (patch.launchAtLogin !== undefined && typeof patch.launchAtLogin !== 'boolean') {
      return Promise.reject(new Error('launchAtLogin must be boolean.'));
    }
    if (patch.keepInTrayOnClose !== undefined && typeof patch.keepInTrayOnClose !== 'boolean') {
      return Promise.reject(new Error('keepInTrayOnClose must be boolean.'));
    }

    const run = writes.then(async () => {
      await initialize();
      const nextLaunchAtLogin =
        patch.launchAtLogin !== undefined ? patch.launchAtLogin : launchAtLogin;
      const nextKeepInTrayOnClose =
        patch.keepInTrayOnClose !== undefined ? patch.keepInTrayOnClose : keepInTrayOnClose;
      await saveHostBackgroundPreferences({
        filePath,
        fs: fileSystem,
        launchAtLogin: nextLaunchAtLogin,
        keepInTrayOnClose: nextKeepInTrayOnClose,
      });
      const launchChanged =
        patch.launchAtLogin !== undefined || nextLaunchAtLogin !== launchAtLogin;
      launchAtLogin = nextLaunchAtLogin;
      keepInTrayOnClose = nextKeepInTrayOnClose;
      if (launchChanged) applyLoginItem(launchAtLogin);
      syncTray();
      emitChanged();
      return snapshot();
    });
    writes = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function handleWindowClose(event, window) {
    if (disposed || sessionEnding || isExiting()) return false;
    if (!shouldStayInTray()) return false;
    if (!tray?.ensureIcon()) return false;
    event.preventDefault();
    if (window && !window.isDestroyed?.()) window.hide();
    emitChanged();
    return true;
  }

  async function prepareForQuit() {
    if (inFlightOffline) await inFlightOffline;
    if (sessionEnding) {
      if (!signedOutNotified) {
        signedOutNotified = true;
        await broadcastOffline('signed_out');
      }
      return 'signed_out';
    }
    if (!exitOfflineSent) {
      exitOfflineSent = true;
      await broadcastOffline('app_exited');
    }
    return 'app_exited';
  }

  function dispose() {
    disposed = true;
    detachPowerMonitor?.();
    tray?.destroy();
  }

  function registerIpc(desktopIpc) {
    desktopIpc.handle('host-background-state', async () => {
      await initialize();
      return snapshot();
    });
    desktopIpc.handle('host-background-set', (patch) => updateSettings(patch));
  }

  return {
    initialize,
    registerIpc,
    snapshot,
    updateSettings,
    syncTray,
    handleWindowClose,
    shouldStayInTray,
    hasTrayIcon,
    isSessionEnding: () => sessionEnding,
    prepareForQuit,
    dispose,
  };
}

module.exports = {
  PREFERENCE_FILENAME,
  createHostBackground,
  loadHostBackgroundPreferences,
  parseHostBackgroundPreferences,
  preferenceFilePath,
  saveHostBackgroundPreferences,
};
