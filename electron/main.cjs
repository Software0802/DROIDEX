// A terminal or launcher can close its end of these pipes while the app keeps
// running. Logging is best-effort there; other stdio errors still surface.
for (const output of [process.stdout, process.stderr]) {
  output.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

const {
  app,
  BrowserWindow,
  Menu,
  desktopCapturer,
  dialog,
  ipcMain,
  MessageChannelMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  safeStorage,
  session,
  shell,
  systemPreferences,
  Tray,
  webContents,
} = require('electron');

// The installed app never opens a debugging port: through one, another
// program could drive the window and approve its own secret runs.
if (
  app.isPackaged &&
  ['remote-debugging-port', 'remote-debugging-pipe'].some((name) => app.commandLine.hasSwitch(name))
) {
  logExit('remote debugging is disabled in packaged builds');
  app.exit(1);
  return;
}
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const githubVcs = require('./github.cjs');
const { useProfileDirectory } = require('./instanceIdentity.cjs');
const { createTerminalManager } = require('./terminal.cjs');
const { createTerminalSubscriptionRegistry } = require('./terminalPort.cjs');
const { createPerformanceMetricsCollector } = require('./performanceMetrics.cjs');
const { createNativeBrowserManager } = require('./nativeBrowser.cjs');
const { createNativeBrowserShortcuts } = require('./nativeBrowserShortcuts.cjs');
const { createNativeBrowserRequests } = require('./nativeBrowserRequests.cjs');
const { createPowerTier } = require('./powerTier.cjs');
const { createRootAccessRegistry } = require('./filesPathSecurity.cjs');
const localImages = require('./localImages.cjs');
const favicons = require('./favicons.cjs');
const { createKeepAwake } = require('./keepAwake.cjs');
const { createBackgroundTray } = require('./tray.cjs');
const { createWindowsTray, remoteTrayStatus } = require('./windowsTray.cjs');
const { createHostBackground } = require('./hostBackground.cjs');
const { createLinkPreviews } = require('./linkPreviews.cjs');
const canvasPreview = require('./canvasPreview.cjs');
const { createCanvasPreviewHosts } = require('./canvasPreviewHosts.cjs');
const {
  createCanvasImageImporter,
  createProjectImageRequests,
} = require('./canvasImageImport.cjs');
const { createCanvasImageSave } = require('./canvasImageSave.cjs');
const { createSidecarSupervisor } = require('./sidecar.cjs');
const { loadLoginPath } = require('./loginPath.cjs');
const { getApiKey } = require('./apiKeyStore.cjs');
const { installAppQuit } = require('./appQuit.cjs');
const { installApplicationMenu } = require('./applicationMenu.cjs');
const { createAppUpdater } = require('./appUpdater.cjs');
const { createDiagnostics } = require('./diagnostics.cjs');
const { createPrivacyMode } = require('./privacyMode.cjs');
const { createUsageAnalytics } = require('./usageAnalytics.cjs');
const { createRemoteAccess } = require('./remoteAccess.cjs');
const { createComputerRemote } = require('./computerRemote.cjs');
const { createAgentSecrets } = require('./agentSecrets.cjs');
const { registerAgentSecretsIpc } = require('./agentSecretsIpc.cjs');
const { createBrowserSignInImport } = require('./browserSignInImport.cjs');
const { registerBrowserSignInsIpc } = require('./browserSignInsIpc.cjs');
const { createMacPermissions, registerMacPermissionsIpc } = require('./macPermissions.cjs');
const { registerSimulatorIpc } = require('./simulatorIpc.cjs');
const { createSimulatorRequests } = require('./simulatorRequests.cjs');
const { createDesktopIpc } = require('./desktopIpc.cjs');
const { createRemoteDesktop } = require('./remoteDesktop.cjs');
const { createProfileUsage } = require('./profileUsage.cjs');
const {
  preferenceFilePath: hardwareAccelerationPreferenceFilePath,
  readHardwareAccelerationPreferenceSync,
} = require('./hardwareAcceleration.cjs');
const {
  applyWindowAppearance,
  createWindowAppearanceUpdater,
  preferenceFilePath: windowAppearancePreferenceFilePath,
} = require('./windowAppearance.cjs');
const { closeAllDesktopNotifications } = require('./notifications.cjs');
const {
  appRoot,
  sidecarEntry,
  canvasRuntimeDir,
  agentDesktop,
  sidecarCwd,
  readBuildMetadata,
} = require('./appPaths.cjs');
const { createAppProtocols } = require('./appProtocols.cjs');
const { createWebContentsPolicy } = require('./webContentsPolicy.cjs');
const {
  createMainWindowController,
  cancelMainWindowReveal,
  getMainWindow,
  assertMainRenderer,
  focusMainWindow,
  isWindowUsable,
} = require('./mainWindow.cjs');
const { getAppIconMode, applyAppIcon } = require('./appIcon.cjs');
const { createNotificationActivation } = require('./notificationActivation.cjs');
const { registerNotificationIpc } = require('./notificationIpc.cjs');
const profileImport = require('./profileImport.cjs');
const { registerRendererStorageIpc } = require('./rendererStorageIpc.cjs');
const { registerDiagnosticsIpc } = require('./diagnosticsIpc.cjs');
const { registerAppPreferencesIpc } = require('./appPreferencesIpc.cjs');
const { registerFilesIpc } = require('./filesIpc.cjs');
const { registerCanvasIpc } = require('./canvasIpc.cjs');
const { registerSourceControlIpc } = require('./sourceControlIpc.cjs');
const { registerTerminalIpc } = require('./terminalIpc.cjs');
const { registerBrowserIpc } = require('./browserIpc.cjs');

const APP_NAME = 'DROIDEX';
// An explicit profile override means a second dev instance is running beside
// the main one; its sidecar then gets an isolated history state dir so the two
// instances never fight over the history writer lease.
const configuredUserData = process.env.DROIDEX_USER_DATA_DIR;
const userDataOverride = configuredUserData?.trim() ? configuredUserData : undefined;
if (userDataOverride && !path.isAbsolute(userDataOverride)) {
  throw new Error('DROIDEX_USER_DATA_DIR must be an absolute path.');
}
const configuredDataRoot = process.env.DROIDEX_DATA_ROOT;
const dataRootOverride = configuredDataRoot?.trim() ? configuredDataRoot : undefined;
if (dataRootOverride && !path.isAbsolute(dataRootOverride)) {
  throw new Error('DROIDEX_DATA_ROOT must be an absolute path.');
}
const configuredProfileChannel = process.env.DROIDEX_PROFILE_CHANNEL?.trim().toLowerCase();
const explicitProfileChannel =
  configuredProfileChannel === 'prod' ||
  configuredProfileChannel === 'dev' ||
  configuredProfileChannel === 'custom'
    ? configuredProfileChannel
    : undefined;
// Dev builds all show in the Dock as the same "Electron" tile; the window title
// (listed in the tile's menu) and the Dock badge say which one this is.
const devInstance = app.isPackaged ? null : describeDevInstance();
// Set only by quit paths that know their cause; a Dock, menu or signal quit leaves it null.
let quitReason = null;
const buildMetadata = readBuildMetadata();
const appName = buildMetadata.appName || APP_NAME;
const profileChannel =
  appName === 'DROIDEX Dev' || path.basename(userDataOverride || '').toLowerCase() === 'droidex dev'
    ? 'dev'
    : (explicitProfileChannel ?? (userDataOverride ? 'custom' : 'prod'));
const terminalManager = createTerminalManager({
  acquireAdmission: (cwd) => sidecarSupervisor.acquireTerminalAdmission(cwd),
  defaultCwd: async () => {
    const chatCwd = path.join(app.getPath('userData'), 'chats');
    await fsp.mkdir(chatCwd, { recursive: true });
    return chatCwd;
  },
});
const terminalSubscriptions = createTerminalSubscriptionRegistry(terminalManager);
const desktopIpc = createDesktopIpc({ ipcMain, assertRenderer: assertMainRenderer });
const remoteDesktop = createRemoteDesktop({
  desktopIpc,
  MessageChannelMain,
  subscribeTerminal: (sender, id, port) => terminalSubscriptions.subscribe(sender, id, port),
});
const performanceMetrics = createPerformanceMetricsCollector({
  countPtys: () => terminalManager.count(),
  listWebContents: () => webContents.getAllWebContents(),
  nativeBrowserCounts: () => nativeBrowserManager.resourceCounts(),
  terminalCounts: () => terminalManager.resourceCounts(),
  powerTier: () => powerTier.current(),
  onSample: (metrics) => powerTier.noteRss(metrics.memory.rssBytes),
});
const filesRootAccess = createRootAccessRegistry();
const diagnostics = createDiagnostics({
  app,
  loadSentry: () => require('@sentry/electron/main'),
  dsn: buildMetadata.sentryDsn,
  logError: (message, error) => console.error('[diagnostics] %s:', message, error),
});
const agentSecrets = createAgentSecrets({
  app,
  isPrivacyModeEnabled: () => privacyMode.isEnabled(),
  safeStorage,
  notifyChanged: () => {
    if (isWindowUsable(getMainWindow())) getMainWindow().webContents.send('secrets-changed');
  },
  browserLogins: () => nativeBrowserManager.logins,
});
const macPermissions = createMacPermissions({
  app,
  systemPreferences,
  desktopCapturer,
  shell,
  isSignedRelease: buildMetadata.isSignedRelease,
  logError: (message, error) => console.error('[permissions] %s:', message, error),
});
let simulators = null;
let dictation = null;
function loadSimulators() {
  simulators ??= require('./simulators.cjs').createSimulators({
    onChange: (state) => {
      if (isWindowUsable(getMainWindow()))
        getMainWindow().webContents.send('simulator-changed', state);
    },
  });
  return simulators;
}
let simulatorBuilds = null;
function loadSimulatorBuilds() {
  simulatorBuilds ??= require('./simulatorBuild.cjs').createSimulatorBuilds({
    simulators: loadSimulators(),
    buildsFolder: path.join(app.getPath('userData'), 'simulator-builds'),
  });
  return simulatorBuilds;
}
const simulatorRequests = createSimulatorRequests({
  simulators: loadSimulators,
  builds: loadSimulatorBuilds,
});
const SIMULATORS_CLOSE_MS = 10_000;
const forgetShownSimulators = () => simulators?.hideAll();
/** Waits a while for builds to end, and for what DROIDEX started to shut down. */
async function closeSimulators() {
  const closed = Promise.all([simulatorBuilds?.cancelAll(), simulators?.closeAll()]);
  try {
    await Promise.race([closed, delay(SIMULATORS_CLOSE_MS)]);
  } catch (error) {
    console.error('[quit] Could not shut down a simulator:', error);
  }
}
const keepAwakeForBot = createKeepAwake(powerSaveBlocker);
const keepAwakeForProject = createKeepAwake(powerSaveBlocker);
const sidecarSupervisor = createSidecarSupervisor({
  initialEnvReady: loadLoginPath(),
  entryPath: sidecarEntry,
  canvasRuntimeDir,
  agentDesktop,
  cwd: sidecarCwd,
  userData: () => app.getPath('userData'),
  historyDir: () => (userDataOverride ? path.join(userDataOverride, 'history') : undefined),
  profileChannel: () => profileChannel,
  dataRoot: () => dataRootOverride,
  readFactoryApiKey: getApiKey,
  onUnexpectedExit: (error) => diagnostics.captureException(error, { process: 'sidecar' }),
  onMessage: (message, reply, runEnded) => {
    if (message?.type === 'bot.keepAwake') {
      keepAwakeForBot(message.isOn === true && !runEnded());
      return;
    }
    if (message?.type === 'project.keepAwake') {
      keepAwakeForProject(message.isOn === true && !runEnded());
      return;
    }
    if (agentSecrets.handleSidecarMessage(message, reply, runEnded)) return;
    if (computerRemote.handleSidecarMessage(message)) return;
    if (simulatorRequests.handle(message, reply, runEnded)) return;
    if (!projectImageRequests(message, reply, runEnded))
      void nativeBrowserRequests.handle(message, reply, runEnded);
  },
});
const importCanvasImage = createCanvasImageImporter(nativeImage, sidecarSupervisor);
const projectImageRequests = createProjectImageRequests(importCanvasImage, sidecarSupervisor);
sidecarSupervisor.subscribe((status) => {
  // Bot's work ends with its process, and the next one says when it starts again.
  if (!status.processAlive) {
    keepAwakeForBot(false);
    keepAwakeForProject(false);
  }
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sidecar-status', status);
  }
  remoteDesktop.broadcast('sidecar-status', status);
});
const appUpdater = createAppUpdater({
  isPrivacyModeEnabled: () => privacyMode.isEnabled(),
  app,
  loadAutoUpdater: () => require('electron-updater').autoUpdater,
  installMode: buildMetadata.updateInstallMode,
  sparkleFeedUrl: buildMetadata.sparkleFeedUrl,
  sparkleUpdater: () => require('@droidex/sparkle-updater'),
  onState: (state) => {
    const window = getMainWindow();
    if (isWindowUsable(window)) window.webContents.send('app-update-changed', state);
  },
  ask: askAboutUpdate,
  confirmRestart: () => appQuit.confirmRestart(),
  logError: (message, error) => console.error('[update] %s:', message, error),
});
const canvasPreviewHosts = createCanvasPreviewHosts({
  log: (message) => console.warn('[canvas-preview] %s', message),
  canCapture: () => powerMonitor.getSystemIdleState(1) !== 'locked',
});
const saveCanvasImage = createCanvasImageSave({
  dialog,
  fs: fsp,
  takeCapture: canvasPreviewHosts.takeCapture,
  getWindow: getMainWindow,
  sidecar: sidecarSupervisor,
});

