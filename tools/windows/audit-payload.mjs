// Check the unpacked NSIS data and the app ASAR before they leave the runner.
// Report the kind and location of a finding, never any matched values.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import asar from '@electron/asar';

const [container, application, appArchive] = process.argv.slice(2);
const archiveOnly = container === '--asar';
const resourcesOnly = container === '--resources';
const delivery = !archiveOnly && !resourcesOnly;
assert(
  delivery ? container && application && appArchive : application && !appArchive,
  'Expected the unpacked installer and application, --asar <app.asar>, or --resources <Resources>.',
);
const appAsarLabel = 'application/resources/app.asar';
const embeddedArchive = delivery ? resolve(appArchive) : null;

const privateName =
  /^(?:\.env(?:[.-]|$)|\.envrc$|\.git$|\.git-credentials$|\.npmrc$|\.netrc$|\.ssh$|\.aws$|\.codex$|\.claude$|\.factory$|\.worktrees$|id_(?:rsa|ed25519)(?:\.[^/]+)?$|credentials\.(?:json|toml)$|auth\.json$|cookies$|login data$|preferences$|local state$|instance-id$|app-update\.yml$|walk\.cjs$)$/i;
const privateExtension = /\.(?:cer|crt|key|map|pem|p8|p12|pfx|db|sqlite3?)(?:-wal|-shm)?$/i;
const profileSecrets =
  /^(?:(?:factory-api-key|agent-secrets|agent-secret-clients|connectors|remote-access|remote-pairing)\.bin|browser-credentials\.enc|partitions)$/i;
