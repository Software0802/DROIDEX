const {
  absolute, assertSeparate, assertUnique, check, copy, digest, exists, fs, hashFile, path,
  read, segments, sha, within, write,
} = require('./files.cjs');
const { targetRoot } = require('./paths.cjs');

const gitMetadata = /^(?:HEAD|index|packed-refs|ORIG_HEAD|refs\/.+|logs\/(?:HEAD|refs\/.+)|objects\/(?:[a-f0-9]{2}\/[a-f0-9]{38,62}|pack\/pack-[a-f0-9]+\.(?:pack|idx))|worktrees\/[^/]+\/(?:HEAD|index|ORIG_HEAD|gitdir|commondir|locked|logs\/HEAD|refs\/.+))$/;
const gitPointer = /(?:^|\/)\.git\/worktrees\/[^/]+\/gitdir$/;

function validatePath(name) {
  const parts = segments(name);
  check(parts.length >= 2 && !parts.some((part) => /^(?:node_modules|dist|\.git-credentials)$/i.test(part)),
    'Git inventory must name an explicit checkout file');
  const git = parts.findIndex((part) => part.toLowerCase() === '.git');
  if (git < 0) return;
  check(git > 0 && parts[git] === '.git', 'Bad Git metadata path');
  if (git < parts.length - 1) {
    check(gitMetadata.test(parts.slice(git + 1).join('/')), 'Unsupported or private Git metadata');
  }
}

function packGit(source, stage, spec, move) {
  if (spec === undefined) return null;
  const target = targetRoot(spec.target);
  check(spec.reviewedObjects === true, 'Git delta requires a reviewed object and working file inventory');
  assertUnique(spec.entries.map((entry) => entry.path));
  const entries = [];
  for (const entry of spec.entries) {
    const { path: name, before, source: expected } = entry;
    validatePath(name);
    check((before === null || digest.test(before)) && (expected === null || digest.test(expected)) &&
      !(before === null && expected === null), 'Invalid Git delta hash');
    const filename = 'delta/' + name;
    let after = expected;
    if (expected !== null) {
      const file = within(source, 'git/' + name);
      if (name.endsWith('/.git') || gitPointer.test(name)) {
        const contents = read(file);
        check(sha(contents) === expected, 'Git pointer changed in the snapshot');
        const marker = name.endsWith('/.git') ? 'gitdir: ' : '';
        const old = contents.toString('utf8').trimEnd();
        check(old.startsWith(marker), 'Invalid Git worktree pointer');
        const moved = move(old.slice(marker.length)).replaceAll('\\', '/');
        const root = target.replaceAll('\\', '/');
        check(moved.toLowerCase().startsWith(root.toLowerCase() + '/') &&
          (marker ? /\/\.git\/worktrees\/[^/]+$/.test(moved) : moved.endsWith('/.git')),
        'Git worktree pointer leaves the recovered Git workspace');
        const result = marker + moved + '\n';
        after = sha(result);
        if (after !== before) write(stage, filename, result);
      } else {
        if (name.endsWith('/commondir') && name.includes('/.git/worktrees/'))
          check(read(file).toString('utf8').trim() === '../..', 'Unsupported Git common directory');
        if (expected !== before) {
          const binary = /\/\.git\/(?:objects\/|(?:worktrees\/[^/]+\/)?index$)/.test(name);
          copy(file, stage, filename, expected, !binary);
        } else check(hashFile(file) === expected, 'Unchanged Git file is inconsistent with the inventory');
      }
    }
    if (after !== before) entries.push({ path: name, before, after, executable: entry.executable === true });
  }
  for (const { checkout, metadata } of spec.worktrees) {
    validatePath(checkout + '/.git');
    validatePath(metadata + '/gitdir');
    check(gitPointer.test(metadata + '/gitdir'), 'Invalid linked worktree metadata location');
  }
  return { target, entries, worktrees: spec.worktrees };
}

function checkBaseline(root, journal, entries) {
  const actual = [];
  for (const { path: name, before, after } of entries) {
    validatePath(name);
    const current = within(root, name);
    const saved = within(journal, 'baseline/' + name);
    const currentHash = exists(current) ? hashFile(current) : null;
    const savedHash = exists(saved) ? hashFile(saved) : null;
    check(savedHash === null || (before !== null && savedHash === before), 'Git rollback journal is damaged');
    check(
      (currentHash === before && savedHash === null) ||
      (currentHash === after && (before === null || savedHash === before)) ||
      (currentHash === null && savedHash === before && before !== null),
      'Git checkout differs from the reviewed Windows baseline or completed delta',
    );
    actual.push({ current, currentHash, saved, savedHash });
  }
  return actual;
}

function applyGit(bundle, seal, delta) {
  check(delta, 'Bundle contains no Git delta');
  const root = absolute(delta.target);
  check(delta.target.startsWith('/') === (process.platform !== 'win32') && exists(root)?.isDirectory(),
    'Git target must be the absolute recovered workspace on this platform');
  assertSeparate(bundle, root);
  const journal = absolute(path.join(root, '.droidex-migration-' + seal));
  const claim = root + '.git-migration-claim';
  fs.mkdirSync(claim, { mode: 0o700 });
  try {
    const previous = checkBaseline(root, journal, delta.entries);
    for (const [i, { path: name, before, after, executable }] of delta.entries.entries()) {
      const { current, currentHash, saved } = previous[i];
      if (currentHash === after) continue;
      const incoming = within(journal, 'incoming/' + name);
      if (after !== null) {
        if (exists(incoming) && hashFile(incoming) !== after) fs.unlinkSync(incoming);
        if (!exists(incoming)) copy(within(bundle, 'delta/' + name), journal, 'incoming/' + name, after);
        if (executable && process.platform !== 'win32') fs.chmodSync(incoming, 0o700);
      }
      if (before !== null && currentHash === before) {
        fs.mkdirSync(path.dirname(saved), { recursive: true, mode: 0o700 });
        fs.renameSync(current, saved);
      }
      if (after !== null) {
        fs.mkdirSync(path.dirname(current), { recursive: true, mode: 0o700 });
        fs.renameSync(incoming, current);
      }
    }
    verifyWorktrees(root, delta.worktrees);
    return { files: delta.entries.length, journal };
  } finally {
    fs.rmdirSync(claim);
  }
}

function verifyWorktrees(root, worktrees) {
  for (const { checkout, metadata } of worktrees) {
    const checkoutPointer = within(root, checkout + '/.git');
    const registryPointer = within(root, metadata + '/gitdir');
    const refersTo = (from, to) => path.isAbsolute(from) && path.relative(from, to) === '';
    const pointer = /^gitdir: (.+)$/.exec(read(checkoutPointer).toString('utf8').trim());
    check(pointer && refersTo(pointer[1], path.dirname(registryPointer)) &&
      refersTo(read(registryPointer).toString('utf8').trim(), checkoutPointer) &&
      read(within(root, metadata + '/commondir')).toString('utf8').trim() === '../..',
    'Linked worktree pointer and Git registry do not agree');
  }
}

function verifyApplied(bundle, seal, delta) {
  const root = absolute(delta.target);
  assertSeparate(bundle, root);
  check(!exists(root + '.git-migration-claim'), 'Git delta is still being applied');
  const journal = absolute(path.join(root, '.droidex-migration-' + seal));
  const actual = checkBaseline(root, journal, delta.entries);
  check(delta.entries.every(({ after }, i) => actual[i].currentHash === after), 'Apply the verified Git delta first');
  verifyWorktrees(root, delta.worktrees);
}

module.exports = { applyGit, packGit, verifyApplied };