const nativeBrowserShortcuts = createNativeBrowserShortcuts({ getMainWindow });
const nativeBrowserManager = createNativeBrowserManager({
  app,
  appName,
  session,
  nativeImage,
  dialog,
  safeStorage,
  getMainWindow,
  onBrowserInput: nativeBrowserShortcuts.handleInput,
  preloadPath: path.join(__dirname, 'nativeBrowserPreload.cjs'),
  getHostAppUrl: () => process.env.ELECTRON_START_URL || getMainWindow()?.webContents.getURL(),
  sendToRenderer: (channel, payload) => {
    if (isWindowUsable(getMainWindow())) getMainWindow().webContents.send(channel, payload);
  },
});
const { installWebviewAttachment, registerMediaPermissions } = createWebContentsPolicy({
  nativeBrowserManager,
  canvasPreviewHosts,
});
const nativeBrowserRequests = createNativeBrowserRequests({
  manager: nativeBrowserManager,
  notifyRenderer: (channel, payload) => {
    if (isWindowUsable(getMainWindow())) getMainWindow().webContents.send(channel, payload);
  },
});

const MEMORY_PRESSURE_RSS_BYTES = Number(
  process.env.DROID_MEMORY_PRESSURE_RSS_BYTES ?? 1.5 * 1024 * 1024 * 1024,
);
const powerTier = createPowerTier({
  powerMonitor,
  rssPressureBytes: MEMORY_PRESSURE_RSS_BYTES,
});

