// Windows system tray controller for keeping DROIDEX reachable while its main
// window is hidden in the background (e.g. when Computer Remote is on).

function createWindowsTray({
  appName,
  iconPath,
  Tray,
  Menu,
  nativeImage,
  openWindow,
  quit,
  logError = () => {},
}) {
  let tray = null;

  function hasIcon() {
    return Boolean(tray && !tray.isDestroyed?.());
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
      instance.setContextMenu(
        Menu.buildFromTemplate([
          { label: `Open ${appName}`, click: () => openWindow() },
          { type: 'separator' },
          { label: `Quit ${appName}`, click: () => quit() },
        ]),
      );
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

  return { ensureIcon, destroy, hasIcon };
}

module.exports = { createWindowsTray };
