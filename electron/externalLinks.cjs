const { shell } = require('electron');

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseHttpUrl(value) {
  if (typeof value !== 'string' || hasControlChars(value) || !/^https?:\/\//i.test(value)) {
    return null;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function openExternal(url) {
  const webUrl = parseHttpUrl(url);
  if (webUrl === null) {
    throw new Error('Refusing to open non-http(s) URL.');
  }
  return shell.openExternal(webUrl);
}

module.exports = { openExternal };
