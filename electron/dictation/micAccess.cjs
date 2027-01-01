const MIC_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

function createMicAccess({ systemPreferences, shell, platform = process.platform }) {
  return {
    status() {
      return platform === 'darwin'
        ? systemPreferences.getMediaAccessStatus('microphone')
        : 'unknown';
    },
    openSettings() {
      if (platform !== 'darwin') throw new Error('Microphone settings are unavailable');
      return shell.openExternal(MIC_SETTINGS_URL);
    },
  };
}

module.exports = { createMicAccess };
