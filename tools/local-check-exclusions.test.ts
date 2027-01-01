import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import localKnipConfig from '../sidecar/knip.local.config.js';
import {
  gitExcludePathspecs,
  isLocalCheck,
  LOCAL_CHECK_EXCLUDES,
  localTypecheckConfig,
  pathsRelativeTo,
} from './local-check-exclusions.mjs';

const fixture = mkdtempSync(join(tmpdir(), 'droidex-local-check-excludes-'));
after(() => rmSync(fixture, { recursive: true, force: true }));

test('local enumeration skips the substitute regression fixture', () => {
  const previousCi = process.env.CI;
  delete process.env.CI;
  try {
    mkdirSync(join(fixture, 'sidecar', 'src'), { recursive: true });
    mkdirSync(join(fixture, 'sidecar', 'regression'), { recursive: true });
    writeFileSync(join(fixture, 'sidecar', 'src', 'included.ts'), 'export {}\n');
    writeFileSync(join(fixture, 'sidecar', 'regression', 'decoy.ts'), 'export {}\n');
    execFileSync('git', ['init', '-q', fixture]);
    execFileSync('git', ['-C', fixture, 'add', '--', 'sidecar']);

    const before = execFileSync('git', ['-C', fixture, 'ls-files'], { encoding: 'utf8' });
    const after = execFileSync(
      'git',
      ['-C', fixture, 'ls-files', '--', '.', ...gitExcludePathspecs()],
      { encoding: 'utf8' },
    );
    const stagedBefore = execFileSync(
      'git',
      ['-C', fixture, 'diff', '--cached', '--name-only', '-z'],
      { encoding: 'utf8' },
    );
    const stagedAfter = execFileSync(
      'git',
      ['-C', fixture, 'diff', '--cached', '--name-only', '-z', '--', '.', ...gitExcludePathspecs()],
      { encoding: 'utf8' },
    );

    assert.match(before, /sidecar\/regression\/decoy\.ts/);
    assert.match(after, /sidecar\/src\/included\.ts/);
    assert.doesNotMatch(after, /sidecar\/regression\//);
    assert.match(stagedBefore, /sidecar\/regression\/decoy\.ts/);
    assert.match(stagedAfter, /sidecar\/src\/included\.ts/);
    assert.doesNotMatch(stagedAfter, /sidecar\/regression\//);
    assert.deepEqual(LOCAL_CHECK_EXCLUDES, ['sidecar/regression/**']);
    assert.deepEqual(pathsRelativeTo('sidecar'), ['regression/**']);
    const beforeTypecheck = {
      include: ['src', 'regression', '../tools/canvas-compiler-probe.ts'],
    };
    assert.ok(beforeTypecheck.include.includes('regression'));
    const afterTypecheck = localTypecheckConfig(beforeTypecheck, join(fixture, 'sidecar'));
    assert.equal(afterTypecheck.include.some((path) => path.includes('/regression')), false);
    assert.deepEqual(afterTypecheck.exclude, [join(fixture, 'sidecar', 'regression')]);
    assert.equal(isLocalCheck(), true);
  } finally {
    if (previousCi === undefined) delete process.env.CI;
    else process.env.CI = previousCi;
  }
});

test('CI mode retains the configured full scope', () => {
  const previousCi = process.env.CI;
  process.env.CI = 'true';
  try {
    assert.equal(isLocalCheck(), false);
  } finally {
    if (previousCi === undefined) delete process.env.CI;
    else process.env.CI = previousCi;
  }
});

test('the local dead-code config removes the sidecar regression entry and project patterns', () => {
  assert.ok(localKnipConfig.entry.includes('!regression/**'));
  assert.ok(localKnipConfig.project.includes('!regression/**'));
});

test('the frontend test runner gives each process a temporary home and data directory', () => {
  assert.match(process.env.HOME ?? '', /droidex-sidecar-test-/);
  assert.equal(process.env.USERPROFILE, process.env.HOME);
  assert.equal(process.env.XDG_DATA_HOME, undefined);
  assert.equal(process.env.DROIDEX_USER_DATA_DIR, undefined);
});