app.setName(appName);
if (process.platform === 'win32' && buildMetadata.appUserModelId)
  app.setAppUserModelId(buildMetadata.appUserModelId);
// Must run before the app is ready: the renderer loads transcript images through
// this scheme, and Chromium only treats it as a normal, fetchable origin when it
// is declared up front.
protocol.registerSchemesAsPrivileged([
  {
    scheme: localImages.LOCAL_IMAGE_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
  // Site icons for links in the transcript (see favicons.cjs).
  {
    scheme: favicons.FAVICON_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  // The trusted intermediate and its owned image/font subresources. Font
  // loading from an opaque srcdoc needs CORS, while connect-src still denies
  // generated fetches.
  {
    scheme: canvasPreview.CANVAS_PREVIEW_SCHEME,
    privileges: { standard: true, secure: true, corsEnabled: true },
  },
]);
// Overridable so a second dev instance (e.g. a feature worktree) can run beside
// the main one without fighting over the Chromium profile lock.
const userDataPath = userDataOverride || path.join(app.getPath('appData'), appName);
try {
  profileImport.finish(userDataPath);
} catch (error) {
  // The profile is as it was before the import, which can be run again.
  console.error('[import] could not finish:', error);
}
try {
  fs.mkdirSync(userDataPath, { recursive: true });
} catch (cause) {
  throw new Error(
    'Cannot create the DROIDEX profile directory. Check its permissions and ensure it is a directory, or set DROIDEX_USER_DATA_DIR to a writable absolute directory.',
    { cause },
  );
}
app.setPath('userData', userDataPath);
useProfileDirectory(userDataPath);
const privacyMode = createPrivacyMode({ userDataPath });
if (!app.isPackaged) {
  // Electron turns SIGTERM, SIGINT and SIGHUP into the same clean exit 0 as a
  // Dock or menu Quit; this makes it log "Handling shutdown for signal N" first.
  app.commandLine.appendSwitch('enable-logging');
  app.commandLine.appendSwitch('log-level', '2');
  app.commandLine.appendSwitch('vmodule', 'electron_browser_main_parts_posix=1');
}
// One app per profile. A second copy on the same profile, such as a dev build
// an agent launches without its own DROIDEX_USER_DATA_DIR, would boot a sidecar
// that reaps every agent process this one recorded.
if (!app.requestSingleInstanceLock()) {
  logExit('another instance already owns this profile');
  app.exit(0);
  return;
}
// Startup makes the first window; one made here before it would be a second.
app.on('second-instance', () => {
  if (getMainWindow()) focusMainWindow();
  // Left running behind its tray/top bar icon, so open the window that was closed.
  else if (tray?.hasIcon() || hostBackground.hasTrayIcon()) reopenMainWindow();
});
const hardwareAccelerationPreferencePath = hardwareAccelerationPreferenceFilePath(
  app.getPath('userData'),
);
const windowAppearancePreferencePath = windowAppearancePreferenceFilePath(app.getPath('userData'));
const updateWindowAppearance = createWindowAppearanceUpdater({
  filePath: windowAppearancePreferencePath,
  applyWindowAppearance: (appearance) => applyWindowAppearance(getMainWindow(), appearance),
});
if (
  !readHardwareAccelerationPreferenceSync({ filePath: hardwareAccelerationPreferencePath }).enabled
) {
  app.disableHardwareAcceleration();
}
// Before diagnostics writes into userData, or a new install looks like an old one.
const remoteAccess = createRemoteAccess({
  app,
  isPrivacyModeEnabled: () => privacyMode.isEnabled(),
  safeStorage,
  powerSaveBlocker,
  hostModule: path.join(
    app.isPackaged ? process.resourcesPath : appRoot(),
    'sidecar/dist/remoteHost.mjs',
  ),
  bridgeInfo: () => sidecarSupervisor.getBridgeInfo(),
  desktop: remoteDesktop,
  changed: (state) => {
    if (state.pending.length && !isWindowUsable(getMainWindow())) void openMainWindow();
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('remote-state-changed', state);
  },
});
const computerRemote = createComputerRemote({
  app,
  safeStorage,
  hostModule: path.join(
    app.isPackaged ? process.resourcesPath : appRoot(),
    'sidecar/dist/remoteHost.mjs',
  ),
  bridgeInfo: () => sidecarSupervisor.getBridgeInfo(),
  computerAuthority: (action, ...args) => sidecarSupervisor.computerAuthority(action, ...args),
  computerAuthorityRun: () => sidecarSupervisor.computerAuthorityRun(),
  acquireTerminalAdmission: (cwd) => sidecarSupervisor.acquireTerminalAdmission(cwd),
  defaultTerminalCwd: async () => {
    const chatCwd = path.join(app.getPath('userData'), 'chats');
    await fsp.mkdir(chatCwd, { recursive: true });
    return chatCwd;
  },
  changed: (state) => {
    windowsTray?.setStatus(remoteTrayStatus(state));
    hostBackground.syncTray({
      hasConnectedDevice: Array.isArray(state.devices) && state.devices.some((d) => d.connected),
    });
    const mainWindow = getMainWindow();
    const needsWindow =
      !isWindowUsable(mainWindow) ||
      (!mainWindow.isVisible() && !hostBackground.snapshot().screenLocked);
    if (state.pending.length && needsWindow) void openMainWindow();
    if (isWindowUsable(mainWindow))
      mainWindow.webContents.send('computer-remote-state-changed', state);
  },
  policyChanged: (policy) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-policy-changed', policy);
  },
  sessionsChanged: (hostSessions) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-sessions-changed', hostSessions);
  },
  sessionEvent: (envelope) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-session-event', envelope);
  },
  sessionResync: (resync) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-session-resync', resync);
  },
  sessionRevoked: (revoked) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-session-revoked', revoked);
  },
  terminalStateChanged: (state) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-terminal-state-changed', state);
  },
  terminalOutput: (envelope) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-terminal-output', envelope);
  },
  terminalExit: (envelope) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-terminal-exit', envelope);
  },
  terminalRevoked: (envelope) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-terminal-revoked', envelope);
  },
  hostPreviewPortsChanged: (ports) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-preview-ports-changed', ports);
  },
  remotePreviewPortsChanged: (payload) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-preview-host-ports-changed', payload);
  },
  previewProxiesChanged: (proxies) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-preview-proxies-changed', proxies);
  },
  previewProxyClosed: (envelope) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-preview-proxy-closed', envelope);
  },
  authorizedDirsChanged: (dirs) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('computer-remote-authorized-dirs-changed', dirs);
  },
});
const windowsTray =
  process.platform === 'win32'
    ? createWindowsTray({
        appName,
        iconPath: path.join(__dirname, 'assets', 'icon.png'),
        Tray,
        Menu,
        nativeImage,
        openWindow: () => reopenMainWindow(),
        openRemoteSettings,
        quit: () => {
          quitReason = 'tray menu';
          app.quit();
        },
        logError: (message, error) => console.error('[tray] %s:', message, error),
      })
    : null;
