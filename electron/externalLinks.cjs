const { shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const HTML_EXTENSIONS = new Set(['.html', '.htm']);

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) <= 0x1f) return true;
  }
  return false;
}

function isHtmlPath(filePath) {
  return HTML_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function parseHttpUrl(value) {
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

// Local HTML files only (absolute, ~/, or empty/localhost file:// URLs).
// Remote/UNC paths and non-HTML extensions are rejected before touching disk.
function localHtmlCandidate(value) {
  let candidate;
  if (/^file:\/\//i.test(value)) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'file:') return null;
    if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null;
    try {
      candidate = fileURLToPath(parsed);
    } catch {
      return null;
    }
  } else {
    if (value.startsWith('//') || value.startsWith('\\\\')) return null;
    candidate =
      value.startsWith('~/') || (process.platform === 'win32' && value.startsWith('~\\'))
        ? path.join(os.homedir(), value.slice(2))
        : value;
  }
  if (hasControlChars(candidate) || !path.isAbsolute(candidate) || !isHtmlPath(candidate)) {
    return null;
  }
  return candidate;
}

function canOpenExternal(url, { allowLocalHtml = true } = {}) {
  if (typeof url !== 'string' || hasControlChars(url)) return false;
  if (parseHttpUrl(url) !== null) return true;
  return allowLocalHtml && localHtmlCandidate(url) !== null;
}

// Confirms the canonical target on disk is a regular HTML file (never a
// symlink to an app/script, a directory, or a FIFO) before handing it to the OS.
async function openLocalHtmlFile(candidatePath, shellApi) {
  let realPath;
  try {
    realPath = await fsp.realpath(candidatePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error(`Could not find ${path.basename(candidatePath)}.`);
    }
    throw error;
  }
  if (!isHtmlPath(realPath)) {
    throw new Error('Refusing to open non-HTML local file.');
  }
  const flags =
    fs.constants.O_RDONLY |
    (process.platform === 'win32'
      ? 0
      : (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  const handle = await fsp.open(realPath, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error('Refusing to open non-file local HTML target.');
    }
    const pathStat = await fsp.lstat(realPath);
    if (stat.dev !== pathStat.dev || stat.ino !== pathStat.ino) {
      throw new Error('File changed before open.');
    }
    const openError = await shellApi.openPath(realPath);
    if (typeof openError === 'string' && openError !== '') {
      throw new Error(openError);
    }
  } finally {
    await handle.close();
  }
}

function openExternal(url, { allowLocalHtml = true } = {}) {
  if (typeof url !== 'string' || hasControlChars(url)) {
    throw new Error('Refusing to open non-http(s) URL.');
  }
  const webUrl = parseHttpUrl(url);
  if (webUrl !== null) {
    return shell.openExternal(webUrl);
  }
  if (allowLocalHtml) {
    const candidate = localHtmlCandidate(url);
    if (candidate !== null) {
      return openLocalHtmlFile(candidate, shell);
    }
  }
  throw new Error('Refusing to open non-http(s) URL.');
}

module.exports = { openExternal, canOpenExternal };
