import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  botAutomationAttachmentsDir,
  botAutomationsPath,
  botStateDir,
} from '../bot/botDirectory.js';
import { errMsg } from '../errors.js';
import { canonicalPath, movedPath, pathWithin } from '../filesystemPaths.js';
import { PERMISSION_SEMANTICS_REVISION } from '../permissionSemantics.js';
import { AutomationAttachments } from './automationAttachments.js';
import { AutomationStoreFile, emptyAutomationStore } from './automationStore.js';
import { automationStoreVersion, parseAutomationStore } from './automationStoreParsing.js';
import type { AutomationStore } from './types.js';

export interface BotAutomationShard {
  botId: string;
  dir: string;
}

export interface ShardReadError {
  botId: string;
  path: string;
  error: string;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function isEmptyStore(store: AutomationStore): boolean {
  return (
    store.automations.length === 0 &&
    store.runs.length === 0 &&
    store.proposals.length === 0 &&
    Object.keys(store.sessionOrigins).length === 0
  );
}

/**
 * Coordinates the global `<profile>/automations.json` store and each Bot's dedicated
 * `<botDir>/.state/automations.json` + `<botDir>/.state/automation-attachments/` shard
 * so every automation has ONE canonical owner and can never be double-scheduled.
 */
export class ShardedAutomationStore {
  private readonly globalFile: AutomationStoreFile;
  private readonly globalAttachments: AutomationAttachments;
  private readonly shards = new Map<
    string,
    {
      botId: string;
      dir: string;
      filePath: string;
      file: AutomationStoreFile;
      attachments: AutomationAttachments;
    }
  >();
  private readonly lastWrittenDigest = new Map<string, string>();
  readonly shardErrors = new Map<string, ShardReadError>();

  constructor(
    private readonly dataDir: string,
    initialShards: readonly BotAutomationShard[] = [],
  ) {
    this.globalFile = new AutomationStoreFile(join(dataDir, 'automations.json'));
    this.globalAttachments = new AutomationAttachments(dataDir);
    for (const shard of initialShards) this.registerShard(shard.botId, shard.dir);
  }

  registerShard(botId: string, dir: string): void {
    const filePath = botAutomationsPath(dir);
    this.shards.set(botId, {
      botId,
      dir,
      filePath,
      file: new AutomationStoreFile(filePath),
      attachments: new AutomationAttachments(this.dataDir, botAutomationAttachmentsDir(dir)),
    });
  }

  unregisterShard(botId: string): void {
    const existing = this.shards.get(botId);
    if (existing) this.lastWrittenDigest.delete(existing.filePath);
    this.shards.delete(botId);
    this.shardErrors.delete(botId);
  }

  hasShard(botId: string): boolean {
    return this.shards.has(botId);
  }

  attachmentsFor(botId?: string): AutomationAttachments {
    if (botId) {
      const shard = this.shards.get(botId);
      if (shard) return shard.attachments;
    }
    return this.globalAttachments;
  }

  retainAll(files: readonly string[]): () => void {
    const releases = [
      this.globalAttachments.retain(files),
      ...[...this.shards.values()].map((shard) => shard.attachments.retain(files)),
    ];
    return () => {
      for (const release of releases) release();
    };
  }

  /**
   * Moves a Bot's shard metadata when its dedicated folder is renamed (`fromDir` -> `toDir`)
   * and rewrites `workspaceCwd` and `files` paths pointing inside `fromDir`.
   */
  relocateShard(botId: string, fromDir: string, toDir: string, store: AutomationStore): void {
    const oldShard = this.shards.get(botId);
    if (oldShard) this.lastWrittenDigest.delete(oldShard.filePath);
    this.registerShard(botId, toDir);

    const rewrite = (target: string) => movedPath(target, fromDir, toDir);
    const rewriteFiles = (files: string[]) => files.map(rewrite);

    for (const automation of store.automations) {
      if (automation.botId !== botId) continue;
      if (automation.workspaceCwd !== null)
        automation.workspaceCwd = rewrite(automation.workspaceCwd);
      automation.files = rewriteFiles(automation.files);
    }
    for (const run of store.runs) {
      if (run.automation.botId !== botId) continue;
      if (run.automation.workspaceCwd !== null) {
        run.automation.workspaceCwd = rewrite(run.automation.workspaceCwd);
      }
      run.automation.files = rewriteFiles(run.automation.files);
      if (run.resolvedCwd !== null) run.resolvedCwd = rewrite(run.resolvedCwd);
    }
    for (const proposal of store.proposals) {
      if (
        proposal.draft.workspaceCwd !== null &&
        pathWithin(canonicalPath(fromDir), canonicalPath(proposal.draft.workspaceCwd))
      ) {
        proposal.draft.workspaceCwd = rewrite(proposal.draft.workspaceCwd);
      }
      proposal.draft.files = rewriteFiles(proposal.draft.files);
    }
  }

