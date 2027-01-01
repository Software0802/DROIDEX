import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  statfs,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const roots = ['.', 'sidecar'];
const inputs = roots.flatMap((root) =>
  ['package.json', 'package-lock.json'].map((file) => join(root, file)),
);
const seedManifest = 'droidex-dependency-seed.json';
const cacheName = '.droidex-dependencies';
const reserve = 3 * 1024 ** 3;
const bundledElectron = 'Electron.app/Contents/MacOS/Electron';

// Compare the CLI Node that will run repository tests, including when the app
// itself runs its sidecar under Electron's Node.
const runtimeProbe =
  'JSON.stringify([process.platform, process.arch, process.versions.node.split(".")[0], process.versions.modules])';
const runtime = async () =>
  (await exec('node', ['-p', runtimeProbe], { timeout: 5_000 })).stdout.trim();

async function fingerprint(cwd: string) {
  return Promise.all(
    inputs.map(async (file) =>
      createHash('sha256')
        .update(await readFile(join(cwd, file)))
        .digest('hex'),
    ),
  );
}

const inside = (root: string, path: string) => {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
};

async function checkLinks(cache: string, root: string, checkout?: string) {
  const modules = join(cache, root, 'node_modules');
  if (!(await lstat(modules)).isDirectory())
    throw new Error(`${root}/node_modules must be a real directory.`);
  for (const entry of await readdir(modules, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const file = join(entry.parentPath, entry.name);
    const target = await readlink(file);
    // This npm file: dependency belongs to the receiving checkout.
    if (
      root === '.' &&
      relative(modules, file) === '@droidex/sparkle-updater' &&
      target === '../../native/sparkle-updater'
    ) {
      if (checkout) {
        const local = await realpath(join(checkout, 'native', 'sparkle-updater'));
        if (!inside(checkout, local))
          throw new Error('The sparkle-updater package is outside this worktree.');
        await unlink(file);
        await symlink(relative(entry.parentPath, local), file, 'dir');
      }
      continue;
    }
    if (
      isAbsolute(target) ||
      !inside(modules, resolve(entry.parentPath, target)) ||
      !inside(modules, await realpath(file).catch(() => ''))
    ) {
      throw new Error(`${root}/node_modules has an invalid link at ${relative(modules, file)}.`);
    }
  }
}

async function checkInstall(cwd: string) {
  const modules = join(cwd, 'node_modules');
  const electron = join(modules, 'electron');
  try {
    if ((await readFile(join(electron, 'path.txt'), 'utf8')) !== bundledElectron) throw new Error();
    const dist = join(electron, 'dist', 'Electron.app', 'Contents');
    const framework = join(dist, 'Frameworks', 'Electron Framework.framework');
    await access(join(framework, 'Electron Framework'), constants.R_OK);
    await access(join(framework, 'Resources', 'icudtl.dat'), constants.R_OK);
    await access(join(framework, 'Resources', 'resources.pak'), constants.R_OK);
    await access(
      join(dist, 'Frameworks', 'Electron Helper.app', 'Contents', 'MacOS', 'Electron Helper'),
      constants.X_OK,
    );
    const { stdout } = await exec(join(dist, 'MacOS', 'Electron'), ['-p', 'process.arch'], {
      timeout: 10_000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    if (stdout.trim() !== process.arch) throw new Error();
    const info: unknown = JSON.parse(await readFile(join(electron, 'package.json'), 'utf8'));
    const version = (await readFile(join(electron, 'dist', 'version'), 'utf8')).trim();
    if (!object(info) || version !== info.version) throw new Error();
  } catch {
    throw new Error('The seed has an incomplete Electron runtime.');
  }
  for (const root of roots) {
    try {
      await exec(join(cwd, root, 'node_modules', '.bin', 'esbuild'), ['--version'], {
        timeout: 5_000,
      });
    } catch {
      throw new Error(`${root}/node_modules/.bin/esbuild is missing or incompatible.`);
    }
  }
  try {
    await exec(
      'node',
      [
        '-e',
        'for (const pkg of ["node-pty", "sherpa-onnx-node"]) require(process.cwd() + "/node_modules/" + pkg)',
      ],
      { cwd, timeout: 5_000 },
    );
  } catch {
    throw new Error('The seed is missing compatible node-pty or sherpa-onnx native modules.');
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

async function checkLockedPackages(cwd: string) {
  const lock: unknown = JSON.parse(await readFile(join(cwd, 'package-lock.json'), 'utf8'));
  if (!object(lock) || !object(lock.packages))
    throw new Error('The seed needs an npm package lock.');
  for (const [path, locked] of Object.entries(lock.packages)) {
    if (
      !path.startsWith('node_modules/') ||
      !inside(cwd, resolve(cwd, path)) ||
      !object(locked) ||
      locked.link
    )
      continue;
    const present = await readFile(join(cwd, path, 'package.json'), 'utf8').catch(
      (error: unknown) => {
        if (
          locked.optional === true &&
          error instanceof Error &&
          'code' in error &&
          error.code === 'ENOENT'
        )
          return undefined;
        throw new Error(`The seed is missing ${path}.`);
      },
    );
    if (present === undefined) continue;
    const installed: unknown = JSON.parse(present);
    if (!object(installed) || installed.version !== locked.version)
      throw new Error(`The seed version of ${path} differs from its lockfile.`);
  }
}

/** Pins a trusted local install. Only this explicit command writes to the seed. */
export async function pinMemberDependencies(seed: string) {
  if (process.platform !== 'darwin') throw new Error('Dependency seeding requires macOS.');
  for (const root of roots) {
    await checkLinks(seed, root);
    await checkLockedPackages(join(seed, root));
  }
  await checkInstall(seed);
  await writeFile(
    join(seed, seedManifest),
    JSON.stringify({
      runtime: await runtime(),
      inputs: await fingerprint(seed),
    }) + '\n',
    { flag: 'wx' },
  );
}

async function matchingSeed(cwd: string, seedPath: string) {
  if (process.platform !== 'darwin') throw new Error('Dependency cloning requires macOS.');
  if (!isAbsolute(seedPath)) throw new Error('The dependency seed must be an absolute path.');
  const seed = await realpath(seedPath).catch(() => {
    throw new Error('The configured dependency seed is missing.');
  });
  if (inside(cwd, seed) || inside(seed, cwd))
    throw new Error('The seed must be separate from the worktree.');
  const raw = await readFile(join(seed, seedManifest), 'utf8').catch(() => {
    throw new Error('The dependency seed has no pin manifest.');
  });
  const expected: unknown = JSON.parse(raw);
  if (!object(expected) || expected.runtime !== (await runtime()))
    throw new Error(
      'The dependency seed requires a different Node version, ABI, platform, or architecture.',
    );
  const inputs = JSON.stringify(await fingerprint(cwd));
  if (
    JSON.stringify(expected.inputs) !== inputs ||
    JSON.stringify(await fingerprint(seed)) !== inputs
  )
    throw new Error('The package manifests or lockfiles differ from the pinned dependency seed.');
  return seed;
}

async function checkDestination(cwd: string, seed: string) {
  const [target, source, space, sidecar] = await Promise.all([
    lstat(cwd),
    lstat(seed),
    statfs(cwd),
    lstat(join(cwd, 'sidecar')),
  ]);
  if (!sidecar.isDirectory()) throw new Error('The sidecar is not a real directory.');
  if (target.dev !== source.dev || target.dev !== sidecar.dev)
    throw new Error('The dependency seed and targets must be on the same volume.');
  if (space.bsize * space.bavail < reserve) throw new Error('Free disk space is below 3 GiB.');
}

export async function prepareMemberDependencies(
  cwd: string,
  seedPath: string,
  requireCurrent: () => void,
): Promise<(() => Promise<void>) | undefined> {
  if (!seedPath) return;
  let staged: string | undefined;
  const links: string[] = [];
  const published = join(cwd, cacheName);
  const cleanup = async () => {
    for (const file of links) await rm(file, { force: true });
    await rm(published, { recursive: true, force: true });
  };
  try {
    const seed = await matchingSeed(cwd, seedPath);
    requireCurrent();
    await checkDestination(cwd, seed);
    requireCurrent();

    staged = await mkdtemp(join(cwd, cacheName + '-'));
    requireCurrent();
    await mkdir(join(staged, 'sidecar'));
    for (const root of roots) {
      requireCurrent();
      const source = join(seed, root, 'node_modules');
      if (!(await lstat(source)).isDirectory())
        throw new Error(`The seed has no real ${root}/node_modules directory.`);
      requireCurrent();
      await exec('/bin/cp', ['-cRP', source, join(staged, root, 'node_modules')], {
        timeout: 90_000,
      });
      requireCurrent();
      await checkLinks(staged, root, cwd);
    }
    await checkInstall(staged);
    requireCurrent();

    // Both paths become usable in the same rename. The links only reach this
    // worktree's own copy, and until that rename they cannot expose a partial copy.
    const prepared = [
      [join(cwd, 'sidecar', 'node_modules'), `../${cacheName}/sidecar/node_modules`],
      [join(cwd, 'node_modules'), `${cacheName}/node_modules`],
    ];
    for (const [file, target] of prepared) {
      symlinkSync(target, file, 'dir');
      links.push(file);
    }
    renameSync(staged, published);
    staged = undefined;
    return cleanup;
  } catch (error) {
    for (const file of links) unlinkSync(file);
    requireCurrent();
    let reason = error instanceof Error ? error.message : String(error);
    if (reason.includes('No space left on device') || (object(error) && error.code === 'ENOSPC'))
      reason = 'Free disk space ran out while cloning.';
    console.warn(`Worktree dependency preparation skipped for ${cwd}. ${reason}`);
    return undefined;
  } finally {
    if (staged) await rm(staged, { recursive: true, force: true });
  }
}
