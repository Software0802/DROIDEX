import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLocalCheck, LOCAL_CHECK_EXCLUDES } from './local-check-exclusions.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

class ChildFailure extends Error {
  constructor(status) {
    super(`Check command failed with exit code ${status}.`);
    this.status = status;
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new ChildFailure(result.status ?? 1);
}

function lintArgs() {
  return isLocalCheck()
    ? LOCAL_CHECK_EXCLUDES.flatMap((pattern) => ['--ignore-pattern', pattern])
    : [];
}

function runFormatCheck() {
  if (!isLocalCheck()) {
    run('prettier', ['--check', '.']);
    return;
  }

  const ignoreFile = join(process.cwd(), `.prettierignore.local-${randomUUID()}`);
  try {
    const existing = ['.gitignore', '.prettierignore']
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    writeFileSync(
      ignoreFile,
      `${existing}\n${LOCAL_CHECK_EXCLUDES.join('\n')}\n.prettierignore.local-*\n`,
    );
    run('prettier', ['--check', '.', '--ignore-path', ignoreFile]);
  } finally {
    rmSync(ignoreFile, { force: true });
  }
}

const [task] = process.argv.slice(2);
if (!task) throw new Error('Name a local check to run.');

if (isLocalCheck()) {
  console.log(
    `Local check excludes ${LOCAL_CHECK_EXCLUDES.join(', ')}; CI checks the full configured scope.`,
  );
}

try {
  if (task === 'lint') {
    run('oxlint', lintArgs());
    run('eslint', ['.', ...lintArgs()]);
  } else if (task === 'lint:fix') {
    run('eslint', ['.', '--fix', ...lintArgs()]);
  } else if (task === 'format:check') {
    runFormatCheck();
  } else if (task === 'quality:deadcode') {
    const flags = ['--include', 'files,exports,types', '--max-issues', '0', '--no-config-hints'];
    run('knip', flags);
    run('knip', [
      '--directory',
      'sidecar',
      ...(isLocalCheck() ? ['--config', join(root, 'sidecar/knip.local.config.js')] : []),
      ...flags,
    ]);
  } else if (task === 'quality:deps') {
    run('knip', ['--dependencies', '--no-config-hints']);
    run('knip', [
      '--directory',
      'sidecar',
      ...(isLocalCheck() ? ['--config', join(root, 'sidecar/knip.local.config.js')] : []),
      '--dependencies',
      '--no-config-hints',
    ]);
  } else {
    throw new Error(`Unknown local check: ${task}`);
  }
} catch (error) {
  if (error instanceof ChildFailure) process.exitCode = error.status;
  else throw error;
}