  /**
   * Reads global + all Bot shards into one aggregated in-memory view, enforcing:
   * - No automation ID is ever loaded twice (prevents dual-scheduling).
   * - A corrupt or foreign-owned Bot shard is quarantined without breaking global or other Bots.
   */
  async readAll(now: number): Promise<AutomationStore> {
    const combined = emptyAutomationStore();
    const seenAutomationIds = new Set<string>();
    const seenRunIds = new Set<string>();
    const seenProposalIds = new Set<string>();

    // Read Bot shards first so an owned Bot shard is authoritative over any stale global copy.
    for (const shard of this.shards.values()) {
      const loaded = await this.readShardSafe(shard.botId, shard.filePath, now);
      if (!loaded) continue;
      this.mergeInto(combined, loaded, seenAutomationIds, seenRunIds, seenProposalIds);
    }

    const globalPath = join(this.dataDir, 'automations.json');
    const globalStore = await this.globalFile.read(now);
    await this.recordDigestIfPresent(globalPath);
    // Filter out any stale automation belonging to a registered Bot shard so dual-scheduling is impossible.
    const filteredGlobal: AutomationStore = {
      ...globalStore,
      automations: globalStore.automations.filter(
        (automation) =>
          !seenAutomationIds.has(automation.id) &&
          (!automation.botId || !this.shards.has(automation.botId)),
      ),
      runs: globalStore.runs.filter(
        (run) =>
          !seenRunIds.has(run.id) &&
          (!run.automation.botId || !this.shards.has(run.automation.botId)),
      ),
      proposals: globalStore.proposals.filter((proposal) => !seenProposalIds.has(proposal.id)),
      sessionOrigins: Object.fromEntries(
        Object.entries(globalStore.sessionOrigins).filter(
          ([sessionId, origin]) =>
            origin &&
            !(sessionId in combined.sessionOrigins) &&
            (!origin.botId || !this.shards.has(origin.botId)),
        ),
      ),
    };
    this.mergeInto(combined, filteredGlobal, seenAutomationIds, seenRunIds, seenProposalIds);
    combined.version = automationStoreVersion(combined);
    return combined;
  }

  private async readShardSafe(
    botId: string,
    filePath: string,
    now: number,
  ): Promise<AutomationStore | undefined> {
    let text: string;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      this.shardErrors.set(botId, { botId, path: filePath, error: errMsg(error) });
      return undefined;
    }
    try {
      const parsed = parseAutomationStore(JSON.parse(text), now);
      // Verify every automation in this Bot's shard belongs to this Bot.
      for (const automation of parsed.automations) {
        if (automation.botId !== botId) {
          throw new Error(
            `Automation ${automation.id} in ${filePath} belongs to ${automation.botId ?? 'global'}, not ${botId}.`,
          );
        }
      }
      this.lastWrittenDigest.set(filePath, sha256(text));
      this.shardErrors.delete(botId);
      return parsed;
    } catch (error) {
      const quarantinePath = `${filePath}.unreadable-${String(now)}`;
      await rename(filePath, quarantinePath).catch(() => undefined);
      const message = `Quarantined unreadable Bot automations shard to ${quarantinePath}: ${errMsg(error)}`;
      console.error(message);
      this.shardErrors.set(botId, { botId, path: filePath, error: message });
      return undefined;
    }
  }

  private mergeInto(
    target: AutomationStore,
    source: AutomationStore,
    seenAutomationIds: Set<string>,
    seenRunIds: Set<string>,
    seenProposalIds: Set<string>,
  ): void {
    for (const automation of source.automations) {
      if (seenAutomationIds.has(automation.id)) continue;
      seenAutomationIds.add(automation.id);
      target.automations.push(automation);
    }
    for (const run of source.runs) {
      if (seenRunIds.has(run.id)) continue;
      seenRunIds.add(run.id);
      target.runs.push(run);
    }
    for (const proposal of source.proposals) {
      if (seenProposalIds.has(proposal.id)) continue;
      seenProposalIds.add(proposal.id);
      target.proposals.push(proposal);
    }
    for (const [sessionId, origin] of Object.entries(source.sessionOrigins)) {
      if (!origin || sessionId in target.sessionOrigins) continue;
      target.sessionOrigins[sessionId] = origin;
    }
  }

  /** Partitions `store` by owner and writes each canonical shard atomically. */
  async writeAll(store: AutomationStore): Promise<void> {
    const partitions = partitionAutomationStore(store, this.shards.keys());
    const writes: Promise<void>[] = [];

    const globalPayload = `${JSON.stringify(partitions.global)}\n`;
    const globalPath = join(this.dataDir, 'automations.json');
    if (
      this.lastWrittenDigest.get(globalPath) !== sha256(globalPayload) ||
      (!isEmptyStore(partitions.global) && !existsSync(globalPath))
    ) {
      writes.push(
        this.globalFile.write(partitions.global).then(() => {
          this.lastWrittenDigest.set(globalPath, sha256(globalPayload));
        }),
      );
    }

    for (const [botId, shard] of this.shards) {
      const part = partitions.byBot.get(botId) ?? emptyAutomationStore();
      if (isEmptyStore(part) && !existsSync(shard.filePath)) continue;
      const payload = `${JSON.stringify(part)}\n`;
      if (this.lastWrittenDigest.get(shard.filePath) === sha256(payload)) continue;
      writes.push(
        (async () => {
          await mkdir(botStateDir(shard.dir), { recursive: true, mode: 0o700 });
          await shard.file.write(part);
          this.lastWrittenDigest.set(shard.filePath, sha256(payload));
        })(),
      );
    }

    await Promise.all(writes);
  }

