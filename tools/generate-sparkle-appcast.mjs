import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import updateChannel from '../electron/updateChannel.cjs';

const releaseDirectory = resolve(process.argv[2] || 'release');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const releaseTag = `v${version}`;
const privateKey = process.env.SPARKLE_PRIVATE_KEY?.trim();
if (!privateKey) throw new Error('Missing SPARKLE_PRIVATE_KEY');

const notes = readFileSync(`docs/releases/${releaseTag}.md`, 'utf8').trim();
if (!notes) throw new Error('Missing release notes');
const description = notes.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function runSparkleTool(name, args) {
  const result = spawnSync(
    resolve('vendor/sparkle/distribution/bin', name),
    ['--ed-key-file', '-', ...args],
    { input: privateKey + '\n' },
  );
  if (result.status !== 0) throw new Error(`Sparkle ${name} failed`);
}

// One full update per architecture. Keep the static feed independent of "latest".
for (const architecture of ['arm64', 'x64']) {
  const stagingDirectory = mkdtempSync(join(tmpdir(), `droidex-sparkle-${architecture}-`));
  const appcastPath = join(stagingDirectory, `appcast-${architecture}.xml`);
  try {
    const archiveName = `droidex-${architecture}.zip`;
    copyFileSync(join(releaseDirectory, archiveName), join(stagingDirectory, archiveName));
    runSparkleTool('generate_appcast', [
      '--download-url-prefix',
      `${updateChannel.releases}/download/${releaseTag}/`,
      '--versions',
      version,
      '-o',
      appcastPath,
      stagingDirectory,
    ]);
    const appcast = readFileSync(appcastPath, 'utf8');
    // Sparkle may omit the display version when both version strings match.
    const shortVersion = appcast.includes('<sparkle:shortVersionString>')
      ? ''
      : `<sparkle:shortVersionString>${version}</sparkle:shortVersionString>\n`;
    const item = `${shortVersion}<description sparkle:format="plain-text">${description}</description>\n</item>`;
    writeFileSync(
      appcastPath,
      appcast.replace('</item>', () => item),
    );
    runSparkleTool('sign_update', [appcastPath]);
    copyFileSync(appcastPath, join(releaseDirectory, `appcast-${architecture}.xml`));
  } finally {
    rmSync(stagingDirectory, { recursive: true, force: true });
  }
}