const credentialRules = [
  ['private-key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:\r?\n|\\[rn])+[A-Za-z0-9+/]{24,}/],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  [
    'api-token',
    /\b(?:sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}|fk-[A-Za-z0-9_-]{32,}|xox[baprs]-[A-Za-z0-9-]{24,})\b/,
  ],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
];
const homePaths =
  /(?:\b[A-Za-z]:[/\\]+Users[/\\]+|(?<![\w./:-])(?:file:\/\/)?\/(?:Users|home)\/)[^\\/\r\n'"<>\x00]+[/\\]+/gi;
const normalized = (path) =>
  path
    .replace(/^file:\/\//i, '')
    .replace(/[/\\]+/g, '/')
    .toLowerCase();
const buildHome = process.env.USERPROFILE ? `${normalized(process.env.USERPROFILE)}/` : null;
const otelExampleFile =
  /^application\/resources\/app\.asar\/node_modules\/@opentelemetry\/semantic-conventions\/build\/(?:esm|esnext|src)\/experimental_attributes\.js$/;
const otelExampleLine =
  /^[ \t]*\* @example (?:\/home\/alice\/example\.png|file:\/\/\/home\/user\/documents\/report\.pdf)[ \t]*\r?$/gm;
const claudeProviderChunk =
  /^application\/resources\/sidecar\/dist\/chunks\/ClaudeProvider-[A-Z0-9]+\.mjs$/;
const claudeMdExcludesDoc =
  'Glob patterns or absolute paths of CLAUDE.md files to exclude from loading. ' +
  'Patterns are matched against absolute file paths using picomatch. ' +
  'Only applies to User, Project, and Local memory types (Managed/policy files cannot be excluded). ' +
  'Examples: "/home/user/monorepo/CLAUDE.md", "**/code/CLAUDE.md", "**/some-dir/.claude/rules/**"';
const findings = new Set();
let entryPoint = false;
let checked = 0;
let unpacked = 0;

function flag(rule, path) {
  findings.add(`${rule} ${JSON.stringify(path)}`);
}

function read(rule, label, operation) {
  try {
    return operation();
  } catch {
    flag(rule, label);
    return undefined;
  }
}

function checkName(name, parent) {
  if (!name || name === '.' || name === '..' || /[/\\:]/.test(name)) {
    flag('invalid-name', `${parent}/[redacted]`);
    return;
  }
  const credentials = credentialRules.filter(([, pattern]) => pattern.test(name));
  if (credentials.length) {
    for (const [rule] of credentials) flag(rule, `${parent}/[redacted]`);
    return;
  }
  const label = `${parent}/${name}`;
  if (parent.endsWith('/sidecar') && name.toLowerCase() === 'regression') {
    flag('held-out-files', label);
    return;
  }
  if (privateName.test(name)) flag('private-name', label);
  if (privateExtension.test(name)) flag('private-extension', label);
  if (profileSecrets.test(name)) flag('profile-file', label);
  return label;
}

function checkContent(bytes, label) {
  const text = bytes.toString('utf8');
  for (const [rule, pattern] of credentialRules) if (pattern.test(text)) flag(rule, label);
  let paths = text;
  // These exact JSDoc examples occur in the three generated OpenTelemetry builds.
  if (otelExampleFile.test(label)) paths = paths.replace(otelExampleLine, '');
  if (claudeProviderChunk.test(label))
    paths = paths.replace(`.describe('${claudeMdExcludesDoc}')`, '');
  if (label === `${appAsarLabel}/electron/localImages.cjs`)
    paths = paths.replaceAll('src="/Users/me/shot.png"', '');
  if (label === 'application/resources/sidecar/dist/sidecar.mjs')
    paths = paths.replaceAll('`/Users/me/notes.md`', '');
  for (const [path] of paths.matchAll(homePaths))
    if (normalized(path) !== buildHome) flag('foreign-home-path', label);
  if (text.includes('.codex/worktrees/')) flag('worktree-reference', label);
  checked += 1;
}

function checkAsar(archive, label, { files }, parent = '') {
  if (!files || typeof files !== 'object' || Array.isArray(files)) {
    flag('asar-directory', label);
    return;
  }
  for (const [name, entry] of Object.entries(files)) {
    const child = checkName(name, label);
    if (!child) continue;
    const member = join(parent, name);
    if (!entry || typeof entry !== 'object') flag('asar-entry', child);
    else if ('link' in entry) flag('asar-link', child);
    else if ('files' in entry) checkAsar(archive, child, entry, member);
    else if (entry.unpacked) {
      // The disk walk checks the companion's content and rejects links along its path.
      unpacked += 1;
      if (!archiveOnly) {
        const file = read('unpacked-member', child, () =>
          lstatSync(join(`${archive}.unpacked`, member)),
        );
        if (!file?.isFile()) flag('unpacked-member', child);
      }
    } else {
      const bytes = read('asar-read', child, () => asar.extractFile(archive, member, false));
      if (!bytes) continue;
      checkContent(bytes, child);
      if (delivery && child === `${appAsarLabel}/package.json`)
        entryPoint =
          read('asar-entry-point', child, () => JSON.parse(bytes.toString()).main) ===
          'electron/main.cjs';
    }
  }
}

function checkArchive(file, label) {
  const header = read('asar-header', label, () => asar.getRawHeader(file).header);
  if (header && typeof header === 'object') checkAsar(file, label, header);
  else flag('asar-header', label);
}

function checkTree(root, label) {
  const entries = read('directory-read', label, () => readdirSync(root, { withFileTypes: true }));
  for (const entry of entries ?? []) {
    const child = checkName(entry.name, label);
    if (!child) continue;
    const file = join(root, entry.name);
    if (entry.isDirectory()) checkTree(file, child);
    else if (!entry.isFile()) flag(entry.isSymbolicLink() ? 'filesystem-link' : 'non-file', child);
    else if (resolve(file) === embeddedArchive) continue;
    else if (entry.name.toLowerCase().endsWith('.asar')) checkArchive(file, child);
    else {
      const bytes = read('file-read', child, () => readFileSync(file));
      if (bytes) checkContent(bytes, child);
    }
  }
}

if (archiveOnly) checkArchive(application, appAsarLabel);
else if (resourcesOnly) checkTree(application, 'application/resources');
else {
  checkTree(container, 'installer');
  checkTree(application, 'application');
}
if (delivery && !entryPoint) flag('asar-entry-point', `${appAsarLabel}/package.json`);
for (const finding of findings) console.error(finding);
console.log(
  archiveOnly
    ? `Audited ${checked} packed files in app.asar (${unpacked} external files outside this scan).`
    : `Audited ${checked} files in the ${resourcesOnly ? 'application resources' : 'installer and its application payload'}.`,
);
if (findings.size) process.exitCode = 1;
