// Windows system tray controller for keeping DROIDEX reachable while its main
// window is hidden in the background (e.g. when Computer Remote is on).

// What the menu says about Remote, one line each.
function remoteTrayStatus({ enabled, status, hostName }) {
  if (!enabled) return ['Remote access is off'];
  if (status === 'error') return ['Remote host not running'];
  return ['Remote host running', `${hostName} · Signed in to Windows`];
}

function createWindowsTray({
  appName,
  iconPath,
  Tray,
  Menu,
  nativeImage,
  openWindow,
  openRemoteSettings,
  quit,
  logError = () => {},
}) {
  let tray = null;
  let status = remoteTrayStatus({ enabled: false });

  function hasIcon() {
    return Boolean(tray && !tray.isDestroyed?.());
  }

  function buildMenu() {
    return Menu.buildFromTemplate([
      ...[appName, ...status].map((label) => ({ label, enabled: false })),
      { type: 'separator' },
      { label: `Open ${appName}`, click: () => openWindow() },
      { label: 'Remote settings', click: () => openRemoteSettings() },
      { label: `Quit ${appName}`, click: () => quit() },
    ]);
  }

  function setStatus(next) {
    if (next.join() === status.join()) return;
    status = next;
    if (hasIcon()) tray.setContextMenu(buildMenu());
  }

  function ensureIcon() {
    if (hasIcon()) return true;
    if (typeof Tray !== 'function' || !Menu || !nativeImage) return false;
    try {
      const loaded = nativeImage.createFromPath(iconPath);
      const image =
        loaded && !loaded.isEmpty?.() && typeof loaded.resize === 'function'
          ? loaded.resize({ width: 32, height: 32 })
          : loaded;
      const instance = new Tray(image);
      instance.setToolTip(appName);
      instance.setContextMenu(buildMenu());
      instance.on?.('click', () => openWindow());
      instance.on?.('double-click', () => openWindow());
      tray = instance;
      return true;
    } catch (error) {
      logError('Could not create the system tray icon', error);
      return false;
    }
  }

  function destroy() {
    if (!tray) return;
    const current = tray;
    tray = null;
    try {
      if (!current.isDestroyed?.()) current.destroy();
    } catch (error) {
      logError('Could not destroy the system tray icon', error);
    }
  }

  return { ensureIcon, setStatus, destroy, hasIcon };
}

module.exports = { createWindowsTray, remoteTrayStatus };
