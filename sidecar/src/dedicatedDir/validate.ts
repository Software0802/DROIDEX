import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod/v3';
import { pathWithin } from '../filesystemPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import type { DedicatedChannel, DedicatedNamespace } from './roots.js';

const ownerMarkerSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(['bot', 'project']),
    id: z.string().min(1),
    instanceId: z.string().min(1),
    channel: z.enum(['prod', 'dev', 'custom']),
    createdAt: z.number().int().nonnegative().safe(),
  })
  .strict();

export type DedicatedOwnerMarker = z.infer<typeof ownerMarkerSchema>;

/**
 * Verifies that no path component from `expectedRoot` down to `targetPath` is a
 * symlink or Windows junction/reparse point, and that `realpath(targetPath)` stays
 * strictly inside `realpath(expectedRoot)`.
 */
export async function assertDirectoryWithinRoot(
  targetPath: string,
  expectedRoot: string,
): Promise<string> {
  const resolvedRoot = resolve(expectedRoot);
  const resolvedTarget = resolve(targetPath);

  const rootStat = await lstat(resolvedRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`Dedicated root ${resolvedRoot} must be a real directory, not a link.`);
  }
  const realRoot = await realpath(resolvedRoot);

  const rel = relative(resolvedRoot, resolvedTarget);
  if (!rel || isAbsolute(rel) || rel.startsWith('..') || rel.includes(`..${sep}`)) {
    throw new Error(`Directory ${resolvedTarget} escapes dedicated root ${resolvedRoot}.`);
  }

  let cursor = resolvedRoot;
  for (const part of rel.split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    const stat = await lstat(cursor);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink or junction inside dedicated directory: ${cursor}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Expected directory inside dedicated root: ${cursor}`);
    }
  }

  const realTarget = await realpath(resolvedTarget);
  if (!pathWithin(realRoot, realTarget) || realTarget === realRoot) {
    throw new Error(`Resolved directory ${realTarget} does not stay inside ${realRoot}.`);
  }
  return realTarget;
}

/** Verifies that `filePath` is a regular file (never a symlink) and no parent up to `root` is a symlink. */
export async function assertRegularFileWithin(
  filePath: string,
  entityDir: string,
): Promise<string> {
  const resolvedDir = resolve(entityDir);
  const resolvedFile = resolve(filePath);
  const rel = relative(resolvedDir, resolvedFile);
  if (!rel || isAbsolute(rel) || rel.startsWith('..')) {
    throw new Error(`File ${resolvedFile} is outside ${resolvedDir}.`);
  }
  const parts = rel.split(sep).filter(Boolean);
  let cursor = resolvedDir;
  for (let i = 0; i < parts.length; i += 1) {
    cursor = join(cursor, parts[i]);
    const st = await lstat(cursor);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlink at ${cursor}.`);
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      throw new Error(`Expected directory at ${cursor}.`);
    }
    if (i === parts.length - 1 && !st.isFile()) {
      throw new Error(`Expected regular file at ${cursor}.`);
    }
  }
  const realDir = await realpath(resolvedDir);
  const realParent = await realpath(dirname(resolvedFile));
  if (!pathWithin(realDir, realParent)) {
    throw new Error(`File ${resolvedFile} escapes ${resolvedDir}.`);
  }
  return resolvedFile;
}

export async function writeOwnerMarker(
  entityDir: string,
  markerRelativePath: string,
  marker: Omit<DedicatedOwnerMarker, 'version' | 'createdAt'> & { createdAt?: number },
): Promise<DedicatedOwnerMarker> {
  const full: DedicatedOwnerMarker = ownerMarkerSchema.parse({
    version: 1,
    kind: marker.kind,
    id: marker.id,
    instanceId: marker.instanceId,
    channel: marker.channel,
    createdAt: marker.createdAt ?? Date.now(),
  });
  await writeFileAtomically(
    join(entityDir, markerRelativePath),
    `${JSON.stringify(full, null, 2)}\n`,
  );
  return full;
}

async function readOwnerMarker(
  entityDir: string,
  markerRelativePath: string,
): Promise<DedicatedOwnerMarker | undefined> {
  const markerPath = join(entityDir, markerRelativePath);
  try {
    await assertRegularFileWithin(markerPath, entityDir);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const raw = await readFile(markerPath, 'utf8');
  return ownerMarkerSchema.parse(JSON.parse(raw));
}

export async function verifyOwnerMarker(
  entityDir: string,
  markerRelativePath: string,
  expected: {
    kind: DedicatedNamespace;
    id: string;
    channel?: DedicatedChannel;
    instanceId?: string;
  },
): Promise<DedicatedOwnerMarker> {
  const marker = await readOwnerMarker(entityDir, markerRelativePath);
  if (!marker) {
    throw new Error(`Directory ${entityDir} has no ownership marker; refusing to claim it.`);
  }
  if (marker.kind !== expected.kind || marker.id !== expected.id) {
    throw new Error(
      `Directory ${entityDir} belongs to ${marker.kind}:${marker.id}, not ${expected.kind}:${expected.id}.`,
    );
  }
  if (expected.channel !== undefined && marker.channel !== expected.channel) {
    throw new Error(
      `Directory ${entityDir} belongs to channel "${marker.channel}", not "${expected.channel}".`,
    );
  }
  if (expected.instanceId !== undefined && marker.instanceId !== expected.instanceId) {
    throw new Error(
      `Directory ${entityDir} belongs to another DROIDEX profile (${marker.instanceId}).`,
    );
  }
  return marker;
}
