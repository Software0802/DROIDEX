import { lstat, mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v3';
import {
  acquireDedicatedRootLock,
  allocateDedicatedDirectory,
  assertDirectoryWithinRoot,
  assertRegularFileWithin,
  candidateDirectoryName,
  directoryCollisionKey,
  displayDedicatedPath,
  recoverPendingRename,
  renameDedicatedDirectory,
  resolveDedicatedRoot,
  verifyOwnerMarker,
  writeOwnerMarker,
  type DedicatedRootLease,
  type DedicatedRootOptions,
  type DedicatedRootResolution,
} from '../dedicatedDir/index.js';
import { fileVersion } from './projectFolder.js';
import { writeFileAtomically } from './atomicWrite.js';

export const FIRST_MATE_MEMORY_FILE = 'FirstMateMemory.md';
const PROJECT_STATE_DIR = '.state';
export const PROJECT_OWNER_MARKER_REL = join(PROJECT_STATE_DIR, 'owner.json');
const PROJECT_LAST_VALID_REL = join(PROJECT_STATE_DIR, 'last-valid.md');
const PROJECT_PRIVATE_ARCHIVE_REL = join(PROJECT_STATE_DIR, 'private-archive.json');
const PROJECT_REGISTRY_FILE = '.registry.json';
export const UNASSIGNED_DIR = '.unassigned';
const UNASSIGNED_ARCHIVE_FILE = 'unassigned-memory.json';

export function projectMigrationScope(projectId?: string): string | undefined {
  return projectId === undefined ? undefined : fileVersion(projectId);
}

const registryEntrySchema = z
  .object({
    projectId: z.string().min(1),
    segment: z.string().min(1),
    createdAt: z.number().int().nonnegative().safe(),
    updatedAt: z.number().int().nonnegative().safe(),
  })
  .strict();

const registryTombstoneSchema = z
  .object({
    projectId: z.string().min(1),
    removedAt: z.number().int().nonnegative().safe(),
  })
  .strict();

const registrySchema = z
  .object({
    version: z.literal(1),
    entries: z.record(registryEntrySchema),
    tombstones: z.record(registryTombstoneSchema).default({}),
  })
  .strict();

const privateArchiveEntrySchema = z
  .object({
    id: z.string().min(1),
    source: z.string().min(1),
    reason: z.string().min(1),
    text: z.string(),
    archivedAt: z.number().int().nonnegative().safe(),
    projectId: z.string().min(1).optional(),
    projectName: z.string().optional(),
  })
  .strict();

export const privateArchiveDocumentSchema = z
  .object({
    version: z.literal(1),
    updatedAt: z.number().int().nonnegative().safe(),
    entries: z.array(privateArchiveEntrySchema),
  })
  .strict();

export type ProjectRegistryEntry = z.infer<typeof registryEntrySchema>;
export type ProjectRegistryTombstone = z.infer<typeof registryTombstoneSchema>;
export type ProjectRegistryDocument = z.infer<typeof registrySchema>;
export type PrivateArchiveEntry = z.infer<typeof privateArchiveEntrySchema>;
export type PrivateArchiveDocument = z.infer<typeof privateArchiveDocumentSchema>;

const projectStateDir = (projectDir: string) => join(projectDir, PROJECT_STATE_DIR);
export const firstMateMemoryPath = (projectDir: string) => join(projectDir, FIRST_MATE_MEMORY_FILE);
export const projectLastValidPath = (projectDir: string) =>
  join(projectDir, PROJECT_LAST_VALID_REL);
export const projectPrivateArchivePath = (projectDir: string) =>
  join(projectDir, PROJECT_PRIVATE_ARCHIVE_REL);
export const projectHandoffPath = (projectDir: string, hash: string) => {
  if (!/^[a-f0-9]{16}$/.test(hash)) throw new Error('Invalid private handoff identifier.');
  return join(projectDir, PROJECT_STATE_DIR, `handoff-${hash}.md`);
};
const projectRegistryPath = (projectsRoot: string) => join(projectsRoot, PROJECT_REGISTRY_FILE);
export const unassignedArchivePath = (projectsRoot: string) =>
  join(projectsRoot, UNASSIGNED_DIR, UNASSIGNED_ARCHIVE_FILE);

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

export function emptyProjectRegistry(): ProjectRegistryDocument {
  return { version: 1, entries: {}, tombstones: {} };
}

export async function readProjectRegistry(
  projectsRoot: string,
): Promise<ProjectRegistryDocument | undefined> {
  try {
    const raw = await readFile(projectRegistryPath(projectsRoot), 'utf8');
    return registrySchema.parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function writeProjectRegistry(
  projectsRoot: string,
  registry: ProjectRegistryDocument,
): Promise<void> {
  const validated = registrySchema.parse(registry);
  await mkdir(projectsRoot, { recursive: true, mode: 0o700 });
  await writeFileAtomically(
    projectRegistryPath(projectsRoot),
    `${JSON.stringify(validated, null, 2)}\n`,
  );
}

export async function ensureProjectStateDir(projectDir: string): Promise<void> {
  await mkdir(projectStateDir(projectDir), { recursive: true, mode: 0o700 });
}

export interface ProjectFirstMateDirectoryOptions extends DedicatedRootOptions {
  /** Shared root writer lease held by the host process (caller retains release ownership). */
  lease?: DedicatedRootLease;
  /** Acquire and hold a dedicated root lease for the lifetime of this manager until `close()`. */
  holdLock?: boolean;
}

/**
 * Owns `<dedicatedRoot>/project/`, its `.registry.json`, and every Project's dedicated
 * FirstMateMemory directory lifecycle (allocate, verify, rename, delete, private handoffs
 * and private/unassigned archives) built directly on `sidecar/src/dedicatedDir/`.
 */
export class ProjectFirstMateDirectory {
  readonly projectsRoot: string;
  private readonly home: string;
  private registry: ProjectRegistryDocument;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly resolution: DedicatedRootResolution,
    private readonly ownedLease: DedicatedRootLease | undefined,
    private readonly externalLease: DedicatedRootLease | undefined,
    registry: ProjectRegistryDocument,
    readonly rootOptions: DedicatedRootOptions,
  ) {
    this.projectsRoot = join(resolution.root, 'project');
    this.registry = registry;
    this.home = rootOptions.home ?? homedir();
  }

  static async open(
    options: ProjectFirstMateDirectoryOptions = {},
  ): Promise<ProjectFirstMateDirectory> {
    const resolution = resolveDedicatedRoot(options);
    const rootOptions: ProjectFirstMateDirectoryOptions = { ...options };
    delete rootOptions.lease;
    delete rootOptions.holdLock;
    const ownedLease =
      options.holdLock && !options.lease ? await acquireDedicatedRootLock(resolution) : undefined;
    const projectsRoot = join(resolution.root, 'project');
    try {
      let registry = (await readProjectRegistry(projectsRoot)) ?? emptyProjectRegistry();
      const recovered = await recoverPendingRename(projectsRoot).catch(() => undefined);
      const recoveredEntry =
        recovered && Object.hasOwn(registry.entries, recovered.entityId)
          ? registry.entries[recovered.entityId]
          : undefined;
      if (recovered && recoveredEntry) {
        const lease = options.lease ?? ownedLease ?? (await acquireDedicatedRootLock(resolution));
        try {
          registry = (await readProjectRegistry(projectsRoot)) ?? registry;
          if (Object.hasOwn(registry.entries, recovered.entityId)) {
            registry.entries[recovered.entityId] = {
              ...registry.entries[recovered.entityId],
              segment: recovered.segment,
              updatedAt: Date.now(),
            };
            await writeProjectRegistry(projectsRoot, registry);
          }
        } finally {
          if (!options.lease && !ownedLease) await lease.release();
        }
      }
      return new ProjectFirstMateDirectory(
        resolution,
        ownedLease,
        options.lease,
        registry,
        rootOptions,
      );
    } catch (error) {
      await ownedLease?.release();
      throw error;
    }
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const activeLease = this.externalLease ?? this.ownedLease;
    const tempLease =
      activeLease && !activeLease.released
        ? undefined
        : await acquireDedicatedRootLock(this.resolution);
    try {
      await mkdir(this.projectsRoot, { recursive: true, mode: 0o700 });
      this.registry = (await readProjectRegistry(this.projectsRoot)) ?? emptyProjectRegistry();
      return await fn();
    } finally {
      await tempLease?.release();
    }
  }

  async refreshRegistry(): Promise<void> {
    this.registry = (await readProjectRegistry(this.projectsRoot)) ?? emptyProjectRegistry();
  }

  /** Returns the active process-held root writer lease when present and unreleased. */
  activeLease(): DedicatedRootLease | undefined {
    const lease = this.externalLease ?? this.ownedLease;
    return lease && !lease.released ? lease : undefined;
  }

  snapshotRegistry(): ProjectRegistryDocument {
    return structuredClone(this.registry);
  }

  entryOf(projectId: string): ProjectRegistryEntry | undefined {
    return Object.hasOwn(this.registry.entries, projectId)
      ? this.registry.entries[projectId]
      : undefined;
  }

  tombstoneOf(projectId: string): ProjectRegistryTombstone | undefined {
    return Object.hasOwn(this.registry.tombstones, projectId)
      ? this.registry.tombstones[projectId]
      : undefined;
  }

  projectDirOf(projectId: string): string | undefined {
    const entry = this.entryOf(projectId);
    return entry ? join(this.projectsRoot, entry.segment) : undefined;
  }

  /** Safe UI/display path (`~/.droidex/project/<segment>/FirstMateMemory.md`) without host username. */
  displayFirstMatePath(projectId: string, displayName: string): string {
    const entry = this.entryOf(projectId);
    const segment =
      entry?.segment ??
      candidateDirectoryName(displayName, projectId, {
        fallbackPrefix: 'project',
        suffixLength: 0,
        rootPath: this.projectsRoot,
      });
    return displayDedicatedPath(
      join(this.projectsRoot, segment, FIRST_MATE_MEMORY_FILE),
      this.home,
    );
  }

  private takenKeysExcluding(excludeProjectId?: string): Set<string> {
    const keys = new Set<string>();
    for (const entry of Object.values(this.registry.entries)) {
      if (entry.projectId === excludeProjectId) continue;
      keys.add(directoryCollisionKey(entry.segment));
    }
    return keys;
  }

  /**
   * Allocates a dedicated directory for `projectId` without ever taking over an existing
   * folder on disk, writes `.state/owner.json`, and persists `.registry.json`.
   */
  allocateProjectDirectory(
    projectId: string,
    displayName: string,
  ): Promise<{ segment: string; projectDir: string }> {
    return this.runSerialized(() =>
      this.withWriteLock(async () => {
        const existing = this.entryOf(projectId);
        if (existing) {
          const projectDir = join(this.projectsRoot, existing.segment);
          await this.verifyProjectDirectory(projectId, projectDir);
          await ensureProjectStateDir(projectDir);
          return { segment: existing.segment, projectDir };
        }

        const allocated = await allocateDedicatedDirectory(
          this.projectsRoot,
          displayName,
          projectId,
          {
            fallbackPrefix: 'project',
            takenKeys: this.takenKeysExcluding(projectId),
          },
        );
        try {
          await ensureProjectStateDir(allocated.fullPath);
          await writeOwnerMarker(allocated.fullPath, PROJECT_OWNER_MARKER_REL, {
            kind: 'project',
            id: projectId,
            instanceId: this.resolution.instanceId,
            channel: this.resolution.channel,
          });
          const now = Date.now();
          this.registry.entries[projectId] = {
            projectId,
            segment: allocated.segment,
            createdAt: now,
            updatedAt: now,
          };
          this.registry.tombstones = omitKey(this.registry.tombstones, projectId);
          await writeProjectRegistry(this.projectsRoot, this.registry);
          return { segment: allocated.segment, projectDir: allocated.fullPath };
        } catch (error) {
          await rm(allocated.fullPath, { recursive: true, force: true }).catch(() => undefined);
          this.registry.entries = omitKey(this.registry.entries, projectId);
          throw error;
        }
      }),
    );
  }

  /** Verifies that `projectDir` stays inside `projectsRoot` with no symlinks and belongs to `projectId`. */
  async verifyProjectDirectory(projectId: string, projectDir: string): Promise<string> {
    const real = await assertDirectoryWithinRoot(projectDir, this.projectsRoot);
    await verifyOwnerMarker(projectDir, PROJECT_OWNER_MARKER_REL, {
      kind: 'project',
      id: projectId,
      channel: this.resolution.channel,
      instanceId: this.resolution.instanceId,
    });
    return real;
  }

  /**
   * Renames `projectId`'s dedicated directory to follow `newDisplayName`, adding `--<shortId>`
   * on collision and never clobbering any existing directory on disk.
   */
  renameProjectDirectory(
    projectId: string,
    newDisplayName: string,
  ): Promise<{ oldDir: string; newDir: string; segment: string; changed: boolean } | undefined> {
    return this.runSerialized(() =>
      this.withWriteLock(async () => {
        const entry = this.entryOf(projectId);
        if (!entry) return undefined;
        const oldDir = join(this.projectsRoot, entry.segment);
        await this.verifyProjectDirectory(projectId, oldDir);

        const moved = await renameDedicatedDirectory(
          this.projectsRoot,
          entry.segment,
          newDisplayName,
          projectId,
          {
            fallbackPrefix: 'project',
            takenKeys: this.takenKeysExcluding(projectId),
          },
        );
        if (!moved.changed) {
          return { oldDir, newDir: oldDir, segment: entry.segment, changed: false };
        }

        const previous = { ...entry };
        this.registry.entries[projectId] = {
          ...entry,
          segment: moved.segment,
          updatedAt: Date.now(),
        };
        try {
          await writeProjectRegistry(this.projectsRoot, this.registry);
        } catch (error) {
          this.registry.entries[projectId] = previous;
          await renameDedicatedDirectory(
            this.projectsRoot,
            moved.segment,
            previous.segment,
            projectId,
            { fallbackPrefix: 'project' },
          ).catch(() => undefined);
          throw error;
        }
        return { oldDir, newDir: moved.fullPath, segment: moved.segment, changed: true };
      }),
    );
  }

  /**
   * Deletes ONLY the verified directory owned by `projectId` and writes a tombstone so
   * a new Project reusing the same display name never inherits old memory or gets deleted.
   */
  deleteProjectDirectory(projectId: string): Promise<void> {
    return this.runSerialized(() =>
      this.withWriteLock(async () => {
        const entry = this.entryOf(projectId);
        if (entry) {
          const projectDir = join(this.projectsRoot, entry.segment);
          let exists = false;
          try {
            await lstat(projectDir);
            exists = true;
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
              throw error;
            }
          }
          if (exists) {
            await this.verifyProjectDirectory(projectId, projectDir);
            await rm(projectDir, { recursive: true, force: true });
          }
          this.registry.entries = omitKey(this.registry.entries, projectId);
        }
        this.registry.tombstones[projectId] = {
          projectId,
          removedAt: Date.now(),
        };
        await writeProjectRegistry(this.projectsRoot, this.registry);
      }),
    );
  }

  /** Runs a write callback under the dedicated root write lock for `projectId`. */
  runUnderWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.runSerialized(() => this.withWriteLock(fn));
  }

  async readPrivateArchive(projectId: string): Promise<PrivateArchiveDocument | undefined> {
    await this.refreshRegistry();
    const projectDir = this.projectDirOf(projectId);
    if (!projectDir) return undefined;
    try {
      await this.verifyProjectDirectory(projectId, projectDir);
      const file = projectPrivateArchivePath(projectDir);
      await assertRegularFileWithin(file, projectDir);
      return privateArchiveDocumentSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async writePrivateArchive(
    projectId: string,
    displayName: string,
    entries: PrivateArchiveEntry[],
  ): Promise<void> {
    const { projectDir } = await this.allocateProjectDirectory(projectId, displayName);
    await this.runUnderWriteLock(async () => {
      await this.verifyProjectDirectory(projectId, projectDir);
      const doc: PrivateArchiveDocument = privateArchiveDocumentSchema.parse({
        version: 1,
        updatedAt: Date.now(),
        entries,
      });
      await writeFileAtomically(
        projectPrivateArchivePath(projectDir),
        `${JSON.stringify(doc, null, 2)}\n`,
      );
    });
  }

  async readUnassignedArchive(): Promise<PrivateArchiveDocument | undefined> {
    const file = unassignedArchivePath(this.projectsRoot);
    try {
      const dir = join(this.projectsRoot, UNASSIGNED_DIR);
      await assertDirectoryWithinRoot(dir, this.projectsRoot);
      await assertRegularFileWithin(file, dir);
      return privateArchiveDocumentSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async writeUnassignedArchive(entries: PrivateArchiveEntry[]): Promise<void> {
    await this.runUnderWriteLock(async () => {
      const dir = join(this.projectsRoot, UNASSIGNED_DIR);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await assertDirectoryWithinRoot(dir, this.projectsRoot);
      const doc: PrivateArchiveDocument = privateArchiveDocumentSchema.parse({
        version: 1,
        updatedAt: Date.now(),
        entries,
      });
      await writeFileAtomically(
        unassignedArchivePath(this.projectsRoot),
        `${JSON.stringify(doc, null, 2)}\n`,
      );
    });
  }

  async close(): Promise<void> {
    await this.ownedLease?.release();
  }
}
