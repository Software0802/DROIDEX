'use strict';
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

const app = path.resolve(process.argv[2]);
const archive = path.join(app, 'Contents/Resources/app.asar');
const forbiddenName = /(^|\/)(?:\.env(?:\.[^/]*)?|\.ssh|\.aws|\.gnupg|\.factory|Library\/Application Support|session-index\.sqlite|library\.db|[^/]+\.(?:p12|pfx|key))$/i;
const rules = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g],
  ['age-identity', /AGE-SECRET-KEY-1[A-Z0-9]{20,}/g],
  ['github-token', /gh[pousr]_[A-Za-z0-9]{30,}/g],
  ['github-fine-grained-token', /github_pat_[A-Za-z0-9_]{30,}/g],
  ['aws-access-key', /AKIA[0-9A-Z]{16}/g],
];
const homePaths = /(?:\/(?:Users|home)\/[^/\r\n'"<>\x00]+\/|[A-Za-z]:[\\/]+Users[\\/]+[^\\/\r\n'"<>\x00]+[\\/]+)/g;
const findings = new Map();
const unpacked = new Set();
const packedCounts = new Map(rules.map(([name]) => [name, 0]));
let packedHomes = 0;
function add(kind, label, count = 1) {
  if (!count) return;
  const key = JSON.stringify([kind, label]);
  findings.set(key, (findings.get(key) || 0) + count);
}
function checkName(label) {
  if (forbiddenName.test(label)) add('forbidden-path', label);
}
function check(bytes, label, packed = false) {
  const content = bytes.toString('latin1');
  for (const [kind, pattern] of rules) {
    const count = [...content.matchAll(pattern)].length;
    add(kind, label, count);
    if (packed) packedCounts.set(kind, packedCounts.get(kind) + count);
  }
  const homes = [...content.matchAll(homePaths)].filter(([home]) => home !== '/Users/runner/' && home !== '/home/runner/').length;
  add('non-runner-user-path', label, homes);
  if (packed) packedHomes += homes;
}
const archiveLabel = path.relative(app, archive);
for (const name of asar.listPackage(archive)) {
  const member = name.replace(/^\/+/, '');
  const label = `${archiveLabel}/${member}`;
  checkName(label);
  const stat = asar.statFile(archive, member, false);
  if (stat.files || stat.link) continue;
  if (stat.unpacked) unpacked.add(path.join(archive + '.unpacked', member));
  check(asar.extractFile(archive, member), label, !stat.unpacked);
}
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    const label = path.relative(app, file);
    checkName(label);
    if (entry.isDirectory()) walk(file);
    else if (entry.isFile() && file === archive) {
      const raw = fs.readFileSync(file).toString('latin1');
      for (const [kind, pattern] of rules)
        add(kind, `${archiveLabel} (outside members)`, Math.max(0, [...raw.matchAll(pattern)].length - packedCounts.get(kind)));
      const homes = [...raw.matchAll(homePaths)].filter(([home]) => home !== '/Users/runner/' && home !== '/home/runner/').length;
      add('non-runner-user-path', `${archiveLabel} (outside members)`, Math.max(0, homes - packedHomes));
    } else if (entry.isFile() && !unpacked.has(file)) check(fs.readFileSync(file), label);
    else if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(file);
      if (path.isAbsolute(target) || !path.resolve(dir, target).startsWith(app + path.sep)) add('outside-link', label);
    }
  }
}
walk(app);
for (const [key, count] of findings) {
  const [kind, label] = JSON.parse(key);
  const safeLabel = rules.reduce((value, [, pattern]) => value.replace(pattern, '[redacted]'), label);
  console.error(`${kind}\t${JSON.stringify(safeLabel)}\t${count}`);
}
if (findings.size) process.exitCode = 1;
else console.log('Delivery checks passed');
