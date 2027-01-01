// Linux has no Dock, so closing the window leaves the app running only while an
// icon in the top bar can bring it back. Without a place for that icon, closing
// asks instead, so nothing runs where the user cannot reach it.

// Electron says nothing when a desktop cannot show a tray icon, so ask D-Bus the
// question Chromium asks before it registers one. Any failure counts as no.
const HOST_QUERY = [
  'call',
  '--session',
  '--dest=org.kde.StatusNotifierWatcher',
  '--object-path=/StatusNotifierWatcher',
  '--method=org.freedesktop.DBus.Properties.Get',
  'org.kde.StatusNotifierWatcher',
  'IsStatusNotifierHostRegistered',
];
const HOST_QUERY_MS = 3000;

function createBackgroundTray({
  appName,
  iconPath,
  Tray,
  Menu,
  nativeImage,
  dialog,
  execFile,
  openWindow,
  quit,
  isExiting,
  logError,
}) {
  let tray = null;
  let closing = null;
  const closable = new WeakSet();

  function hasTrayHost() {
    return new Promise((resolve) => {
      execFile('gdbus', HOST_QUERY, { timeout: HOST_QUERY_MS }, (error, stdout) =>
        resolve(!error && stdout.includes('true')),
      );
    });
  }

  // Chromium registers the icon once, so it is only made when there is a host.
  async function ensureIcon() {
    if (!(await hasTrayHost())) return false;
    if (!tray) {
      tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 22, height: 22 }));
      tray.setToolTip(appName);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: `Open ${appName}`, click: openWindow },
          { type: 'separator' },
          { label: `Quit ${appName}`, click: quit },
        ]),
      );
    }
    return true;
  }

  function handleClose(event, window) {
    // A quit closes the window too, and must not be held up.
    if (closable.delete(window) || isExiting()) return;
    event.preventDefault();
    // These two lines tell a close that never arrived from one that went unanswered.
    console.log('[window] close requested');
    closing ??= closeOrAsk(window)
      .catch((error) => logError('Could not close the window', error))
      .finally(() => {
        closing = null;
      });
  }

  async function closeOrAsk(window) {
    const staysReachable = await ensureIcon();
    if (window.isDestroyed()) return;
    if (staysReachable) {
      closable.add(window);
      window.close();
      return;
    }
    console.log('[window] asking to minimize or quit');
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: `Minimize or quit ${appName}?`,
      detail: `This desktop cannot show an icon in the top bar, so a closed window could not be brought back. Minimize to keep agents, Bot and your phone connection running.`,
      buttons: ['Cancel', 'Minimize', 'Quit'],
      defaultId: 1,
      cancelId: 0,
    });
    if (response === 1 && !window.isDestroyed()) window.minimize();
    if (response === 2) quit();
  }

  return { ensureIcon, handleClose, hasIcon: () => tray !== null };
}

module.exports = { createBackgroundTray };