const hostBackground = createHostBackground({
  app,
  powerMonitor,
  platform: process.platform,
  userDataPath,
  isIsolatedProfile: Boolean(userDataOverride),
  tray: windowsTray,
  isComputerRemoteEnabled: () => computerRemote.isEnabled(),
  isExiting: () => appQuit.isExiting(),
  isMainWindowVisible: () => {
    const window = getMainWindow();
    return Boolean(isWindowUsable(window) && window.isVisible());
  },
  onNotifyOffline: (reason) => computerRemote.notifyHostOffline(reason, { disconnect: true }),
  onNotifyOnline: () => computerRemote.notifyHostOnline(),
  onSessionEnd: () => {
    quitReason = 'windows session ended';
    app.quit();
  },
  onChanged: (state) => {
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('host-background-state-changed', state);
  },
  logError: (message, error) => console.error('[host-background] %s:', message, error),
});
const profileUsage = createProfileUsage({ bridgeInfo: () => sidecarSupervisor.getBridgeInfo() });

const usageAnalytics = createUsageAnalytics({
  app,
  privacyMode,
  ...buildMetadata.posthog,
  logError: (message, error) => console.error('[usage-analytics] %s:', message, error),
});
usageAnalytics.notePriorInstall();
app.on('browser-window-focus', () => void usageAnalytics.reportActive());
const diagnosticsInitialization = diagnostics.initialize();
const { registerLocalImageProtocol, registerFaviconProtocol, registerCanvasPreviewProtocol } =
  createAppProtocols({ app, session, nativeImage, sidecarSupervisor, canvasPreviewHosts });
