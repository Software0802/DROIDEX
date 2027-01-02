const { app, safeStorage } = require('electron');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { keychainProblem, SecretsRefusal } = require('./secretsFile.cjs');

async function getApiKey() {
  if (process.platform === 'win32') return null;
  try {
    const encrypted = await fsp.readFile(apiKeyPath());
    return safeStorage.decryptString(encrypted);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

async function setApiKey(key) {
  // Also refuses Linux's keyring-less backend, which is as good as plain text.
  const problem = keychainProblem(safeStorage);
  if (problem) throw new SecretsRefusal(problem);
  await fsp.mkdir(path.dirname(apiKeyPath()), { recursive: true });
  await fsp.writeFile(apiKeyPath(), safeStorage.encryptString(key));
}

function apiKeyPath() {
  return path.join(app.getPath('userData'), 'factory-api-key.bin');
}

module.exports = { getApiKey, setApiKey };
