'use strict';
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

const app = process.argv[2];
const archive = path.join(app, 'Contents/Resources/app.asar');
const forbiddenName = /(^|\/)(?:\.env(?:\.[^/]*)?|\.ssh|\.aws|\.gnupg|\.factory|Library\/Application Support|session-index\.sqlite|library\.db|[^/]+\.(?:p12|pfx|key))$/i;
const forbiddenContent = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  /AGE-SECRET-KEY-1[A-Z0-9]{20,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /AKIA[0-9A-Z]{16}/,
];
const homePaths = /(?:\/(?:Users|home)\/[^/\r\n'"<>\x00]+\/|[A-Za-z]:[\\/]+Users[\\/]+[^\\/\r\n'"<>\x00]+[\\/]+)/g;

function checkName(name) {
  if (forbiddenName.test(name)) throw new Error('Delivery contains a forbidden path');
}
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    checkName(path.relative(app, file));
    if (entry.isDirectory()) walk(file);
    else if (entry.isFile()) {
      const content = fs.readFileSync(file).toString('latin1');
      if (forbiddenContent.some((pattern) => pattern.test(content)))
        throw new Error('Delivery contains a forbidden credential');
      for (const [home] of content.matchAll(homePaths)) {
        if (home !== '/Users/runner/' && home !== '/home/runner/')
          throw new Error('Delivery contains a non-runner user path');
      }
    } else if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(file);
      if (path.isAbsolute(target) || !path.resolve(dir, target).startsWith(app + path.sep))
        throw new Error('Delivery contains a link outside the app');
    }
  }
}
for (const name of asar.listPackage(archive)) checkName(name);
walk(app);
console.log('Delivery path and credential checks passed');
