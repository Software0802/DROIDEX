const fs = require('node:fs/promises');
const path = require('node:path');
const { writeJsonFile } = require('../preferenceFile.cjs');

const DEFAULT = { enabled: true, key: 'AltRight' };
const KEYS = new Set(['AltRight', 'MetaRight', 'ControlRight']);

function createDictationSettings(userDataPath) {
  const file = path.join(userDataPath, 'dictation-settings.json');
  let writes = Promise.resolve();
  async function get() {
    await writes;
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8'));
      if (value.version === 1 && typeof value.enabled === 'boolean' && KEYS.has(value.key))
        return { enabled: value.enabled, key: value.key };
      throw new Error('Voice input settings are invalid.');
    } catch (error) {
      if (error.code === 'ENOENT') return { ...DEFAULT };
      throw error;
    }
  }
  function set(value) {
    if (!value || typeof value.enabled !== 'boolean' || !KEYS.has(value.key))
      return Promise.reject(new Error('Voice input settings are invalid.'));
    const settings = { enabled: value.enabled, key: value.key };
    const result = writes.then(() => writeJsonFile(fs, file, { version: 1, ...settings }));
    writes = result.catch(() => {});
    return result;
  }
  return { get, set };
}

module.exports = { createDictationSettings };