const notificationActivation = createNotificationActivation({ openMainWindow });
const { deliverPendingNotificationOpen } = notificationActivation;
// Linux only: macOS has the Dock for this.
const tray =
  process.platform === 'linux'
    ? createBackgroundTray({
        appName,
        iconPath: path.join(__dirname, 'assets', 'icon.png'),
        Tray,
        Menu,
        nativeImage,
        dialog,
        execFile,
        openWindow: () => reopenMainWindow(),
        quit: () => app.quit(),
        isExiting: () => appQuit.isExiting(),
        logError: (message, error) => console.error('[tray] %s:', message, error),
      })
    : null;
const { createMainWindow, reloadFromMenu } = createMainWindowController({
  appName,
  devInstance,
  installWebviewAttachment,
  deliverPendingNotificationOpen,
  reloadFocusedBrowser: nativeBrowserManager.reloadFocused,
  closeRendererOwnedTerminals: () => {
    terminalSubscriptions.clear();
    terminalManager.closeAll();
  },
  forgetBrowserWatchers: nativeBrowserManager.forgetWatchers,
  forgetShownSimulators,
  cleanupClosedWindow: () => {
    const keepBackgroundWork = hostBackground.shouldStayInTray() && !appQuit.isExiting();
    nativeBrowserManager.closeAll();
    if (!keepBackgroundWork) terminalManager.closeAll();
    terminalSubscriptions.clear();
    filesRootAccess.clear();
    canvasPreviewHosts.clear();
    forgetShownSimulators();
  },
  attachPowerTier: (window) => {
    powerTier.attachWindow(window);
    hostBackground.attachWindow(window);
  },
  onClose: (event, window) => {
    if (hostBackground.handleWindowClose(event, window)) return;
    tray?.handleClose(event, window);
  },
  onShow: () => hostBackground.syncTray(),
  getInitialWindowAppearance: () => updateWindowAppearance.getCurrent(),
});
// Startup and activation wait for the preview guest session's network to be off.
// An activation during startup waits here rather than racing a second window.
const previewSessionReady = app.whenReady().then(() => registerCanvasPreviewProtocol());

