import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';

test('local self-signed and ad-hoc builds cannot check the release channel', () => {
  const env = {
    ...process.env,
    DROIDEX_RELEASE_BUILD: '',
    DROIDEX_UNSIGNED_RELEASE_BUILD: '1',
    SENTRY_DSN_FILE: '',
    SENTRY_DSN: 'https://test@o4511166732304384.ingest.de.sentry.io/4511850999185488',
    DROIDEX_DISTRIBUTION_CHANNEL: 'local',
    CSC_LINK: '',
    APPLE_SIGNING_IDENTITY: 'unrelated identity',
    APPLE_ID: 'test@example.invalid',
    APPLE_APP_SPECIFIC_PASSWORD: 'test-password',
    APPLE_TEAM_ID: 'TESTTEAM',
    DROIDEX_SELF_SIGNED_IDENTITY: 'DROIDEX Self-Signed',
  };
  const loadConfig = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ['-p', "JSON.stringify(require('./electron-builder.config.cjs'))"],
        { env, encoding: 'utf8' },
      ),
    );

  const stable = loadConfig();
  assert.equal(stable.mac.identity, 'DROIDEX Self-Signed');
  assert.equal(stable.forceCodeSigning, true);
  assert.equal(stable.mac.notarize, false);
  assert.equal(stable.mac.hardenedRuntime, true);
  assert.equal(stable.electronFuses.runAsNode, false);
  assert.equal(stable.mac.timestamp, 'none');
  assert.equal(stable.mac.entitlements, 'assets/brand/entitlements.mac.plist');
  assert.equal(stable.mac.entitlementsInherit, 'assets/brand/entitlements.mac.plist');
  assert.equal(stable.extraMetadata.updateInstallMode, 'sparkle');
  assert.equal(stable.extraMetadata.sparkleFeedUrl, '');

  env.DROIDEX_SELF_SIGNED_IDENTITY = '';
  const adHoc = loadConfig();
  assert.equal(adHoc.mac.identity, '-');
  assert.equal(adHoc.forceCodeSigning, false);
  assert.equal(adHoc.mac.notarize, false);
  assert.equal(adHoc.extraMetadata.sparkleFeedUrl, '');
});

test('publishing requires signing, notarization and update credentials even with the old ad-hoc flag', () => {
  const workflow = parseYaml(readFileSync('.github/workflows/release-macos.yml', 'utf8'));
  const signingStep = workflow.jobs.package.steps.find(
    (step: { name?: string }) => step.name === 'Build signed macOS artifacts',
  );
  assert.ok(signingStep);
  const required = [
    'CSC_LINK',
    'CSC_KEY_PASSWORD',
    'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER',
    'APPLE_API_KEY_P8_BASE64',
    'APPLE_TEAM_ID',
    'SPARKLE_PUBLIC_KEY',
  ];
  const fixtures = Object.fromEntries(required.map((name) => [name, 'fixture']));
  for (const missing of required) {
    for (const allowAdHoc of ['', 'true']) {
      const result = spawnSync('/bin/bash', ['-e', '-o', 'pipefail', '-c', signingStep.run], {
        encoding: 'utf8',
        env: {
          PATH: '',
          ...fixtures,
          [missing]: '',
          DROIDEX_ALLOW_AD_HOC_RELEASE: allowAdHoc,
        },
      });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.ok(result.stderr.includes(`Missing ${missing}`), result.stderr);
    }
  }
});
