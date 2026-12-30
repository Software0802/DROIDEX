const { createPublicKey, verify } = require('node:crypto');

const releases = 'https://github.com/Software0802/DROIDEX/releases';
const bundleId = 'com.github.software0802.droidex';

function feedUrl(arch) {
  return `https://software0802.github.io/DROIDEX/appcast-${arch}.xml`;
}

function archiveUrl(version, arch) {
  return `${releases}/download/v${version}/droidex-${arch}.zip`;
}

function validChannel(url, key, arch) {
  return (
    ['arm64', 'x64'].includes(arch) &&
    url === feedUrl(arch) &&
    typeof key === 'string' &&
    /^[A-Za-z0-9+/]{43}=$/.test(key) &&
    Buffer.from(key, 'base64').toString('base64') === key &&
    // Never accept the upstream signing identity for the fork.
    key !== 'czgsBI/YO7amJbwhZidZSO0j7LU5A4NsU0No9fDemWU='
  );
}

// Sparkle's sign_update appends an XML comment to the signed UTF-8 bytes.
// Authenticate the entire document before displaying even the version or notes.
function readRelease(text, key, arch) {
  const trailer =
    /<!-- sparkle-signatures:\nedSignature: ([A-Za-z0-9+/]{86}==)\nlength: (\d+)\n-->\s*$/.exec(
      text,
    );
  if (!trailer) throw new Error('Missing Sparkle feed signature.');
  const xml = text.slice(0, trailer.index);
  const publicKey = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(key, 'base64').toString('base64url'),
    },
  });
  if (
    Buffer.byteLength(xml) !== Number(trailer[2]) ||
    !verify(null, Buffer.from(xml), publicKey, Buffer.from(trailer[1], 'base64'))
  ) {
    throw new Error('Invalid Sparkle feed signature.');
  }

  // The fork publishes a single stable release per architecture with inline plain text.
  const items = xml.match(/<item>[\s\S]*?<\/item>/g);
  if (items?.length !== 1) throw new Error('Expected one Sparkle release.');
  const [item] = items;
  const version = item.match(
    /<sparkle:shortVersionString>\s*(\d+\.\d+\.\d+)\s*<\/sparkle:shortVersionString>/,
  )?.[1];
  if (
    !version ||
    version.length > 64 ||
    !item.includes(`<sparkle:version>${version}</sparkle:version>`)
  ) {
    throw new Error('Sparkle appcast has no valid release version.');
  }
  const archive = archiveUrl(version, arch);
  const enclosures = item.match(/<enclosure\s[^>]*>/g);
  if (
    enclosures?.length !== 1 ||
    !enclosures[0].includes(` url="${archive}"`) ||
    !/\ssparkle:edSignature="[A-Za-z0-9+/]{86}=="/.test(enclosures[0])
  ) {
    throw new Error('Unexpected Sparkle release archive.');
  }
  const description = item
    .match(/<description sparkle:format="plain-text">([^<]+)<\/description>/)?.[1]
    ?.trim();
  if (!description) throw new Error('Missing Sparkle release notes.');
  const notes = description
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
  return { version, notes };
}

module.exports = { bundleId, releases, feedUrl, archiveUrl, validChannel, readRelease };
