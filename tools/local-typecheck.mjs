import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  LOCAL_CHECK_EXCLUDES,
  isLocalCheck,
  localTypecheckConfig,
} from './local-check-exclusions.mjs';

const sidecarRoot = process.cwd();
const tsc = join(sidecarRoot, 'node_modules', '@typescript', 'native', 'bin', 'tsc');
const incremental = process.argv.includes('--incremental');
const tscArgs = incremental
  ? ['--noEmit', '--incremental', '--tsBuildInfoFile', 'node_modules/.cache/tsc/sidecar.tsbuildinfo']
  : ['--noEmit'];
const run = (args) => {
  const result = spawnSync(process.execPath, [tsc, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
};

if (!isLocalCheck()) {
  process.exitCode = run(tscArgs);
} else {
  console.log(
    `Local check excludes ${LOCAL_CHECK_EXCLUDES.join(', ')}; CI checks the full configured scope.`,
  );
  const temp = mkdtempSync(join(sidecarRoot, '.local-typecheck-'));
  try {
    const configPath = join(temp, 'tsconfig.json');
    const baseConfigPath = resolve(sidecarRoot, 'tsconfig.json');
    const baseConfig = JSON.parse(readFileSync(baseConfigPath, 'utf8'));
    writeFileSync(
      configPath,
      `${JSON.stringify({
        extends: baseConfigPath,
        ...localTypecheckConfig(baseConfig, sidecarRoot),
      })}\n`,
    );
    process.exitCode = run([...tscArgs, '--project', configPath]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
