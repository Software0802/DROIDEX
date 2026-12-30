const fs = require('node:fs');
const path = require('node:path');
const { saveBooleanPreference } = require('./preferenceFile.cjs');

// Resolve before any window can get focus or a connection starts.
function readPrivacyMode(filePath) {
  try {
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return saved?.version !== 1 || saved.enabled !== false;
  } catch {
    return true;
  }
}

function createPrivacyMode({ userDataPath }) {
  const filePath = path.join(userDataPath, 'local-privacy-mode.json');
  let enabled = readPrivacyMode(filePath);
  const listeners = new Set();
  let saving = false;

  function publish(next) {
    if (enabled === next) return;
    enabled = next;
    for (const listener of listeners) listener(enabled);
  }

  async function setEnabled(next) {
    if (typeof next !== 'boolean') throw new Error('Privacy Mode must be boolean.');
    if (saving) throw new Error('Privacy Mode is already being saved.');
    saving = true;
    const previous = enabled;
    // Pause immediately. Only resume after the new preference is durable.
    if (next) publish(true);
    try {
      await saveBooleanPreference({ filePath, fs: fs.promises, enabled: next });
      publish(next);
      return { enabled };
    } catch (error) {
      publish(previous);
      throw error;
    } finally {
      saving = false;
    }
  }

  function registerIpc(desktopIpc) {
    desktopIpc.handle('privacy-mode-get', () => ({ enabled }));
    desktopIpc.handle('privacy-mode-set', ({ enabled }) => setEnabled(enabled));
  }

  return {
    isEnabled: () => enabled,
    setEnabled,
    registerIpc,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

module.exports = { createPrivacyMode };