function openMainWindow() {
  return previewSessionReady.then(
    () => {
      if (!getMainWindow()) createMainWindow();
      else focusMainWindow();
    },
    (error) => {
      console.error('Canvas preview session setup failed; no window was opened:', error);
    },
  );
}

function openRemoteSettings() {
  void openMainWindow().then(() => {
    const window = getMainWindow();
    if (!isWindowUsable(window)) return;
    const { webContents } = window;
    const open = () => webContents.send('open-remote-settings');
    if (webContents.isLoading()) webContents.once('did-finish-load', open);
    else open();
  });
}

app.whenReady().then(async () => {
  void diagnosticsInitialization.catch((error) => {
    console.error('[diagnostics] initialization failed:', error);
  });
  installApplicationMenu({
    Menu,
    app,
    appName,
    appUpdater,
    reload: reloadFromMenu,
    shell,
    logError: (message) => console.error('[menu] %s', message),
  });
  remoteAccess.registerIpc(desktopIpc);
  computerRemote.registerIpc(desktopIpc);
  hostBackground.registerIpc(desktopIpc);
  void hostBackground
    .initialize()
    .catch((error) => console.error('[host-background] initialization failed:', error));
  registerAgentSecretsIpc({ ipcMain, assertRenderer: assertMainRenderer, agentSecrets });
  void agentSecrets.startConnections();
  registerBrowserSignInsIpc({
    ipcMain,
    assertRenderer: assertMainRenderer,
    logins: nativeBrowserManager.logins,
    profiles: nativeBrowserManager.profiles,
    signInImport: createBrowserSignInImport({ cookieStore: nativeBrowserManager.cookieStore }),
  });
  registerSimulatorIpc({
    ipcMain,
    assertRenderer: assertMainRenderer,
    simulators: loadSimulators,
    builds: loadSimulatorBuilds,
  });
  if (process.platform === 'darwin') {
    registerMacPermissionsIpc({ ipcMain, assertRenderer: assertMainRenderer, macPermissions });
    dictation = require('./dictation/ipc.cjs')({
      ipcMain,
      assertRenderer: assertMainRenderer,
      userDataPath,
      systemPreferences,
      shell,
      notify: (kind, value) => {
        if (isWindowUsable(getMainWindow()))
          getMainWindow().webContents.send(
            kind === 'progress' ? 'dictation-model-progress' : 'dictation-model-changed',
            value,
          );
      },
    });
    void macPermissions.removeOutdatedEntries();
  }
  profileImport.registerProfileImportIpc({
    ipcMain,
    assertRenderer: assertMainRenderer,
    profile: userDataPath,
    restart: async () => {
      await sidecarSupervisor.stop();
      relaunchApp();
    },
    logError: (message, error) => console.error('[import] %s:', message, error),
  });
  profileUsage.registerIpc(desktopIpc);
  sidecarSupervisor.registerIpc(desktopIpc);
  registerNotificationIpc({ desktopIpc, remoteAccess, notificationActivation });
  desktopIpc.handle('get-performance-metrics', () => {
    return performanceMetrics.collect();
  });
  desktopIpc.handle('system-idle-time', () => {
    return powerMonitor.getSystemIdleTime();
  });
  desktopIpc.handle('power-tier', () => {
    return powerTier.snapshot();
  });
  const linkPreviews = createLinkPreviews({
    userAgent: session.defaultSession.getUserAgent(),
    runGh: githubVcs.gh,
  });
  desktopIpc.handle('link-preview', ({ url }) => linkPreviews.load(url));
  registerRendererStorageIpc({ desktopIpc, remoteDesktop });
  appUpdater.registerIpc(desktopIpc);
  registerDiagnosticsIpc({ desktopIpc, diagnostics });
  privacyMode.registerIpc(desktopIpc);
  privacyMode.subscribe((enabled) => {
    const window = getMainWindow();
    if (isWindowUsable(window)) window.webContents.send('privacy-mode-changed', enabled);
  });
  usageAnalytics.registerIpc(desktopIpc);
  registerAppPreferencesIpc({
    desktopIpc,
    hardwareAccelerationPreferencePath,
    updateWindowAppearance,
    relaunchApp,
  });
  registerFilesIpc({ desktopIpc, filesRootAccess });
  registerCanvasIpc({
    sidecarSupervisor,
    importCanvasImage,
    canvasPreviewHosts,
    saveCanvasImage,
    agentSecrets,
  });
  registerSourceControlIpc({ desktopIpc });
  registerTerminalIpc({ desktopIpc, terminalManager, terminalSubscriptions });
  registerBrowserIpc({
    desktopIpc,
    nativeBrowserManager,
    nativeBrowserRequests,
    nativeBrowserShortcuts,
  });
  registerLocalImageProtocol();
  registerMediaPermissions();
  registerFaviconProtocol();
  void sidecarSupervisor.start().catch((error) => console.error(error));
  await openMainWindow();
  void tray?.ensureIcon();
  powerTier.start();
  sidecarSupervisor.setPowerTier(powerTier.current());
  const metricsTimer = setInterval(() => performanceMetrics.collect(), 30_000);
  metricsTimer.unref?.();
  powerTier.onChange((tier) => {
    sidecarSupervisor.setPowerTier(tier);
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('power-tier', { ...powerTier.snapshot(), tier });
  });
  powerTier.onMemoryPressure(() => {
    terminalManager.trimReplay();
    if (isWindowUsable(getMainWindow()))
      getMainWindow().webContents.send('memory-pressure', { at: Date.now() });
  });
  // Pin the DROIDEX mark on the dock/taskbar up front so OS notifications
  // inherit it instead of the bare Electron atom in dev builds.
  applyAppIcon();
  if (devInstance && process.platform === 'darwin' && app.dock)
    app.dock.setBadge(devInstance.badge);
  // Repaint the icon when the OS appearance flips while 'system' is selected.
  nativeTheme.on('updated', () => {
    if (getAppIconMode() === 'system') applyAppIcon();
  });
  void remoteAccess
    .resume()
    .catch(() =>
      console.error('[remote] Could not resume. Open Remote settings to review configuration.'),
    );
  void computerRemote
    .resume()
    .catch(() =>
      console.error(
        '[computer-remote] Could not resume. Open Remote settings to review configuration.',
      ),
    );
  // The relay socket rarely survives sleep, and it can look open long after.
  powerMonitor.on('resume', () => remoteAccess.reconnect());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !tray?.hasIcon() && !hostBackground.hasTrayIcon())
    quitReason = 'all windows closed';
});

