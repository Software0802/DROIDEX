const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const protectedPath = /(?:^|[\\/])sidecar[\\/]regression(?:[\\/]|$)/i;
const credentialName = /^(?:\.env(?:\..*)?|\.ssh|\.aws|\.gnupg|\.netrc|\.npmrc|\.git-credentials|\.gitconfig|\.gitmodules|\.gitignore_global|auth\.json|credentials?(?:[.-].*)?|cookies?(?:[.-].*)?|login data|partitions|local storage|id_(?:rsa|ed25519|ecdsa)(?:\..*)?|.*(?:secret|api-key|access-token|remote-access|pairing).*\.(?:bin|enc|json)|.*\.(?:pem|p12|pfx|key))$/i;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function segments(name) {
  check(typeof name === 'string' && name.length > 0, 'Expected a relative portable path');
  const parts = name.split('/');
  for (const part of parts) {
    check(
      part.length > 0 && part.length <= 255 && part !== '.' && part !== '..' && !/[<>:"\\|?*\u0000-\u001f]|[ .]$/.test(part) &&
        !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(part),
      'Unsafe or non-portable path segment',
    );
    check(!credentialName.test(part), 'Credential store is outside the migration manifest');
  }
  check(!protectedPath.test(name), 'Protected directory is outside the migration');
  return parts;
}

// Reject link and junction traversal before opening a file. The frozen snapshot and
// the destination's parent must remain private to the operator during the operation.
function absolute(name) {
  const full = path.resolve(name);
  check(!protectedPath.test(full), 'Protected directory is outside the migration');
  const root = path.parse(full).root;
  let current = root;
  for (const part of full.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const info = exists(current);
    check(!info?.isSymbolicLink(), 'Migration paths cannot cross symlinks or junctions');
  }
  return full;
}

function within(root, name) {
  return absolute(path.join(root, ...segments(name)));
}

function regular(file) {
  const info = exists(file);
  check(info?.isFile() && info.nlink === 1, 'Missing file or unsupported link in migration input');
  return info;
}

function hashFile(file) {
  regular(file);
  const fd = fs.openSync(file, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  try {
    let size;
    while ((size = fs.readSync(fd, buffer)) !== 0) hash.update(buffer.subarray(0, size));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function read(file) {
  regular(file);
  return fs.readFileSync(file);
}

function json(file) {
  return JSON.parse(read(file).toString('utf8'));
}

function checkText(text) {
  check(
    !/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{25,}|sk-(?:proj-)?[A-Za-z0-9_-]{25,})\b|https?:\/\/[^\s/@]+:[^\s/@]+@/i.test(text),
    'Recognizable credential found in selected content',
  );
}

function write(root, name, bytes) {
  const target = within(root, name);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600, flush: true });
}

function writeJson(root, name, value) {
  const text = JSON.stringify(value);
  checkText(text);
  write(root, name, text + '\n');
}

function copy(source, root, name, expected, scanText = false) {
  check(digest.test(expected), 'Expected a SHA-256 for a selected file');
  if (scanText) checkText(read(source).toString('utf8'));
  regular(source);
  const target = within(root, name);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o600);
  check(hashFile(target) === expected, 'Selected file hash mismatch');
  return target;
}

function assertSeparate(...roots) {
  const comparable = roots.map((root) => absolute(root).normalize('NFC').toLowerCase());
  comparable.forEach((root, index) => {
    for (const other of comparable.slice(index + 1)) {
      check(
        root !== other && !root.startsWith(other + path.sep) && !other.startsWith(root + path.sep),
        'Source, bundle and destination must be separate',
      );
    }
  });
}

function assertUnique(names) {
  const spelling = new Map();
  const files = new Set();
  const fold = (value) => value.normalize('NFC').toLowerCase();
  for (const name of names) {
    let prefix = '';
    for (const part of segments(name)) {
      check(!files.has(fold(prefix)), 'A migration file is also a directory');
      prefix += (prefix ? '/' : '') + part;
      const folded = fold(prefix);
      check(!spelling.has(folded) || spelling.get(folded) === prefix, 'Case-colliding migration paths');
      spelling.set(folded, prefix);
    }
    check(!files.has(fold(prefix)), 'Duplicate migration path');
    files.add(fold(prefix));
  }
  for (const name of files) {
    check(!name.split('/').slice(0, -1).some((_, i, parts) => files.has(parts.slice(0, i + 1).join('/'))),
      'A migration file is also a directory');
  }
}

function inventory(root, folder = '', allowed) {
  const rows = [];
  const dir = folder ? within(root, folder) : root;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const name = folder ? `${folder}/${entry.name}` : entry.name;
    const file = within(root, name);
    if (entry.isDirectory()) {
      check(!allowed || allowed.directories.has(name), 'Unexpected directory in bundle');
      rows.push(...inventory(root, name, allowed));
    } else {
      check(!allowed || allowed.files.has(name), 'Unexpected file in bundle');
      rows.push({ path: name, sha256: hashFile(file) });
    }
  }
  return rows;
}

function publish(destination, prepare) {
  destination = absolute(destination);
  check(!exists(destination), 'Destination already exists');
  const stage = fs.mkdtempSync(path.join(path.dirname(destination), '.project-migration-'));
  try {
    prepare(stage);
    // All contenders use the same claim. A dead process leaves an explicit, unopened
    // stage and claim for the operator to inspect before trying this name again.
    const claim = destination + '.migration-claim';
    fs.mkdirSync(claim, { mode: 0o700 });
    try {
      check(!exists(destination), 'Destination already exists');
      fs.renameSync(stage, destination);
    } finally {
      fs.rmdirSync(claim);
    }
  } finally {
    if (exists(stage)) fs.rmSync(stage, { recursive: true });
  }
}

module.exports = {
  absolute, assertSeparate, assertUnique, check, checkText, copy, digest, exists, fs, hashFile,
  inventory, json, path, publish, randomUUID, read, regular, segments, sha, within, write, writeJson,
};
