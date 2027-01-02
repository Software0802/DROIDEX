import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod/v3';
import { canonicalPath, samePath } from '../filesystemPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import type { DedicatedChannel, DedicatedRootResolution } from './roots.js';

const ROOT_META_FILE = '.root.json';
const WRITER_LOCK_FILE = '.writer.lock';
const MAX_LOCK_ATTEMPTS = 4;

const rootMetaSchema = z
  .object({
    version: z.literal(1),
    channel: z.enum(['prod', 'dev', 'custom']),
    instanceId: z.string().min(1),
    profileDir: z.string().min(1),
    createdAt: z.number().int().nonnegative().safe(),
  })
  .strict();

const lockPayloadSchema = z
  .object({
    version: z.literal(1),
    pid: z.number().int().positive(),
    nonce: z.string().min(1),
    instanceId: z.string().min(1),
    channel: z.enum(['prod', 'dev', 'custom']),
    profileDir: z.string().min(1),
    acquiredAt: z.number().int().nonnegative().safe(),
  })
  .strict();

export type DedicatedRootLockErrorCode = 'locked' | 'foreign-profile' | 'unsafe-root';

export class DedicatedRootLockError extends Error {
  constructor(
    readonly code: DedicatedRootLockErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DedicatedRootLockError';
  }
}

export interface DedicatedRootLease {
  readonly root: string;
  readonly realRoot: string;
  readonly channel: DedicatedChannel;
  readonly profileDir: string;
  readonly instanceId: string;
  readonly released: boolean;
  release(): Promise<void>;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists under another user; ESRCH means it is gone.
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

async function verifyAndBindRootMeta(
  realRoot: string,
  resolution: DedicatedRootResolution,
): Promise<void> {
  const metaPath = join(realRoot, ROOT_META_FILE);
  const canonicalProfile = canonicalPath(resolution.profileDir);
  try {
    const metaStat = await lstat(metaPath);
    if (metaStat.isSymbolicLink() || !metaStat.isFile()) {
      throw new DedicatedRootLockError(
        'unsafe-root',
        `Dedicated root metadata ${metaPath} is not a regular file.`,
      );
    }
    const existing = rootMetaSchema.parse(JSON.parse(await readFile(metaPath, 'utf8')));
    const sameChannel = existing.channel === resolution.channel;
    const sameOwner =
      existing.instanceId === resolution.instanceId ||
      samePath(canonicalPath(existing.profileDir), canonicalProfile);
    if (!sameChannel || !sameOwner) {
      throw new DedicatedRootLockError(
        'foreign-profile',
        `Dedicated root ${realRoot} is already bound to ${existing.channel} profile (${existing.profileDir}); refusing ${resolution.channel} profile (${resolution.profileDir}).`,
      );
    }
    return;
  } catch (error) {
    if (error instanceof DedicatedRootLockError) throw error;
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new DedicatedRootLockError(
        'unsafe-root',
        `Could not read dedicated root metadata at ${metaPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  await writeFileAtomically(
    metaPath,
    `${JSON.stringify(
      {
        version: 1,
        channel: resolution.channel,
        instanceId: resolution.instanceId,
        profileDir: canonicalProfile,
        createdAt: Date.now(),
      },
      null,
      2,
    )}\n`,
  );
}

/**
 * Acquires the single-writer exclusive lease on `resolution.root`.
 * Refuses symlinked roots, roots bound to a different profile/channel, and active
 * concurrent writers from the same or another process. Recovers dead-PID stale locks.
 */
export async function acquireDedicatedRootLock(
  resolution: DedicatedRootResolution,
): Promise<DedicatedRootLease> {
  await mkdir(resolution.root, { recursive: true, mode: 0o700 });
  const rootStat = await lstat(resolution.root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new DedicatedRootLockError(
      'unsafe-root',
      `Dedicated root ${resolution.root} must be a real directory, not a symlink or junction.`,
    );
  }
  const realRoot = await realpath(resolution.root);
  await verifyAndBindRootMeta(realRoot, resolution);

  const lockPath = join(realRoot, WRITER_LOCK_FILE);
  const nonce = randomUUID();
  const payload = lockPayloadSchema.parse({
    version: 1,
    pid: process.pid,
    nonce,
    instanceId: resolution.instanceId,
    channel: resolution.channel,
    profileDir: canonicalPath(resolution.profileDir),
    acquiredAt: Date.now(),
  });

  for (let attempt = 0; attempt < MAX_LOCK_ATTEMPTS; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(payload)}\n`, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      let isReleased = false;
      return {
        root: resolution.root,
        realRoot,
        channel: resolution.channel,
        profileDir: resolution.profileDir,
        instanceId: resolution.instanceId,
        get released() {
          return isReleased;
        },
        async release() {
          if (isReleased) return;
          isReleased = true;
          try {
            const current = lockPayloadSchema.safeParse(
              JSON.parse(await readFile(lockPath, 'utf8')),
            );
            if (current.success && current.data.nonce === nonce) {
              await unlink(lockPath);
            }
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
              console.warn('Could not release dedicated root writer lock:', error);
            }
          }
        },
      };
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      let existing: z.infer<typeof lockPayloadSchema> | undefined;
      try {
        existing = lockPayloadSchema.parse(JSON.parse(await readFile(lockPath, 'utf8')));
      } catch {
        // Unparseable or vanished mid-read; if gone, retry immediately.
      }
      if (!existing) {
        const stalePath = `${lockPath}.corrupt-${randomUUID().slice(0, 8)}`;
        await rename(lockPath, stalePath).catch(() => undefined);
        await unlink(stalePath).catch(() => undefined);
        continue;
      }
      if (isPidAlive(existing.pid)) {
        const foreign =
          existing.channel !== resolution.channel || existing.instanceId !== resolution.instanceId;
        throw new DedicatedRootLockError(
          foreign ? 'foreign-profile' : 'locked',
          foreign
            ? `Dedicated root ${realRoot} is locked by live ${existing.channel} profile (pid ${String(existing.pid)}).`
            : `Dedicated root ${realRoot} already has an active writer (pid ${String(existing.pid)}).`,
        );
      }
      // Dead PID: atomically move the stale lock aside so concurrent reclaimers race cleanly.
      const stalePath = `${lockPath}.stale-${randomUUID().slice(0, 8)}`;
      try {
        await rename(lockPath, stalePath);
        await unlink(stalePath).catch(() => undefined);
      } catch {
        // Another reclaimer moved it first; retry loop.
      }
    }
  }

  throw new DedicatedRootLockError(
    'locked',
    `Could not acquire writer lock on dedicated root ${realRoot} after ${String(MAX_LOCK_ATTEMPTS)} attempts.`,
  );
}