const DOCUMENT_SAVE_MS = 2000;
// The page's own timer can run a second late in a window that is not visible.
const DOCUMENT_ANSWER_MS = DOCUMENT_SAVE_MS + 1500;

const appQuit = installAppQuit({
  app,
  dialog,
  platform: process.platform,
  sidecar: sidecarSupervisor,
  getMainWindow: () => (isWindowUsable(getMainWindow()) ? getMainWindow() : null),
  openMainWindow,
  keepsSidecarWithoutWindows: () => remoteAccess.isEnabled() || computerRemote.isEnabled(),
  hasTrayIcon: () => Boolean(tray?.hasIcon() || hostBackground.hasTrayIcon()),
  hideWindows: () => {
    cancelMainWindowReveal();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && window.isVisible()) window.hide();
    }
  },
  isRestartConfirmed: isRestartingToUpdate,
  isForcedQuit: () => hostBackground.isSessionEnding(),
  stopsRemoteAccess: () => process.platform === 'win32' && computerRemote.isEnabled(),
  needsAsyncQuit: () => remoteAccess.isEnabled() || computerRemote.isEnabled(),
  prepareQuit: async () => {
    await hostBackground.prepareForQuit();
    await Promise.all([
      remoteAccess.close().catch(() => console.error('[remote] Could not flush local state')),
      computerRemote
        .close()
        .catch(() => console.error('[computer-remote] Could not flush local state')),
    ]);
    hostBackground.dispose();
  },
  saveDocuments,
  closeSimulators,
  closeServices: () => {
    if (isRestartingToUpdate()) quitReason = 'restarting into an update';
    logExit(quitReason ?? 'Quit from the app menu, the Dock, or a signal logged above');
    hostBackground.dispose();
    void remoteAccess.close().catch(() => console.error('[remote] Could not flush local state'));
    void computerRemote
      .close()
      .catch(() => console.error('[computer-remote] Could not flush local state'));
    githubVcs.cancelSetup();
    closeAllDesktopNotifications();
    terminalManager.closeAll();
    terminalSubscriptions.clear();
    filesRootAccess.clear();
    void dictation?.stop().catch((error) => console.error('[dictation] Could not stop:', error));
    void closeSimulators();
  },
  logError: (message, error) => console.error('[quit] %s:', message, error),
});

