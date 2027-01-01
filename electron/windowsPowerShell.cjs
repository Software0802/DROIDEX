const { join } = require('node:path');

/** @param {...string} parts */
function windowsSystemFile(...parts) {
  const root = process.env.SystemRoot;
  if (!root) throw new Error('Windows SystemRoot is unavailable.');
  return join(root, 'System32', ...parts);
}

/** @param {string} script */
function powershellCommand(script) {
  const command = `$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`;
  return {
    file: windowsSystemFile('WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64'),
    ],
  };
}

module.exports = { powershellCommand, windowsSystemFile };
