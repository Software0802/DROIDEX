// A previous version may replace the encrypted file without updating this
// hint. Only skip restoration for the exact ciphertext found to be idle.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { writeJsonFile } = require('./preferenceFile.cjs');

function digest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function rememberIdle(filename, bytes, hasProfile = false) {
  try {
    await writeJsonFile(fs, `${filename}.idle`, { digest: digest(bytes), hasProfile });
  } catch {
    // A missing hint costs one read next launch. The encrypted file is authoritative.
  }
}

async function canDefer(filename, forPublication = false) {
  try {
    const hint = JSON.parse(await fs.readFile(`${filename}.idle`, 'utf8'));
    if (forPublication && hint.hasProfile !== false) return false;
    return hint.digest === digest(await fs.readFile(filename));
  } catch {
    return false;
  }
}

module.exports = { rememberIdle, canDefer };