app.on('activate', reopenMainWindow);

function reopenMainWindow() {
  void openMainWindow().then(() => {
    deliverPendingNotificationOpen();
  });
  void sidecarSupervisor.start().catch((error) => console.error(error));
  void remoteAccess
    .resume()
    .catch(() =>
      console.error('[remote] Could not resume. Open Remote settings to review configuration.'),
    );
  void computerRemote
    .resume()
    .catch(() =>
      console.error(
        '[computer-remote] Could not resume. Open Remote settings to review configuration.',
      ),
    );
}

app.on('child-process-gone', (_event, details) => {
  const error = new Error(
    `Electron child process exited: type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`,
  );
  console.error(error.message);
  diagnostics.captureException(error, { process: details.type, reason: details.reason });
});

function describeDevInstance() {
  const startUrl = process.env.ELECTRON_START_URL;
  const port = startUrl && URL.canParse(startUrl) ? new URL(startUrl).port : '';
  const profile = userDataOverride ? path.basename(userDataOverride) : '';
  if (!port && !profile) return null;
  const name = [port && `:${port}`, profile].filter(Boolean).join(' ');
  return { title: `${APP_NAME} dev ${name}`, badge: port || profile };
}

function logExit(reason) {
  console.warn(
    '[lifecycle] pid %d exiting after %ds: %s',
    process.pid,
    Math.round(process.uptime()),
    reason,
  );
}

// Answers the titles of the documents that could not be saved.
async function saveDocuments() {
  const window = getMainWindow();
  if (!isWindowUsable(window)) return [];
  const unsaved = window.webContents.executeJavaScript(
    `window.droidexSaveDocuments?.(${DOCUMENT_SAVE_MS})`,
  );
  try {
    // A page that cannot answer must not keep the app from quitting.
    return (await Promise.race([unsaved, delay(DOCUMENT_ANSWER_MS)])) ?? [];
  } catch (error) {
    console.error('[quit] Could not save open documents', error);
    return [];
  }
}

function isRestartingToUpdate() {
  return appUpdater.state().status === 'restarting';
}

// A sheet on the main window, so it cannot slip behind another app.
async function askAboutUpdate({ message, detail, action }) {
  const options = {
    type: 'info',
    message,
    detail,
    buttons: action ? [action, 'Not Now'] : ['OK'],
    defaultId: 0,
    cancelId: action ? 1 : 0,
  };
  const window = getMainWindow();
  const { response } = isWindowUsable(window)
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return Boolean(action) && response === 0;
}

function relaunchApp() {
  logExit('relaunch requested');
  app.relaunch();
  app.exit(0);
}
