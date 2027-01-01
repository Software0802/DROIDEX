import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import {
  captureWorktreeRegistration,
  cleanupEntry,
  probeOsWorktreeOccupancyReadOnly,
  scanWorktreeReadOnly,
} from './projectCleanupPreview.js';
import type { ProjectRecord } from './types.js';

const execFileAsync = promisify(execFile);
const launcherLease = z.object({
  pid: z.number().int().positive(),
  start: z.string().min(1),
  token: z.string().uuid(),
});
interface LocalResource {
  path: string;
  identity: string;
}
export type CleanupResourceRoot = LocalResource & { token: string };
type TestCleanupRequest = LocalResource & { lease: z.infer<typeof launcherLease> };

function resourceIdentity(info: { dev: number; ino: number; birthtimeMs: number }) {
  return `${String(info.dev)}:${String(info.ino)}:${String(info.birthtimeMs)}`;
}

export async function createCleanupResourceRoot(worktree: string): Promise<CleanupResourceRoot> {
  const token = randomUUID();
  const path = join(dirname(worktree), `.project-cleanup-${token}`);
  await mkdir(path, { mode: 0o700 });
  const identity = resourceIdentity(await lstat(path));
  await writeFile(join(path, 'owner'), token, { flag: 'wx', mode: 0o600 });
  return { path, identity, token };
}

export async function registerProjectCheckout(
  input: Parameters<typeof captureWorktreeRegistration>[0],
) {
  const registration = await captureWorktreeRegistration(input);
  return {
    ...registration,
    resourceRoot: await createCleanupResourceRoot(registration.canonicalPath),
  };
}

export function cleanupResourceEnv(
  record: Readonly<ProjectRecord>,
  workerId: string,
  launchRoot?: string,
): Record<string, string> {
  const root =
    launchRoot ??
    record.worktreeRegistrations?.find((entry) => entry.workerId === workerId)?.resourceRoot?.path;
  return root ? { DROIDEX_PROJECT_CLEANUP_ROOT: root } : {};
}

const manifest = z.object({
  token: z.string(),
  identity: z.string(),
  kind: z.enum(['dependencies', 'build', 'temporary']),
  launcher: z.literal('test').optional(),
});

export async function inspectCleanupResources(
  root: CleanupResourceRoot,
  branch: string,
  otherFolders: readonly string[],
  authorized: boolean,
) {
  const entries = [];
  const eligible: LocalResource[] = [];
  const tests: TestCleanupRequest[] = [];
  const rootMatches =
    (await realpath(root.path).catch(() => '')) === root.path &&
    resourceIdentity(await lstat(root.path)) === root.identity &&
    (await readFile(join(root.path, 'owner'), 'utf8')) === root.token;
  if (!rootMatches)
    return {
      entries: [
        cleanupEntry(root.path, branch, 'temporary', [
          'The registered resource folder identity changed.',
        ]),
      ],
      eligible,
      tests,
    };
  for (const name of await readdir(root.path)) {
    if (name === 'owner') continue;
    const path = join(root.path, name);
    const info = await lstat(path);
    const reasons: string[] = [];
    const resource = info.isDirectory()
      ? await readSmallManifest(join(path, 'resource.json'), manifest)
      : undefined;
    if (
      !resource ||
      resource.token !== root.token ||
      resourceIdentity(info) !== resource.identity
    ) {
      entries.push(
        cleanupEntry(path, branch, 'temporary', [
          'No matching Project registration for this resource.',
        ]),
      );
      continue;
    }
    if (otherFolders.some((folder) => pathWithin(path, canonicalPath(folder))))
      reasons.push('Another task or Project uses this resource.');
    const scan = await scanWorktreeReadOnly(path, { testBuild: resource.kind === 'build' });
    if (
      scan.protectedPath ||
      scan.hasActiveMountPoint ||
      scan.hasNestedGitRepo ||
      scan.hasSymlinkHazard ||
      scan.hasLockFile ||
      scan.unreadableDirectories.length ||
      scan.cacheMixedEvidenceFiles.length
    )
      reasons.push(
        'This resource contains evidence, a protected path, or files that could not be checked.',
      );
    if (!reasons.length) {
      const occupancy = await probeOsWorktreeOccupancyReadOnly(path);
      if (
        !occupancy.complete ||
        occupancy.openFileHandlesDetected ||
        occupancy.runningProcesses.length
      )
        reasons.push('A process is using this resource, or its occupancy could not be checked.');
      if (resource.launcher === 'test' && occupancy.runningProcesses.length) {
        const file = join(path, 'launcher.json');
        const lease = await readSmallManifest(file, launcherLease);
        const matching =
          lease &&
          occupancy.runningProcesses.some(
            (proc) => proc.pid === lease.pid && proc.files?.includes(file),
          );
        const verified =
          matching && (await processStart(lease.pid)) === lease.start ? lease : undefined;
        if (verified) tests.push({ path, identity: resource.identity, lease: verified });
        entries.push(
          cleanupEntry(
            verified ? `PID ${String(verified.pid)} · ${path}` : path,
            branch,
            'test-instance',
            verified ? [] : ['The original test launcher could not prove ownership and occupancy.'],
            authorized,
          ),
        );
      }
    }
    if (!reasons.length) eligible.push({ path, identity: resource.identity });
    entries.push({
      ...cleanupEntry(path, branch, resource.kind, reasons, authorized),
      estimatedLogicalBytes: scan.logicalBytes,
    });
  }
  return { entries, eligible, tests };
}

function hasIdentity(root: CleanupResourceRoot, resource: LocalResource) {
  const { path, identity } = resource;
  return (
    dirname(path) === root.path &&
    canonicalPath(path) === path &&
    resourceIdentity(lstatSync(root.path)) === root.identity &&
    resourceIdentity(lstatSync(path)) === identity
  );
}

export function removeCleanupResource(
  root: CleanupResourceRoot,
  resource: LocalResource,
  requireCurrent: () => void,
) {
  if (!hasIdentity(root, resource)) return;
  requireCurrent();
  rmSync(resource.path, { recursive: true });
}

async function processStart(pid: number) {
  return execFileAsync('ps', ['-p', String(pid), '-o', 'lstart='], { timeout: 2_000 }).then(
    ({ stdout }) => stdout.trim(),
    () => '',
  );
}

async function readSmallManifest<T>(path: string, schema: z.ZodType<T>) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size >= 1024) return undefined;
    return schema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return undefined;
  }
}

export async function requestTestExit(
  root: CleanupResourceRoot,
  test: TestCleanupRequest,
  requireCurrent: () => void,
) {
  const { path, lease } = test;
  if ((await processStart(lease.pid)) !== lease.start || !hasIdentity(root, test)) return;
  requireCurrent();
  try {
    writeFileSync(join(path, 'stop.request'), lease.token, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
}
