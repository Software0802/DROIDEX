// Check the unpacked NSIS data and the app ASAR before they leave the runner.
// Report the kind and location of a finding, never any matched values.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import asar from '@electron/asar';

const [container, application, appArchive] = process.argv.slice(2);
assert(container && application && appArchive, 'Expected the unpacked installer and application.');

const privateName =
  /^(?:\.env(?:[.-]|$)|\.envrc$|\.git$|\.git-credentials$|\.npmrc$|\.netrc$|\.ssh$|\.aws$|\.codex$|\.claude$|\.factory$|\.worktrees$|id_(?:rsa|ed25519)(?:\.[^/]+)?$|credentials\.(?:json|toml)$|auth\.json$|cookies$|login data$|preferences$|local state$|instance-id$|app-update\.yml$|walk\.cjs$)$/i;
const privateExtension = /\.(?:cer|crt|key|map|pem|p8|p12|pfx|db|sqlite3?)(?:-wal|-shm)?$/i;
const profileSecrets =
  /^(?:(?:factory-api-key|agent-secrets|agent-secret-clients|connectors|remote-access)\.bin|browser-credentials\.enc|partitions)$/i;
const credentialPatterns = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:\r?\n|\\[rn])+[A-Za-z0-9+/]{24,}/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/,
  /\b(?:sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}|fk-[A-Za-z0-9_-]{32,}|xox[baprs]-[A-Za-z0-9-]{24,})\b/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
];
const homePaths =
  /(?:\b[A-Za-z]:[/\\]+Users[/\\]+|(?<![\w./:-])(?:file:\/\/)?\/(?:Users|home)\/)[^\\/\r\n'"<>\x00]+[/\\]+/gi;
const normalized = (path) =>
  path
    .replace(/^file:\/\//i, '')
    .replace(/[/\\]+/g, '/')
    .toLowerCase();
const buildHome = process.env.USERPROFILE ? `${normalized(process.env.USERPROFILE)}/` : null;
const examples = ['/Users/me/shot.png', '/Users/me/notes.md'];
let checked = 0;

function checkName(name, parent) {
  assert(
    name !== '.' &&
      name !== '..' &&
      !/[/\\:]/.test(name) &&
      !credentialPatterns.some((rule) => rule.test(name)),
    `Unexpected archive name under ${parent}`,
  );
  assert(
    !privateName.test(name) && !privateExtension.test(name) && !profileSecrets.test(name),
    `Private build file or profile entry under ${parent}`,
  );
  assert(!(parent.endsWith('/sidecar') && name === 'regression'), 'Unexpected held-out files');
}

function checkContent(bytes, label) {
  const text = bytes.toString('utf8');
  assert(
    !credentialPatterns.some((rule) => rule.test(text)),
    `Credential-shaped content in ${label}`,
  );
  const withoutExamples = examples.reduce((content, path) => content.replaceAll(path, ''), text);
  for (const [path] of withoutExamples.matchAll(homePaths))
    assert(normalized(path) === buildHome, `Unexpected home directory in ${label}`);
  assert(!text.includes('.codex/worktrees/'), `Unexpected worktree reference in ${label}`);
  checked += 1;
}

function checkAsar(archive, label, { files }, parent = '') {
  for (const [name, entry] of Object.entries(files)) {
    checkName(name, label);
    const member = join(parent, name);
    const child = `${label}/${name}`;
    assert(!('link' in entry), `Unexpected ASAR link in ${child}`);
    if (entry.files) checkAsar(archive, child, entry, member);
    else if (entry.unpacked) {
      // The disk walk checks the companion's content and rejects links along its path.
      assert(
        lstatSync(join(`${archive}.unpacked`, member), { throwIfNoEntry: false })?.isFile(),
        `Missing or non-file unpacked ASAR member in ${child}`,
      );
    } else checkContent(asar.extractFile(archive, member, false), child);
  }
}

function checkTree(root, label) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = join(root, entry.name);
    const child = `${label}/${entry.name}`;
    checkName(entry.name, label);
    assert(!entry.isSymbolicLink(), `Unexpected link under ${label}`);
    if (entry.isDirectory()) checkTree(file, child);
    else {
      assert(entry.isFile(), `Unexpected non-file in ${child}`);
      if (resolve(file) === resolve(appArchive)) continue;
      if (entry.name.endsWith('.asar')) checkAsar(file, child, asar.getRawHeader(file).header);
      else checkContent(readFileSync(file), child);
    }
  }
}

checkTree(container, 'installer');
checkTree(application, 'application');
const appAsar = join(application, 'resources', 'app.asar');
const metadata = JSON.parse(asar.extractFile(appAsar, 'package.json', false).toString());
assert(metadata.main === 'electron/main.cjs', 'Unexpected entry point in the delivery package.');
console.log(`Audited ${checked} files in the installer and its application payload.`);
