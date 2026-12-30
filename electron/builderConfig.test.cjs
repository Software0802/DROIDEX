const test = require('node:test');
const assert = require('node:assert/strict');

const canonicalSentryDsn = 'https://public@o4511166732304384.ingest.de.sentry.io/4511850999185488';

const ciNotarization = {
  CSC_LINK: 'base64-certificate',
  APPLE_API_KEY: '/tmp/AuthKey.p8',
  APPLE_API_KEY_ID: 'KEYID',
  APPLE_API_ISSUER: 'ISSUER',
};

const configPath = require.resolve('../electron-builder.config.cjs');
const appleEnvironmentKeys = [
  'APPLE_SIGNING_IDENTITY',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'CSC_LINK',
  'DROIDEX_RELEASE_BUILD',
  'DROIDEX_UNSIGNED_RELEASE_BUILD',
  'SENTRY_DSN',
  'SENTRY_DSN_FILE',
  'SPARKLE_FEED_URL',
  'SPARKLE_PUBLIC_KEY',
];

function loadConfig(environment) {
  const previous = new Map(appleEnvironmentKeys.map((key) => [key, process.env[key]]));
  for (const key of appleEnvironmentKeys) delete process.env[key];
  Object.assign(process.env, environment);
  delete require.cache[configPath];
  try {
    return require(configPath);
  } finally {
    delete require.cache[configPath];
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('release builds refuse missing or non-canonical signing and crash reporting', () => {
  const release = { DROIDEX_RELEASE_BUILD: '1', ...ciNotarization };
  const refused = [
    [
      { DROIDEX_RELEASE_BUILD: '1' },
      /require Developer ID signing and Apple notarization credentials/,
    ],
    [{ DROIDEX_UNSIGNED_RELEASE_BUILD: '1' }, /require SENTRY_DSN/],
    [{ ...release, APPLE_SIGNING_IDENTITY: '-' }, /require Developer ID signing/],
    [
      { ...release, APPLE_API_KEY: 'base64-api-key', SENTRY_DSN: canonicalSentryDsn },
      /APPLE_API_KEY must be an absolute .p8 path/,
    ],
    // A DSN for another host, project, key, or port is not the canonical Sentry project.
    ...[
      'https://public@example.invalid/4511850999185488',
      'https://public@o4511166732304384.ingest.de.sentry.io/999',
      'https://o4511166732304384.ingest.de.sentry.io/4511850999185488',
      'https://public@o4511166732304384.ingest.de.sentry.io:444/4511850999185488',
    ].map((dsn) => [{ ...release, SENTRY_DSN: dsn }, /canonical Sentry project/]),
  ];
  for (const [environment, message] of refused) {
    assert.throws(() => loadConfig(environment), message);
  }
});

test('only notarized fork builds can enable updates, with the same public key in both readers', () => {
  const { generateKeyPairSync } = require('node:crypto');
  const { publicKey } = generateKeyPairSync('ed25519');
  const key = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
  const feed = 'https://software0802.github.io/DROIDEX/appcast-arm64.xml';
  const channel = { SPARKLE_FEED_URL: feed, SPARKLE_PUBLIC_KEY: key };
  const local = loadConfig(channel);
  assert.equal(local.extraMetadata.sparkleFeedUrl, '');
  assert.equal(local.mac.extendInfo.SUPublicEDKey, '');
  const release = {
    DROIDEX_RELEASE_BUILD: '1',
    ...ciNotarization,
    ...channel,
  };
  assert.throws(() => loadConfig({ ...release, SPARKLE_PUBLIC_KEY: '' }), /SPARKLE_PUBLIC_KEY/);
  assert.throws(
    () =>
      loadConfig({ ...release, SPARKLE_FEED_URL: feed.replace('software0802', 'droidex-anas') }),
    /SPARKLE_FEED_URL/,
  );
  const config = loadConfig(release);
  assert.equal(config.extraMetadata.sentryDsn, '');
  assert.equal(config.buildVersion, require('../package.json').version);
  assert.equal(config.publish.owner, 'Software0802');
  assert.equal(config.extraMetadata.sparkleFeedUrl, feed);
  assert.equal(config.extraMetadata.sparklePublicKey, key);
  const info = config.mac.extendInfo;
  assert.equal(info.SUFeedURL, feed);
  assert.equal(info.SUPublicEDKey, key);
  assert.equal(info.SUEnableAutomaticChecks, false);
  assert.equal(info.SURequireSignedFeed, true);
  assert.equal(info.SUSignedFeedFailureExpirationInterval, 0);
  assert.equal(info.SUVerifyUpdateBeforeExtraction, true);
  assert.equal(info.SUAutomaticallyUpdate, false);
});
