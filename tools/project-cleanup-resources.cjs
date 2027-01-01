const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} = require('node:fs');
const { join } = require('node:path');

function allocateCleanupResource(kind, prefix, launcher) {
  const root = process.env.DROIDEX_PROJECT_CLEANUP_ROOT;
  if (!root || realpathSync(root) !== root) return undefined;
  const token = readFileSync(join(root, 'owner'), 'utf8');
  if (!root.endsWith(`.project-cleanup-${token}`) || !/^[\da-f-]{36}$/.test(token))
    return undefined;
  const path = mkdtempSync(join(root, prefix));
  const { dev, ino, birthtimeMs } = lstatSync(path);
  writeFileSync(
    join(path, 'resource.json'),
    JSON.stringify({
      token,
      identity: `${dev}:${ino}:${birthtimeMs}`,
      kind,
      ...(launcher && { launcher }),
    }),
    { flag: 'wx', mode: 0o600 },
  );
  return path;
}

// A launcher stops its own ChildProcess. A cleanup request never takes a PID to signal.
function watchCleanupRequest(path, child) {
  if (!path || process.platform === 'win32') return;
  const token = randomUUID();
  let lease;
  try {
    const start = execFileSync('ps', ['-p', String(process.pid), '-o', 'lstart='], {
      encoding: 'utf8',
      timeout: 2_000,
    }).trim();
    if (!start) return;
    lease = openSync(join(path, 'launcher.json'), 'wx', 0o600);
    writeFileSync(lease, JSON.stringify({ pid: process.pid, start, token }));
  } catch {
    if (lease !== undefined) closeSync(lease);
    return;
  }
  const timer = setInterval(() => {
    try {
      if (readFileSync(join(path, 'stop.request'), 'utf8') === token) {
        clearInterval(timer);
        child.kill('SIGTERM');
      }
    } catch {
      // No request has been issued.
    }
  }, 250);
  timer.unref();
  child.once('close', () => {
    clearInterval(timer);
    closeSync(lease);
  });
}

module.exports = { allocateCleanupResource, watchCleanupRequest };

if (require.main === module) {
  const path = allocateCleanupResource('temporary', 'preview-test-', 'test');
  if (path) process.stdout.write(path);
}
