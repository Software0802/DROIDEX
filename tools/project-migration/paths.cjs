const { check, path, segments } = require('./files.cjs');

function macRoot(value) {
  check(typeof value === 'string' && value.startsWith('/') && value !== '/', 'Expected a frozen Mac root');
  segments(value.slice(1));
  return value;
}

function targetRoot(value) {
  check(typeof value === 'string', 'Expected a destination root');
  if (value.startsWith('/')) return macRoot(value);
  check(/^[a-z]:\\[^\\]/i.test(value) && !value.includes('/'), 'Expected an absolute Windows drive path');
  segments(value.slice(3).replaceAll('\\', '/'));
  return value;
}

function pathMapper(config) {
  const profile = targetRoot(config.targetProfile);
  const api = profile.startsWith('/') ? path.posix : path.win32;
  const verifiedRoots = [
    [macRoot(config.sourceProfile), profile],
    [macRoot(config.sourceHistory), api.join(profile, 'history')],
    ...Object.entries(config.workspaces).map(([source, target]) => [macRoot(source), targetRoot(target)]),
  ].sort(([a], [b]) => b.length - a.length);
  check(new Set(verifiedRoots.map(([source]) => source)).size === verifiedRoots.length, 'Duplicate source root');
  for (const [, target] of verifiedRoots) {
    check(target.startsWith('/') === profile.startsWith('/'), 'Destination roots must use the same platform');
  }
  const match = (value) => verifiedRoots.find(([source]) => value === source || value.startsWith(source + '/'));
  function move(value) {
    if (value == null || value === '') return value;
    check(typeof value === 'string', 'Expected a saved address');
    const root = match(value);
    check(root, 'Saved address has no mapping');
    const tail = value.slice(root[0].length + 1);
    return tail ? api.join(root[1], ...segments(tail)) : root[1];
  }
  return { api, move, match, profile };
}

// Only the named fields are addresses. Prose, historical titles and transcript
// text retain their literal wording, even when it mentions a Mac directory.
const ADDRESS_KEYS = new Set([
  'cwd', 'workspaceCwd', 'worktree', 'workspaceKey', 'rootPath', 'filePath',
  'sourcePath', 'targetPath', 'canonicalPath', 'repoRoot', 'gitCommonDir',
  'borrowerPath', 'outputsDir', 'homeFolder', 'absolutePath',
]);
const ADDRESS_LISTS = new Set(['extraFolders', 'workspaces']);
const SECRET_KEYS = /^(?:authorization|api_?key|password|client_?secret|access_?token|refresh_?token|cookie|credentials|private_?key)$/i;

function rebind(value, move) {
  if (Array.isArray(value)) return value.map((entry) => rebind(entry, move));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    check(!SECRET_KEYS.test(key), 'Credential field found in selected content');
    if (ADDRESS_KEYS.has(key) && typeof entry === 'string') return [key, move(entry)];
    if (ADDRESS_LISTS.has(key)) return [key, entry.map(move)];
    if (key === 'path' && typeof entry === 'string' && entry.startsWith('/')) return [key, move(entry)];
    return [key, rebind(entry, move)];
  }));
}

module.exports = { pathMapper, rebind, targetRoot };
