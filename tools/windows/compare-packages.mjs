// Compare the application payloads before NSIS compression, including the
// main EXE after accounting for the ASAR digest embedded in its PE resources.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';
import asar from '@electron/asar';

const [delivery, walk] = process.argv.slice(2);
const archivePath = join('resources', 'app.asar');
const exeName = 'DROIDEX Dev.exe';

function inventory(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function executableHash(root, headerString) {
  const exe = readFileSync(join(root, exeName));
  const digest = createHash('sha256').update(headerString).digest('hex');
  const embedded = exe.indexOf(digest);
  assert.ok(embedded >= 0, `${root} lacks its ASAR integrity digest`);
  assert.equal(exe.indexOf(digest, embedded + digest.length), -1, 'duplicated ASAR digest');
  exe.fill(0, embedded, embedded + digest.length);
  const optionalHeader = exe.readUInt32LE(0x3c) + 24;
  exe.writeUInt32LE(0, optionalHeader + 64); // PE checksum changes with the digest.
  return createHash('sha256').update(exe).digest('hex');
}

const deliveryFiles = inventory(delivery);
assert.deepEqual(inventory(walk), deliveryFiles);
for (const file of deliveryFiles) {
  if (file !== archivePath && file !== exeName)
    assert.equal(await hashFile(join(walk, file)), await hashFile(join(delivery, file)), file);
}

const deliveredAsar = join(delivery, archivePath);
const walkAsar = join(walk, archivePath);
const deliveredHeader = asar.getRawHeader(deliveredAsar);
const walkHeader = asar.getRawHeader(walkAsar);
assert.equal(
  executableHash(walk, walkHeader.headerString),
  executableHash(delivery, deliveredHeader.headerString),
);

function asarEntries({ files }) {
  return Object.fromEntries(
    Object.entries(files).map(([name, record]) => {
      if (record.files) return [name, asarEntries(record)];
      const entry = { ...record };
      delete entry.offset;
      return [name, entry];
    }),
  );
}

const deliveredEntries = asarEntries(deliveredHeader.header);
const { 'walk.cjs': walkEntry, ...walkEntries } = asarEntries(walkHeader.header);
assert.ok(walkEntry);
const metadata = (archive) => JSON.parse(asar.extractFile(archive, 'package.json').toString());
const deliveredPackage = metadata(deliveredAsar);
const walkPackage = metadata(walkAsar);
assert.equal(walkPackage.main, 'walk.cjs');
assert.deepEqual({ ...walkPackage, main: deliveredPackage.main }, deliveredPackage);
delete deliveredEntries['package.json'];
delete walkEntries['package.json'];
assert.deepEqual(walkEntries, deliveredEntries);
console.log('The Windows app payloads differ only in the walkthrough entry and its metadata.');