  async collectAttachments(store: AutomationStore): Promise<void> {
    const partitions = partitionAutomationStore(store, this.shards.keys());
    await this.globalAttachments.collect(partitions.global);
    for (const [botId, shard] of this.shards) {
      const part = partitions.byBot.get(botId);
      if (!part) continue;
      if (isEmptyStore(part) && !existsSync(botAutomationAttachmentsDir(shard.dir))) {
        continue;
      }
      await shard.attachments.collect(part);
    }
  }

  async flush(): Promise<void> {
    await Promise.all([
      this.globalFile.flush(),
      ...[...this.shards.values()].map((shard) => shard.file.flush()),
    ]);
  }

  private async recordDigestIfPresent(filePath: string): Promise<void> {
    try {
      const text = await readFile(filePath, 'utf8');
      this.lastWrittenDigest.set(filePath, sha256(text));
    } catch {
      // Missing file has no digest yet.
    }
  }
}

/**
 * Splits an aggregated `AutomationStore` into one global store (non-Bot or unregistered)
 * and one per registered `botId`. Pure helper also reused by migration & downgrade!
 */
export function partitionAutomationStore(
  store: AutomationStore,
  botIds: Iterable<string>,
): { global: AutomationStore; byBot: Map<string, AutomationStore> } {
  const known = new Set(botIds);
  const byBot = new Map<string, AutomationStore>();
  for (const botId of known) byBot.set(botId, emptyAutomationStore());
  const global = emptyAutomationStore();

  const ownerByAutomationId = new Map<string, string>();
  const targetFor = (botId: string | undefined): AutomationStore =>
    botId && known.has(botId) ? (byBot.get(botId) ?? global) : global;

  for (const automation of store.automations) {
    const owner = automation.botId && known.has(automation.botId) ? automation.botId : undefined;
    if (owner) ownerByAutomationId.set(automation.id, owner);
    targetFor(owner).automations.push(automation);
  }
  for (const run of store.runs) {
    const owner =
      (run.automation.botId && known.has(run.automation.botId)
        ? run.automation.botId
        : undefined) ?? ownerByAutomationId.get(run.automationId);
    targetFor(owner).runs.push(run);
  }
  for (const proposal of store.proposals) {
    const owner = proposal.automationId
      ? ownerByAutomationId.get(proposal.automationId)
      : undefined;
    targetFor(owner).proposals.push(proposal);
  }
  for (const [sessionId, origin] of Object.entries(store.sessionOrigins)) {
    if (!origin) continue;
    const owner =
      (origin.botId && known.has(origin.botId) ? origin.botId : undefined) ??
      ownerByAutomationId.get(origin.automationId);
    targetFor(owner).sessionOrigins[sessionId] = origin;
  }

  global.version = automationStoreVersion(global);
  global.permissionSemanticsRevision = PERMISSION_SEMANTICS_REVISION;
  for (const part of byBot.values()) {
    part.version = automationStoreVersion(part);
    part.permissionSemanticsRevision = PERMISSION_SEMANTICS_REVISION;
  }
  return { global, byBot };
}

/** Copies attachments referenced by `store` from `fromDir` into `toDir` and rewrites their paths. */
export async function copyStoreAttachments(
  store: AutomationStore,
  fromAttachmentsDir: string,
  toAttachmentsDir: string,
): Promise<{ copied: { from: string; to: string }[] }> {
  const copied: { from: string; to: string }[] = [];
  const canonicalFrom = canonicalPath(fromAttachmentsDir);
  const mapPath = async (file: string): Promise<string> => {
    const canonicalFile = canonicalPath(file);
    if (!pathWithin(canonicalFrom, canonicalFile)) return file;
    const dest = join(toAttachmentsDir, basename(canonicalFile));
    if (!existsSync(dest)) {
      await mkdir(toAttachmentsDir, { recursive: true, mode: 0o700 });
      await copyFile(canonicalFile, dest);
    }
    copied.push({ from: canonicalFile, to: dest });
    return dest;
  };

  for (const automation of store.automations) {
    automation.files = await Promise.all(automation.files.map(mapPath));
  }
  for (const run of store.runs) {
    run.automation.files = await Promise.all(run.automation.files.map(mapPath));
  }
  for (const proposal of store.proposals) {
    proposal.draft.files = await Promise.all(proposal.draft.files.map(mapPath));
  }
  return { copied };
}
