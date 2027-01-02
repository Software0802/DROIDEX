import { lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod/v3';
import {
  acquireDedicatedRootLock,
  allocateDedicatedDirectory,
  assertDirectoryWithinRoot,
  directoryCollisionKey,
  recoverPendingRename,
  renameDedicatedDirectory,
  resolveDedicatedRoot,
  verifyOwnerMarker,
  writeOwnerMarker,
  type DedicatedRootLease,
  type DedicatedRootOptions,
  type DedicatedRootResolution,
} from '../dedicatedDir/index.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';

export const BOT_STATE_DIR = '.state';
export const BOT_SKILLS_DIR = 'skills';
export const BOT_OUTPUT_DIR = 'output';
export const BOT_WORK_DIR = 'work';
const BOT_RECORD_FILE = 'bot.json';
const BOT_OWNER_FILE = 'owner.json';
const BOT_AUTOMATIONS_FILE = 'automations.json';
const BOT_AUTOMATION_ATTACHMENTS_DIR = 'automation-attachments';
export const BOT_REGISTRY_FILE = '.registry.json';
export const BOT_OWNER_MARKER_REL = join(BOT_STATE_DIR, BOT_OWNER_FILE);

export const botStateDir = (botDir: string) => join(botDir, BOT_STATE_DIR);
export const botRecordPath = (botDir: string) => join(botDir, BOT_STATE_DIR, BOT_RECORD_FILE);
export const botAutomationsPath = (botDir: string) =>
  join(botDir, BOT_STATE_DIR, BOT_AUTOMATIONS_FILE);
export const botAutomationAttachmentsDir = (botDir: string) =>
  join(botDir, BOT_STATE_DIR, BOT_AUTOMATION_ATTACHMENTS_DIR);
export const botSkillsDir = (botDir: string) => join(botDir, BOT_SKILLS_DIR);
export const botOutputDir = (botDir: string) => join(botDir, BOT_OUTPUT_DIR);
export const botWorkDir = (botDir: string) => join(botDir, BOT_WORK_DIR);

const registryEntrySchema = z
  .object({
    botId: z.string().min(1),
    segment: z.string().min(1),
    createdAt: z.number().int().nonnegative().safe(),
    updatedAt: z.number().int().nonnegative().safe(),
  })
  .strict();

const registryTombstoneSchema = z
  .object({
    botId: z.string().min(1),
    removedAt: z.number().int().nonnegative().safe(),
    preservedOutputDir: z.string().min(1).optional(),
  })
  .strict();

const registrySchema = z
  .object({
    version: z.literal(1),
    firstBotId: z.string(),
    entries: z.record(registryEntrySchema),
    tombstones: z.record(registryTombstoneSchema).default({}),
  })
  .strict();

export type BotRegistryEntry = z.infer<typeof registryEntrySchema>;
export type BotRegistryTombstone = z.infer<typeof registryTombstoneSchema>;
export type BotRegistryDocument = z.infer<typeof registrySchema>;

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

export function emptyBotRegistry(): BotRegistryDocument {
  return { version: 1, firstBotId: '', entries: {}, tombstones: {} };
}

export function botRegistryPath(botsRoot: string): string {
  return join(botsRoot, BOT_REGISTRY_FILE);
}

export async function readBotRegistry(botsRoot: string): Promise<BotRegistryDocument | undefined> {
  try {
    const raw = await readFile(botRegistryPath(botsRoot), 'utf8');
    return registrySchema.parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function writeBotRegistry(
  botsRoot: string,
  registry: BotRegistryDocument,
): Promise<void> {
  const validated = registrySchema.parse(registry);
  await mkdir(botsRoot, { recursive: true, mode: 0o700 });
  await writeFileAtomically(botRegistryPath(botsRoot), `${JSON.stringify(validated, null, 2)}\n`);
}

/** Ensures the standard subdirectories of a Bot's dedicated folder exist. */
export async function ensureBotSubdirs(botDir: string): Promise<void> {
  await Promise.all([
    mkdir(botStateDir(botDir), { recursive: true, mode: 0o700 }),
    mkdir(botSkillsDir(botDir), { recursive: true, mode: 0o700 }),
    mkdir(botOutputDir(botDir), { recursive: true, mode: 0o700 }),
  ]);
}

async function hasAnyFiles(dirPath: string): Promise<boolean> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() || entry.isSymbolicLink()) return true;
      if (entry.isDirectory() && (await hasAnyFiles(join(dirPath, entry.name)))) return true;
    }
    return false;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Owns `<dedicatedRoot>/bot/`, its `.registry.json`, its exclusive writer lease,
 * and every Bot's lifecycle directory operations (allocate, verify, rename, delete).
 */
export class BotDirectoryManager {
  readonly botsRoot: string;
  private registry: BotRegistryDocument;

  private constructor(
    readonly resolution: DedicatedRootResolution,
    private readonly lease: DedicatedRootLease | undefined,
    registry: BotRegistryDocument,
  ) {
    this.botsRoot = join(resolution.root, 'bot');
    this.registry = registry;
  }

  static async open(
    options: DedicatedRootOptions & { lease?: DedicatedRootLease; skipLock?: boolean } = {},
  ): Promise<BotDirectoryManager> {
    const resolution = resolveDedicatedRoot(options);
    const lease = options.skipLock
      ? options.lease
      : (options.lease ?? (await acquireDedicatedRootLock(resolution)));
    const botsRoot = join(resolution.root, 'bot');
    await mkdir(botsRoot, { recursive: true, mode: 0o700 });
    const recovered = await recoverPendingRename(botsRoot);
    const registry = (await readBotRegistry(botsRoot)) ?? emptyBotRegistry();
    const recoveredEntry =
      recovered && Object.hasOwn(registry.entries, recovered.entityId)
        ? registry.entries[recovered.entityId]
        : undefined;
    if (recovered && recoveredEntry) {
      registry.entries[recovered.entityId] = {
        ...recoveredEntry,
        segment: recovered.segment,
        updatedAt: Date.now(),
      };
      await writeBotRegistry(botsRoot, registry);
    }
    return new BotDirectoryManager(resolution, lease, registry);
  }

  get firstBotId(): string {
    return this.registry.firstBotId;
  }

  snapshotRegistry(): BotRegistryDocument {
    return structuredClone(this.registry);
  }

  entries(): BotRegistryEntry[] {
    return Object.values(this.registry.entries).sort((a, b) => a.createdAt - b.createdAt);
  }

  entryOf(botId: string): BotRegistryEntry | undefined {
    return Object.hasOwn(this.registry.entries, botId) ? this.registry.entries[botId] : undefined;
  }

  botDirOf(botId: string): string | undefined {
    const entry = this.entryOf(botId);
    return entry ? join(this.botsRoot, entry.segment) : undefined;
  }

  shards(): { botId: string; dir: string }[] {
    return this.entries().map((entry) => ({
      botId: entry.botId,
      dir: join(this.botsRoot, entry.segment),
    }));
  }

  tombstoneOf(botId: string): BotRegistryTombstone | undefined {
    return this.registry.tombstones[botId];
  }

  private takenKeysExcluding(excludeBotId?: string): Set<string> {
    const keys = new Set<string>();
    for (const entry of Object.values(this.registry.entries)) {
      if (entry.botId === excludeBotId) continue;
      keys.add(directoryCollisionKey(entry.segment));
    }
    return keys;
  }

  /**
   * Allocates a brand-new dedicated folder for `botId` without ever taking over an
   * existing folder on disk, writes its ownership marker, and updates `.registry.json`.
   */
  async allocateBotDirectory(
    botId: string,
    displayName: string,
    isFirst: boolean,
  ): Promise<{ segment: string; botDir: string }> {
    const existing = this.entryOf(botId);
    if (existing) {
      const botDir = join(this.botsRoot, existing.segment);
      await this.verifyBotDirectory(botId, botDir);
      await ensureBotSubdirs(botDir);
      return { segment: existing.segment, botDir };
    }

    const allocated = await allocateDedicatedDirectory(this.botsRoot, displayName, botId, {
      fallbackPrefix: 'bot',
      takenKeys: this.takenKeysExcluding(botId),
    });
    try {
      await ensureBotSubdirs(allocated.fullPath);
      await writeOwnerMarker(allocated.fullPath, BOT_OWNER_MARKER_REL, {
        kind: 'bot',
        id: botId,
        instanceId: this.resolution.instanceId,
        channel: this.resolution.channel,
      });
      const now = Date.now();
      this.registry.entries[botId] = {
        botId,
        segment: allocated.segment,
        createdAt: now,
        updatedAt: now,
      };
      if (isFirst || !this.registry.firstBotId) {
        this.registry.firstBotId = botId;
      }
      this.registry.tombstones = omitKey(this.registry.tombstones, botId);
      await writeBotRegistry(this.botsRoot, this.registry);
      return { segment: allocated.segment, botDir: allocated.fullPath };
    } catch (error) {
      await rm(allocated.fullPath, { recursive: true, force: true }).catch(() => undefined);
      this.registry.entries = omitKey(this.registry.entries, botId);
      throw error;
    }
  }

  /** Verifies that `botDir` stays inside `botsRoot` without symlinks and belongs to `botId`. */
  async verifyBotDirectory(botId: string, botDir: string): Promise<string> {
    const real = await assertDirectoryWithinRoot(botDir, this.botsRoot);
    await verifyOwnerMarker(botDir, BOT_OWNER_MARKER_REL, {
      kind: 'bot',
      id: botId,
      channel: this.resolution.channel,
    });
    return real;
  }

  /**
   * Renames `botId`'s folder to follow `newDisplayName`, adding `--<shortId>` on any
   * collision and never taking over an existing directory on disk.
   */
  async renameBotDirectory(
    botId: string,
    newDisplayName: string,
  ): Promise<{ oldDir: string; newDir: string; segment: string; changed: boolean }> {
    const entry = this.entryOf(botId);
    if (!entry) {
      throw new Error(`Bot ${botId} is not registered in ${this.botsRoot}.`);
    }
    const oldDir = join(this.botsRoot, entry.segment);
    await this.verifyBotDirectory(botId, oldDir);

    const moved = await renameDedicatedDirectory(
      this.botsRoot,
      entry.segment,
      newDisplayName,
      botId,
      {
        fallbackPrefix: 'bot',
        takenKeys: this.takenKeysExcluding(botId),
      },
    );
    if (!moved.changed) {
      return { oldDir, newDir: oldDir, segment: entry.segment, changed: false };
    }

    const previous = { ...entry };
    this.registry.entries[botId] = {
      ...entry,
      segment: moved.segment,
      updatedAt: Date.now(),
    };
    try {
      await writeBotRegistry(this.botsRoot, this.registry);
    } catch (error) {
      // Revert physical rename if registry update failed.
      this.registry.entries[botId] = previous;
      await renameDedicatedDirectory(this.botsRoot, moved.segment, previous.segment, botId, {
        fallbackPrefix: 'bot',
      }).catch(() => undefined);
      throw error;
    }
    return { oldDir, newDir: moved.fullPath, segment: moved.segment, changed: true };
  }

  /**
   * Deletes a removed Bot's private state (memory, reminders, automations, attachments)
   * and private skills while preserving any delivered files inside `output/`.
   */
  async deleteBotDirectory(botId: string): Promise<{ preservedOutputDir?: string }> {
    const entry = this.entryOf(botId);
    let preservedOutputDir: string | undefined;

    if (entry) {
      const botDir = join(this.botsRoot, entry.segment);
      let exists = false;
      try {
        await lstat(botDir);
        exists = true;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }

      if (exists) {
        await this.verifyBotDirectory(botId, botDir);
        // 1. Delete private state (.state/bot.json, .state/automations.json, attachments, owner.json)
        await rm(botStateDir(botDir), { recursive: true, force: true });
        // 2. Delete private skills
        await rm(botSkillsDir(botDir), { recursive: true, force: true });
        // 3. Preserve delivered files in output/; clean up empty directories only.
        const output = botOutputDir(botDir);
        const outputHasFiles = await hasAnyFiles(output);
        if (outputHasFiles) {
          preservedOutputDir = output;
        } else {
          await rm(output, { recursive: true, force: true }).catch(() => undefined);
        }
        const work = botWorkDir(botDir);
        if (!(await hasAnyFiles(work))) {
          await rm(work, { recursive: true, force: true }).catch(() => undefined);
        }
        // Remove the Bot directory itself ONLY if nothing remains (no delivered output or user files).
        const remaining = await readdir(botDir).catch(() => []);
        if (remaining.length === 0) {
          await rm(botDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
      this.registry.entries = omitKey(this.registry.entries, botId);
    }

    this.registry.tombstones[botId] = {
      botId,
      removedAt: Date.now(),
      ...(preservedOutputDir ? { preservedOutputDir } : {}),
    };
    await writeBotRegistry(this.botsRoot, this.registry);
    return { ...(preservedOutputDir ? { preservedOutputDir } : {}) };
  }

  async close(): Promise<void> {
    await this.lease?.release();
  }
}
