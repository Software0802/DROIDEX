import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import {
  copyStoreAttachments,
  partitionAutomationStore,
} from '../automations/shardedAutomationStore.js';
import { emptyAutomationStore } from '../automations/automationStore.js';
import {
  automationStoreVersion,
  parseAutomationStore,
} from '../automations/automationStoreParsing.js';
import type { AutomationStore } from '../automations/types.js';
import {
  acquireDedicatedRootLock,
  candidateDirectoryName,
  directoryCollisionKey,
  resolveDedicatedRoot,
  StagedMigrator,
  verifyOwnerMarker,
  writeOwnerMarker,
  type DedicatedRootLease,
  type DedicatedRootOptions,
  type DedicatedRootResolution,
  type MigrationHooks,
  type MigrationRunOptions,
  type MigrationRunResult,
  type StagedMigrationDriver,
} from '../dedicatedDir/index.js';
import { canonicalPath, movedPath, pathWithin } from '../filesystemPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import {
  BOT_OUTPUT_DIR,
  BOT_OWNER_MARKER_REL,
  BOT_REGISTRY_FILE,
  BOT_SKILLS_DIR,
  BOT_STATE_DIR,
  BOT_WORK_DIR,
  botAutomationAttachmentsDir,
  botAutomationsPath,
  botOutputDir,
  botRecordPath,
  botRegistryPath,
  botSkillsDir,
  botWorkDir,
  emptyBotRegistry,
  ensureBotSubdirs,
  readBotRegistry,
  writeBotRegistry,
  type BotRegistryDocument,
} from './botDirectory.js';
import {
  botName,
  BotStore,
  botStoreDirectory,
  FIRST_BOT_FILE,
  type BotRecord,
} from './botStore.js';

const LEGACY_BOT_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/;
const SHORT_ID_LENGTHS = [8, 12, 16, 20, 24, 32] as const;

interface LegacyBotPlanItem {
  botId: string;
  isFirst: boolean;
  displayName: string;
  legacyFileName: string;
  legacyFilePath: string;
  legacyHomeDir?: string;
  /** Whether legacyHomeDir is inside `<userDataDir>/bot/home` and safe to retire. */
  legacyHomeOwned: boolean;
  targetSegment: string;
  targetDir: string;
  createdAt: number;
}

export interface BotMigrationPlan {
  version: 1;
  historyDir: string;
  userDataDir: string;
  dedicatedRoot: string;
  botsRoot: string;
  channel: DedicatedRootResolution['channel'];
  instanceId: string;
  firstBotId: string;
  bots: LegacyBotPlanItem[];
  hasGlobalAutomations: boolean;
  globalAutomationsPath: string;
  globalAttachmentsDir: string;
  totalSourceAutomations: number;
}

interface BackupManifest {
  version: 1;
  files: { relPath: string; sha256: string }[];
}

export interface BotMigrationOptions extends DedicatedRootOptions, MigrationRunOptions {
  historyDirectory: string;
  userDataDirectory: string;
  /** Optional pre-acquired writer lease to reuse (caller retains release responsibility). */
  lease?: DedicatedRootLease;
}

export interface BotDowngradeOptions extends DedicatedRootOptions {
  historyDirectory: string;
  userDataDirectory: string;
  lease?: DedicatedRootLease;
  hooks?: MigrationHooks;
}

export interface BotDowngradeResult {
  exportedBots: number;
  exportedAutomations: number;
  snapshotDir: string;
}

async function fileSha256(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash('sha256').update(bytes).digest('hex');
}

async function copyDirRecursive(
  src: string,
  dest: string,
  skip?: (relPath: string, name: string) => boolean,
  baseSrc = src,
): Promise<string[]> {
  const copied: string[] = [];
  if (!existsSync(src)) return copied;
  await mkdir(dest, { recursive: true, mode: 0o700 });
  const entries = await readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(src, entry.name);
    const rel = relative(baseSrc, srcPath);
    if (skip?.(rel, entry.name)) continue;
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) continue; // Never copy dangling/escaping symlinks across boundaries.
    const destPath = join(dest, entry.name);
    if (st.isDirectory()) {
      copied.push(...(await copyDirRecursive(srcPath, destPath, skip, baseSrc)));
    } else if (st.isFile()) {
      await mkdir(dirname(destPath), { recursive: true, mode: 0o700 });
      await copyFile(srcPath, destPath);
      copied.push(rel);
    }
  }
  return copied;
}

async function listRegularFilesRecursive(root: string, base = root): Promise<string[]> {
  const results: string[] = [];
  if (!existsSync(root)) return results;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(root, entry.name);
    const st = await lstat(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      results.push(...(await listRegularFilesRecursive(full, base)));
    } else if (st.isFile()) {
      results.push(relative(base, full));
    }
  }
  return results;
}

function chooseUniqueSegment(
  displayName: string,
  botId: string,
  botsRoot: string,
  occupied: Set<string>,
): string {
  const attempts: { suffixLength: number; collisionCounter?: number }[] = [
    { suffixLength: 0 },
    ...SHORT_ID_LENGTHS.map((suffixLength) => ({ suffixLength })),
  ];
  for (let counter = 2; counter <= 100; counter += 1) {
    attempts.push({ suffixLength: 8, collisionCounter: counter });
  }
  for (const attempt of attempts) {
    const segment = candidateDirectoryName(displayName, botId, {
      fallbackPrefix: 'bot',
      suffixLength: attempt.suffixLength,
      collisionCounter: attempt.collisionCounter,
      rootPath: botsRoot,
    });
    const key = directoryCollisionKey(segment);
    if (occupied.has(key)) continue;
    occupied.add(key);
    return segment;
  }
  throw new Error(`Could not allocate migration folder for Bot ${botId}.`);
}

function hasGitMetadata(dir: string): boolean {
  return existsSync(join(dir, '.git'));
}

/**
 * Rewrites a BotRecord's paths from `legacyHomeDir` into `targetDir` (with registered
 * local outputs mapped into `<targetDir>/output/` and private skills into `<targetDir>/skills/`).
 */
function rewriteMigratedBotRecord(
  record: BotRecord,
  item: LegacyBotPlanItem,
  outputRewrites: ReadonlyMap<string, string>,
  skillRewrites: ReadonlyMap<string, string>,
): BotRecord {
  const next = structuredClone(record);
  // Only rewrite paths beneath `legacyHomeDir` when it was a DROIDEX-owned home folder;
  // never rewrite unrelated workspaces that happen to sit under a non-owned folder like `/tmp`.
  const oldHome = item.legacyHomeOwned ? item.legacyHomeDir : undefined;
  next.homeFolder = item.targetDir;

  const move = (p: string): string => {
    const exactOutput = outputRewrites.get(canonicalPath(p));
    if (exactOutput) return exactOutput;
    const exactSkill = skillRewrites.get(canonicalPath(p));
    if (exactSkill) return exactSkill;
    return oldHome ? movedPath(p, oldHome, item.targetDir) : p;
  };

  if (oldHome) {
    next.delegation.workspaces = next.delegation.workspaces.map(move);
    next.removedWorkspaces = next.removedWorkspaces.map(move);
    for (const intent of next.intents) {
      if (!intent.child) continue;
      intent.child.workspaceGrant = move(intent.child.workspaceGrant);
      intent.child.workspace.root = move(intent.child.workspace.root);
      intent.child.workspace.cwd = move(intent.child.workspace.cwd);
    }
  }
  if (next.skills) {
    next.skills = next.skills.map((skill) => ({
      ...skill,
      path: move(skill.path),
    }));
  }
  for (const output of next.outputs) {
    if (output.ref.kind === 'workspace') {
      output.ref.path = move(output.ref.path);
    }
  }
  for (const commitment of next.commitments) {
    for (const ref of commitment.outputs) {
      if (ref.kind === 'workspace') {
        ref.path = move(ref.path);
      }
    }
  }
  return next;
}

function createBotMigrationDriver(
  resolution: DedicatedRootResolution,
  historyDir: string,
  userDataDir: string,
): StagedMigrationDriver<BotMigrationPlan> {
  const botsRoot = join(resolution.root, 'bot');
  const legacyStoreDir = botStoreDirectory(historyDir);
  const legacyHomesRoot = join(userDataDir, 'bot', 'home');
  const globalAutomationsPath = join(userDataDir, 'automations.json');
  const globalAttachmentsDir = join(userDataDir, 'automation-attachments');

  return {
    namespace: 'bot',

    async preflight() {
      let legacyFiles: string[] = [];
      try {
        legacyFiles = (await readdir(legacyStoreDir)).filter(
          (name) => name === FIRST_BOT_FILE || LEGACY_BOT_FILE.test(name),
        );
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }

      if (legacyFiles.length === 0) {
        return { needed: false };
      }

      const existingRegistry = await readBotRegistry(botsRoot);
      const occupied = new Set<string>();
      if (existsSync(botsRoot)) {
        for (const entry of await readdir(botsRoot)) {
          if (entry === BOT_REGISTRY_FILE) continue;
          occupied.add(directoryCollisionKey(entry));
        }
      }
      if (existingRegistry) {
        for (const entry of Object.values(existingRegistry.entries)) {
          occupied.add(directoryCollisionKey(entry.segment));
        }
      }

      // First Bot first, then remaining Bots ordered stably by filename.
      const orderedFiles = [
        ...(legacyFiles.includes(FIRST_BOT_FILE) ? [FIRST_BOT_FILE] : []),
        ...legacyFiles.filter((f) => f !== FIRST_BOT_FILE).sort(),
      ];

      const seenBotIds = new Set<string>();
      const seenHomes = new Set<string>();
      const items: LegacyBotPlanItem[] = [];
      let firstBotId = existingRegistry?.firstBotId ?? '';

      for (const fileName of orderedFiles) {
        const store = new BotStore(historyDir, fileName);
        const record = await store.load();
        if (!record) continue;
        const namedId = LEGACY_BOT_FILE.exec(fileName)?.[1];
        if (namedId && namedId !== record.botId) {
          throw new Error(`Legacy Bot file ${fileName} contains mismatched botId ${record.botId}.`);
        }
        if (seenBotIds.has(record.botId)) {
          throw new Error(`Duplicate legacy Bot ID ${record.botId} detected in ${legacyStoreDir}.`);
        }
        seenBotIds.add(record.botId);
        // Skip a Bot already registered in dedicated root if a partial legacy file somehow remained.
        if (existingRegistry?.entries[record.botId]) continue;

        const isFirst = fileName === FIRST_BOT_FILE;
        if (isFirst) firstBotId = record.botId;

        const legacyHomeDir = record.homeFolder;
        const canonicalHome = legacyHomeDir ? canonicalPath(legacyHomeDir) : undefined;
        if (legacyHomeDir && canonicalHome && seenHomes.has(canonicalHome)) {
          throw new Error(
            `Multiple legacy Bots share the same home folder ${legacyHomeDir}; refusing automatic migration.`,
          );
        }
        if (canonicalHome) seenHomes.add(canonicalHome);

        const legacyHomeOwned =
          legacyHomeDir !== undefined &&
          canonicalHome !== undefined &&
          pathWithin(canonicalPath(legacyHomesRoot), canonicalHome) &&
          canonicalHome !== canonicalPath(legacyHomesRoot) &&
          !hasGitMetadata(legacyHomeDir);

        const display = botName(record);
        const segment = chooseUniqueSegment(display, record.botId, botsRoot, occupied);
        items.push({
          botId: record.botId,
          isFirst,
          displayName: display,
          legacyFileName: fileName,
          legacyFilePath: store.path,
          ...(legacyHomeDir ? { legacyHomeDir } : {}),
          legacyHomeOwned,
          targetSegment: segment,
          targetDir: join(botsRoot, segment),
          createdAt: record.createdAt ?? Date.now(),
        });
      }

      if (items.length === 0) {
        return { needed: false };
      }

      const hasGlobalAutomations = existsSync(globalAutomationsPath);
      let totalSourceAutomations = 0;
      if (hasGlobalAutomations) {
        const parsed = parseAutomationStore(
          JSON.parse(await readFile(globalAutomationsPath, 'utf8')),
          Date.now(),
        );
        totalSourceAutomations = parsed.automations.length;
      }

      return {
        needed: true,
        plan: {
          version: 1,
          historyDir,
          userDataDir,
          dedicatedRoot: resolution.root,
          botsRoot,
          channel: resolution.channel,
          instanceId: resolution.instanceId,
          firstBotId: firstBotId || items[0].botId,
          bots: items,
          hasGlobalAutomations,
          globalAutomationsPath,
          globalAttachmentsDir,
          totalSourceAutomations,
        },
      };
    },

    async backup(plan, backupDir) {
      const files: { relPath: string; sha256: string }[] = [];
      const recordBackupFile = async (src: string, relDest: string) => {
        const dest = join(backupDir, relDest);
        await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
        await copyFile(src, dest);
        files.push({ relPath: relDest, sha256: await fileSha256(dest) });
      };

      for (const item of plan.bots) {
        await recordBackupFile(item.legacyFilePath, join('legacy-bots', item.legacyFileName));
        if (item.legacyHomeDir && item.legacyHomeOwned && existsSync(item.legacyHomeDir)) {
          const homeRelRoot = join('legacy-homes', item.botId);
          const copied = await copyDirRecursive(
            item.legacyHomeDir,
            join(backupDir, homeRelRoot),
            (_rel, name) => name === '.git',
          );
          for (const rel of copied) {
            const full = join(backupDir, homeRelRoot, rel);
            files.push({ relPath: join(homeRelRoot, rel), sha256: await fileSha256(full) });
          }
        }
      }

      if (plan.hasGlobalAutomations && existsSync(plan.globalAutomationsPath)) {
        await recordBackupFile(plan.globalAutomationsPath, 'automations.json');
      }
      if (existsSync(plan.globalAttachmentsDir)) {
        const copied = await copyDirRecursive(
          plan.globalAttachmentsDir,
          join(backupDir, 'automation-attachments'),
        );
        for (const rel of copied) {
          const full = join(backupDir, 'automation-attachments', rel);
          files.push({
            relPath: join('automation-attachments', rel),
            sha256: await fileSha256(full),
          });
        }
      }

      const manifest: BackupManifest = { version: 1, files };
      await writeFileAtomically(
        join(backupDir, 'manifest.json'),
        JSON.stringify(manifest, null, 2),
      );
    },

    async stage(plan, stagingDir) {
      const botIds = plan.bots.map((item) => item.botId);
      const sourceAutomations: AutomationStore = plan.hasGlobalAutomations
        ? parseAutomationStore(
            JSON.parse(await readFile(plan.globalAutomationsPath, 'utf8')),
            Date.now(),
          )
        : emptyAutomationStore();

      const partitioned = partitionAutomationStore(sourceAutomations, botIds);

      for (const item of plan.bots) {
        const stagedBotDir = join(stagingDir, 'bots', item.targetSegment);
        await ensureBotSubdirs(stagedBotDir);
        await writeOwnerMarker(stagedBotDir, BOT_OWNER_MARKER_REL, {
          kind: 'bot',
          id: item.botId,
          instanceId: plan.instanceId,
          channel: plan.channel,
          createdAt: item.createdAt,
        });

        const legacyStore = new BotStore(plan.historyDir, item.legacyFileName);
        const record = await legacyStore.load();
        if (!record) {
          throw new Error(`Legacy Bot record vanished during staging: ${item.legacyFilePath}`);
        }

        const outputRewrites = new Map<string, string>();
        const skillRewrites = new Map<string, string>();
        const migratedRelPaths = new Set<string>();

        if (item.legacyHomeDir && item.legacyHomeOwned && existsSync(item.legacyHomeDir)) {
          const canonicalLegacyHome = canonicalPath(item.legacyHomeDir);

          // 1. Migrate private skills residing inside legacy home (`<legacyHome>/skills/` or pinned inside legacyHome)
          const legacySkillsRoot = join(item.legacyHomeDir, BOT_SKILLS_DIR);
          if (existsSync(legacySkillsRoot)) {
            const copied = await copyDirRecursive(legacySkillsRoot, botSkillsDir(stagedBotDir));
            for (const rel of copied) {
              migratedRelPaths.add(join(BOT_SKILLS_DIR, rel));
            }
          }
          for (const skill of record.skills ?? []) {
            const canonicalSkill = canonicalPath(skill.path);
            if (!pathWithin(canonicalLegacyHome, canonicalSkill)) continue;
            const relFromHome = relative(canonicalLegacyHome, canonicalSkill);
            if (
              relFromHome.startsWith(`${BOT_SKILLS_DIR}/`) ||
              relFromHome.startsWith(`${BOT_SKILLS_DIR}\\`)
            ) {
              const targetSkillDir = join(item.targetDir, relFromHome);
              skillRewrites.set(canonicalSkill, targetSkillDir);
            } else {
              const skillFolderName = basename(canonicalSkill);
              const stagedSkillDir = join(botSkillsDir(stagedBotDir), skillFolderName);
              const targetSkillDir = join(botSkillsDir(item.targetDir), skillFolderName);
              if (existsSync(canonicalSkill)) {
                const copied = await copyDirRecursive(canonicalSkill, stagedSkillDir);
                for (const rel of copied) migratedRelPaths.add(join(relFromHome, rel));
              }
              skillRewrites.set(canonicalSkill, targetSkillDir);
            }
          }

          // 2. Migrate existing `output/` files and registered local outputs from legacyHome into `output/`
          const legacyOutputRoot = join(item.legacyHomeDir, BOT_OUTPUT_DIR);
          if (existsSync(legacyOutputRoot)) {
            const copied = await copyDirRecursive(legacyOutputRoot, botOutputDir(stagedBotDir));
            for (const rel of copied) {
              migratedRelPaths.add(join(BOT_OUTPUT_DIR, rel));
              outputRewrites.set(
                canonicalPath(join(legacyOutputRoot, rel)),
                join(botOutputDir(item.targetDir), rel),
              );
            }
          }
          for (const output of record.outputs) {
            if (output.ref.kind !== 'workspace') continue;
            const canonicalOut = canonicalPath(output.ref.path);
            if (!pathWithin(canonicalLegacyHome, canonicalOut)) continue;
            if (outputRewrites.has(canonicalOut)) continue;
            if (!existsSync(canonicalOut)) continue;
            const relFromHome = relative(canonicalLegacyHome, canonicalOut);
            const destInStage = join(botOutputDir(stagedBotDir), relFromHome);
            await mkdir(dirname(destInStage), { recursive: true, mode: 0o700 });
            await copyFile(canonicalOut, destInStage);
            migratedRelPaths.add(relFromHome);
            outputRewrites.set(canonicalOut, join(botOutputDir(item.targetDir), relFromHome));
          }

          // 3. Migrate remaining loose regular files from owned legacyHome into `work/legacy-home/`
          const allLegacyFiles = await listRegularFilesRecursive(item.legacyHomeDir);
          for (const rel of allLegacyFiles) {
            if (migratedRelPaths.has(rel)) continue;
            if (rel.startsWith(`${BOT_STATE_DIR}/`) || rel.startsWith(`${BOT_STATE_DIR}\\`))
              continue;
            if (rel.startsWith('.git/') || rel.startsWith('.git\\') || rel === '.git') continue;
            const dest = join(botWorkDir(stagedBotDir), 'legacy-home', rel);
            await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
            await copyFile(join(item.legacyHomeDir, rel), dest);
          }
        }

        const rewrittenRecord = rewriteMigratedBotRecord(
          record,
          item,
          outputRewrites,
          skillRewrites,
        );
        await BotStore.atPath(botRecordPath(stagedBotDir)).save(rewrittenRecord);

        // 4. Stage this Bot's owned automations + attachments shard (on demand)
        const botAutoStore = partitioned.byBot.get(item.botId) ?? emptyAutomationStore();
        const hasBotAutomations =
          botAutoStore.automations.length > 0 ||
          botAutoStore.runs.length > 0 ||
          botAutoStore.proposals.length > 0 ||
          Object.keys(botAutoStore.sessionOrigins).length > 0;
        if (hasBotAutomations) {
          const stagedAttachDir = botAutomationAttachmentsDir(stagedBotDir);
          const finalAttachDir = botAutomationAttachmentsDir(item.targetDir);
          await copyStoreAttachments(botAutoStore, plan.globalAttachmentsDir, stagedAttachDir);
          // Rewrite attachment paths & workspaceCwds to their final post-commit locations!
          const rewriteFinal = (p: string) => {
            let next = movedPath(p, stagedAttachDir, finalAttachDir);
            if (item.legacyHomeDir && item.legacyHomeOwned) {
              next = movedPath(next, item.legacyHomeDir, item.targetDir);
            }
            return next;
          };
          for (const auto of botAutoStore.automations) {
            if (auto.workspaceCwd !== null) auto.workspaceCwd = rewriteFinal(auto.workspaceCwd);
            auto.files = auto.files.map(rewriteFinal);
          }
          for (const run of botAutoStore.runs) {
            if (run.automation.workspaceCwd !== null) {
              run.automation.workspaceCwd = rewriteFinal(run.automation.workspaceCwd);
            }
            run.automation.files = run.automation.files.map(rewriteFinal);
            if (run.resolvedCwd !== null) run.resolvedCwd = rewriteFinal(run.resolvedCwd);
          }
          for (const proposal of botAutoStore.proposals) {
            if (proposal.draft.workspaceCwd !== null) {
              proposal.draft.workspaceCwd = rewriteFinal(proposal.draft.workspaceCwd);
            }
            proposal.draft.files = proposal.draft.files.map(rewriteFinal);
          }
          botAutoStore.version = automationStoreVersion(botAutoStore);
          await writeFileAtomically(
            botAutomationsPath(stagedBotDir),
            `${JSON.stringify(botAutoStore)}\n`,
          );
        }
      }

      // 5. Stage stripped global automations store (without migrated Bot automations)
      if (plan.hasGlobalAutomations) {
        partitioned.global.version = automationStoreVersion(partitioned.global);
        await writeFileAtomically(
          join(stagingDir, 'global-automations.json'),
          `${JSON.stringify(partitioned.global)}\n`,
        );
      }
    },

    async verify(plan, stagingDir, backupDir) {
      const seenAutomationIds = new Set<string>();
      let verifiedAutomations = 0;

      for (const item of plan.bots) {
        const stagedBotDir = join(stagingDir, 'bots', item.targetSegment);
        await verifyOwnerMarker(stagedBotDir, BOT_OWNER_MARKER_REL, {
          kind: 'bot',
          id: item.botId,
          channel: plan.channel,
          instanceId: plan.instanceId,
        });

        // Re-read staged bot.json through BotStore schema and compare core invariants against backup.
        const backupRecord = await BotStore.atPath(
          join(backupDir, 'legacy-bots', item.legacyFileName),
        ).load();
        const stagedRecord = await BotStore.atPath(botRecordPath(stagedBotDir)).load();
        if (!backupRecord || !stagedRecord) {
          throw new Error(`Verification failed: missing Bot record for ${item.botId}.`);
        }
        if (stagedRecord.botId !== backupRecord.botId) {
          throw new Error(`Verification failed: botId mismatch for ${item.botId}.`);
        }
        if (stagedRecord.memory.items.length !== backupRecord.memory.items.length) {
          throw new Error(`Verification failed: memory count mismatch for ${item.botId}.`);
        }
        if (stagedRecord.watches.length !== backupRecord.watches.length) {
          throw new Error(
            `Verification failed: reminders/watches count mismatch for ${item.botId}.`,
          );
        }
        if ((stagedRecord.skills?.length ?? 0) !== (backupRecord.skills?.length ?? 0)) {
          throw new Error(`Verification failed: skills count mismatch for ${item.botId}.`);
        }
        if (stagedRecord.outputs.length !== backupRecord.outputs.length) {
          throw new Error(`Verification failed: outputs count mismatch for ${item.botId}.`);
        }
        if (stagedRecord.homeFolder !== item.targetDir) {
          throw new Error(`Verification failed: homeFolder not rewritten for ${item.botId}.`);
        }

        // Verify Bot automations shard if staged.
        const stagedAutoPath = botAutomationsPath(stagedBotDir);
        if (existsSync(stagedAutoPath)) {
          const parsed = parseAutomationStore(
            JSON.parse(await readFile(stagedAutoPath, 'utf8')),
            Date.now(),
          );
          for (const auto of parsed.automations) {
            if (auto.botId !== item.botId) {
              throw new Error(
                `Verification failed: automation ${auto.id} has wrong owner in ${item.botId} shard.`,
              );
            }
            if (seenAutomationIds.has(auto.id)) {
              throw new Error(
                `Verification failed: duplicate automation ID ${auto.id} across shards.`,
              );
            }
            seenAutomationIds.add(auto.id);
            verifiedAutomations += 1;
          }
          // Verify every copied attachment byte-for-byte against backup.
          const stagedAttachDir = botAutomationAttachmentsDir(stagedBotDir);
          if (existsSync(stagedAttachDir)) {
            for (const file of await readdir(stagedAttachDir)) {
              const stagedHash = await fileSha256(join(stagedAttachDir, file));
              const backupHash = await fileSha256(join(backupDir, 'automation-attachments', file));
              if (stagedHash !== backupHash) {
                throw new Error(`Verification failed: attachment hash mismatch for ${file}.`);
              }
            }
          }
        }
      }

      if (plan.hasGlobalAutomations) {
        const stagedGlobalPath = join(stagingDir, 'global-automations.json');
        const parsedGlobal = parseAutomationStore(
          JSON.parse(await readFile(stagedGlobalPath, 'utf8')),
          Date.now(),
        );
        const migratedIds = new Set(plan.bots.map((b) => b.botId));
        for (const auto of parsedGlobal.automations) {
          if (auto.botId && migratedIds.has(auto.botId)) {
            throw new Error(
              `Verification failed: migrated Bot automation ${auto.id} still present in global store.`,
            );
          }
          if (seenAutomationIds.has(auto.id)) {
            throw new Error(
              `Verification failed: automation ${auto.id} duplicated in global store.`,
            );
          }
          seenAutomationIds.add(auto.id);
          verifiedAutomations += 1;
        }
      }

      if (verifiedAutomations !== plan.totalSourceAutomations) {
        throw new Error(
          `Verification failed: expected ${String(plan.totalSourceAutomations)} automations total, verified ${String(verifiedAutomations)}.`,
        );
      }
    },

    async commit(plan, stagingDir, committedItems, markCommitted) {
      await mkdir(plan.botsRoot, { recursive: true, mode: 0o700 });
      const registry: BotRegistryDocument =
        (await readBotRegistry(plan.botsRoot)) ?? emptyBotRegistry();
      if (!registry.firstBotId) registry.firstBotId = plan.firstBotId;

      for (const item of plan.bots) {
        const key = `bot:${item.botId}`;
        if (!committedItems.has(key)) {
          const stagedBotDir = join(stagingDir, 'bots', item.targetSegment);
          if (existsSync(stagedBotDir)) {
            if (existsSync(item.targetDir)) {
              // On crash-resume right after rename, verify ownership before accepting.
              await verifyOwnerMarker(item.targetDir, BOT_OWNER_MARKER_REL, {
                kind: 'bot',
                id: item.botId,
                channel: plan.channel,
                instanceId: plan.instanceId,
              });
            } else {
              await rename(stagedBotDir, item.targetDir);
            }
          } else if (existsSync(item.targetDir)) {
            await verifyOwnerMarker(item.targetDir, BOT_OWNER_MARKER_REL, {
              kind: 'bot',
              id: item.botId,
              channel: plan.channel,
              instanceId: plan.instanceId,
            });
          } else {
            throw new Error(`Staged directory missing during commit for Bot ${item.botId}.`);
          }
          await markCommitted(key);
        }

        registry.entries[item.botId] = {
          botId: item.botId,
          segment: item.targetSegment,
          createdAt: item.createdAt,
          updatedAt: Date.now(),
        };
        if (item.isFirst) registry.firstBotId = item.botId;
      }

      if (!committedItems.has('registry')) {
        await writeBotRegistry(plan.botsRoot, registry);
        await markCommitted('registry');
      }

      // Preserve the stripped global automations file inside backupDir so retire_source stays self-contained even if staging is inspected.
      if (plan.hasGlobalAutomations && !committedItems.has('global-automations-staged')) {
        const stagedGlobal = join(stagingDir, 'global-automations.json');
        const readyGlobal = join(
          plan.dedicatedRoot,
          '.migration',
          'bot-global-automations.next.json',
        );
        if (existsSync(stagedGlobal)) {
          await copyFile(stagedGlobal, readyGlobal);
        }
        await markCommitted('global-automations-staged');
      }
    },

    async retireSource(plan) {
      // 1. Replace global automations.json with stripped global-only copy & drop migrated attachments.
      if (plan.hasGlobalAutomations) {
        const readyGlobal = join(
          plan.dedicatedRoot,
          '.migration',
          'bot-global-automations.next.json',
        );
        if (existsSync(readyGlobal)) {
          const text = await readFile(readyGlobal, 'utf8');
          const parsedGlobal = parseAutomationStore(JSON.parse(text), Date.now());
          await writeFileAtomically(plan.globalAutomationsPath, text);
          await rm(readyGlobal, { force: true });

          // Remove attachment files that are no longer referenced by global automations.
          const globalReferenced = new Set(
            [
              ...parsedGlobal.automations.flatMap((a) => a.files),
              ...parsedGlobal.runs.flatMap((r) => r.automation.files),
              ...parsedGlobal.proposals.flatMap((p) => p.draft.files),
            ].map(canonicalPath),
          );
          if (existsSync(plan.globalAttachmentsDir)) {
            for (const item of plan.bots) {
              const botAttachDir = botAutomationAttachmentsDir(item.targetDir);
              if (!existsSync(botAttachDir)) continue;
              for (const name of await readdir(botAttachDir)) {
                const legacyFile = join(plan.globalAttachmentsDir, name);
                if (existsSync(legacyFile) && !globalReferenced.has(canonicalPath(legacyFile))) {
                  await rm(legacyFile, { force: true });
                }
              }
            }
          }
        }
      }

      // 2. Retire legacy Bot JSON records so only the dedicated `.state/bot.json` remains active.
      for (const item of plan.bots) {
        await rm(item.legacyFilePath, { force: true });
        if (item.legacyHomeDir && item.legacyHomeOwned && existsSync(item.legacyHomeDir)) {
          await rm(item.legacyHomeDir, { recursive: true, force: true });
        }
      }
    },

    async rollback({ plan, backupDir }) {
      if (!plan) return;

      // 1. Restore legacy Bot JSON records, global automations, attachments, and legacy homes from backup.
      if (backupDir && existsSync(backupDir)) {
        for (const item of plan.bots) {
          const backedUpRecord = join(backupDir, 'legacy-bots', item.legacyFileName);
          if (existsSync(backedUpRecord)) {
            await mkdir(dirname(item.legacyFilePath), { recursive: true, mode: 0o700 });
            const content = await readFile(backedUpRecord, 'utf8');
            await writeFileAtomically(item.legacyFilePath, content);
          }
          const backedUpHome = join(backupDir, 'legacy-homes', item.botId);
          if (item.legacyHomeDir && item.legacyHomeOwned && existsSync(backedUpHome)) {
            await copyDirRecursive(backedUpHome, item.legacyHomeDir);
          }
        }

        const backedUpGlobal = join(backupDir, 'automations.json');
        if (plan.hasGlobalAutomations && existsSync(backedUpGlobal)) {
          await writeFileAtomically(
            plan.globalAutomationsPath,
            await readFile(backedUpGlobal, 'utf8'),
          );
        }
        const backedUpAttachments = join(backupDir, 'automation-attachments');
        if (existsSync(backedUpAttachments)) {
          await copyDirRecursive(backedUpAttachments, plan.globalAttachmentsDir);
        }
      }

      // 2. Clean up temporary handoff file and any newly published Bot directories (verifying ownership first!).
      await rm(join(plan.dedicatedRoot, '.migration', 'bot-global-automations.next.json'), {
        force: true,
      }).catch(() => undefined);

      const registry = await readBotRegistry(plan.botsRoot);
      for (const item of plan.bots) {
        if (existsSync(item.targetDir)) {
          try {
            await verifyOwnerMarker(item.targetDir, BOT_OWNER_MARKER_REL, {
              kind: 'bot',
              id: item.botId,
              channel: plan.channel,
              instanceId: plan.instanceId,
            });
            await rm(item.targetDir, { recursive: true, force: true });
          } catch {
            // Never delete an unverified/foreign directory during rollback.
          }
        }
        if (registry) {
          registry.entries = Object.fromEntries(
            Object.entries(registry.entries).filter(([k]) => k !== item.botId),
          );
        }
      }

      if (registry) {
        if (
          Object.keys(registry.entries).length === 0 &&
          Object.keys(registry.tombstones).length === 0
        ) {
          await rm(botRegistryPath(plan.botsRoot), { force: true }).catch(() => undefined);
        } else {
          await writeBotRegistry(plan.botsRoot, registry);
        }
      }
    },
  };
}

/**
 * Runs or resumes the one-time staged migration of legacy Bots and Bot-owned
 * automations into the dedicated root (`~/.droidex/bot/` or `~/.droidex/profiles/dev/bot/`).
 */
export async function migrateBotsToDedicatedRoot(
  options: BotMigrationOptions,
): Promise<MigrationRunResult<BotMigrationPlan>> {
  const resolution = resolveDedicatedRoot({
    ...options,
    profileDir: options.profileDir ?? options.userDataDirectory,
  });
  const ownedLease = options.lease ? undefined : await acquireDedicatedRootLock(resolution);
  try {
    const driver = createBotMigrationDriver(
      resolution,
      options.historyDirectory,
      options.userDataDirectory,
    );
    const migrator = new StagedMigrator(resolution.root, driver);
    return await migrator.runOrResume({
      hooks: options.hooks,
      rollbackOnError: options.rollbackOnError,
    });
  } finally {
    await ownedLease?.release();
  }
}

/**
 * Exports all Bots and Bot-owned automations from the dedicated directory layout
 * back to the legacy layout (`<historyDir>/bot/*.json` + `<userDataDir>/automations.json`),
 * preserving schedule receipts (`nextRunAt`, `completedAt`, `runs`) so older DROIDEX
 * versions read every Bot cleanly and never double-run scheduled tasks.
 */
export async function downgradeBotsToLegacy(
  options: BotDowngradeOptions,
): Promise<BotDowngradeResult> {
  const resolution = resolveDedicatedRoot({
    ...options,
    profileDir: options.profileDir ?? options.userDataDirectory,
  });
  const ownedLease = options.lease ? undefined : await acquireDedicatedRootLock(resolution);
  try {
    const botsRoot = join(resolution.root, 'bot');
    const registry = await readBotRegistry(botsRoot);
    if (!registry || Object.keys(registry.entries).length === 0) {
      throw new Error(`No dedicated Bots found under ${botsRoot} to downgrade.`);
    }

    const legacyStoreDir = botStoreDirectory(options.historyDirectory);
    const legacyHomesRoot = join(options.userDataDirectory, 'bot', 'home');
    const globalAutomationsPath = join(options.userDataDirectory, 'automations.json');
    const globalAttachmentsDir = join(options.userDataDirectory, 'automation-attachments');
    const snapshotDir = join(
      resolution.root,
      '.migration',
      `bot-downgrade-snapshot-${String(Date.now())}`,
    );
    await mkdir(snapshotDir, { recursive: true, mode: 0o700 });
    await copyDirRecursive(botsRoot, join(snapshotDir, 'bot'));

    const combinedAutomations: AutomationStore = existsSync(globalAutomationsPath)
      ? parseAutomationStore(JSON.parse(await readFile(globalAutomationsPath, 'utf8')), Date.now())
      : emptyAutomationStore();
    const seenAutoIds = new Set(combinedAutomations.automations.map((a) => a.id));
    const seenRunIds = new Set(combinedAutomations.runs.map((r) => r.id));
    const seenPropIds = new Set(combinedAutomations.proposals.map((p) => p.id));

    await mkdir(legacyStoreDir, { recursive: true, mode: 0o700 });
    let exportedBots = 0;

    for (const entry of Object.values(registry.entries)) {
      const botDir = join(botsRoot, entry.segment);
      const record = await BotStore.atPath(botRecordPath(botDir)).load();
      if (!record) continue;

      const isFirst = entry.botId === registry.firstBotId;
      const legacyFileName = isFirst ? FIRST_BOT_FILE : `${entry.botId}.json`;
      const legacyHome = join(legacyHomesRoot, entry.segment);
      await mkdir(legacyHome, { recursive: true, mode: 0o700 });

      // Copy private skills and delivered outputs so the older version can read them cleanly.
      if (existsSync(botSkillsDir(botDir))) {
        await copyDirRecursive(botSkillsDir(botDir), join(legacyHome, BOT_SKILLS_DIR));
      }
      if (existsSync(botOutputDir(botDir))) {
        await copyDirRecursive(botOutputDir(botDir), join(legacyHome, BOT_OUTPUT_DIR));
      }
      if (existsSync(botWorkDir(botDir))) {
        await copyDirRecursive(botWorkDir(botDir), join(legacyHome, BOT_WORK_DIR));
      }

      const rewritten = structuredClone(record);
      const move = (p: string) => movedPath(p, botDir, legacyHome);
      rewritten.homeFolder = legacyHome;
      rewritten.delegation.workspaces = rewritten.delegation.workspaces.map(move);
      rewritten.removedWorkspaces = rewritten.removedWorkspaces.map(move);
      if (rewritten.skills) {
        rewritten.skills = rewritten.skills.map((s) => ({ ...s, path: move(s.path) }));
      }
      for (const output of rewritten.outputs) {
        if (output.ref.kind === 'workspace') output.ref.path = move(output.ref.path);
      }
      for (const commitment of rewritten.commitments) {
        for (const ref of commitment.outputs) {
          if (ref.kind === 'workspace') ref.path = move(ref.path);
        }
      }
      for (const intent of rewritten.intents) {
        if (!intent.child) continue;
        intent.child.workspaceGrant = move(intent.child.workspaceGrant);
        intent.child.workspace.root = move(intent.child.workspace.root);
        intent.child.workspace.cwd = move(intent.child.workspace.cwd);
      }

      const legacyStore = new BotStore(options.historyDirectory, legacyFileName);
      await legacyStore.save(rewritten);
      // Verify legacy readability via strict BotStore schema.
      const verified = await legacyStore.load();
      if (!verified || verified.botId !== record.botId) {
        throw new Error(`Downgrade verification failed for Bot ${record.botId}.`);
      }
      exportedBots += 1;

      // Merge this Bot's automations & attachments back into global automations.json (preserving nextRunAt/runs).
      const shardAutoPath = botAutomationsPath(botDir);
      if (existsSync(shardAutoPath)) {
        const shardStore = parseAutomationStore(
          JSON.parse(await readFile(shardAutoPath, 'utf8')),
          Date.now(),
        );
        await copyStoreAttachments(
          shardStore,
          botAutomationAttachmentsDir(botDir),
          globalAttachmentsDir,
        );
        for (const auto of shardStore.automations) {
          if (auto.workspaceCwd !== null) auto.workspaceCwd = move(auto.workspaceCwd);
          if (seenAutoIds.has(auto.id)) continue;
          seenAutoIds.add(auto.id);
          combinedAutomations.automations.push(auto);
        }
        for (const run of shardStore.runs) {
          if (run.automation.workspaceCwd !== null) {
            run.automation.workspaceCwd = move(run.automation.workspaceCwd);
          }
          if (run.resolvedCwd !== null) run.resolvedCwd = move(run.resolvedCwd);
          if (seenRunIds.has(run.id)) continue;
          seenRunIds.add(run.id);
          combinedAutomations.runs.push(run);
        }
        for (const prop of shardStore.proposals) {
          if (prop.draft.workspaceCwd !== null)
            prop.draft.workspaceCwd = move(prop.draft.workspaceCwd);
          if (seenPropIds.has(prop.id)) continue;
          seenPropIds.add(prop.id);
          combinedAutomations.proposals.push(prop);
        }
        for (const [sid, origin] of Object.entries(shardStore.sessionOrigins)) {
          if (origin && !(sid in combinedAutomations.sessionOrigins)) {
            combinedAutomations.sessionOrigins[sid] = origin;
          }
        }
      }
    }

    if (
      combinedAutomations.automations.length > 0 ||
      combinedAutomations.runs.length > 0 ||
      combinedAutomations.proposals.length > 0 ||
      Object.keys(combinedAutomations.sessionOrigins).length > 0
    ) {
      combinedAutomations.version = automationStoreVersion(combinedAutomations);
      const serialized = `${JSON.stringify(combinedAutomations)}\n`;
      // Strict schema check before committing.
      parseAutomationStore(JSON.parse(serialized), Date.now());
      await writeFileAtomically(globalAutomationsPath, serialized);
    }

    // Retire the dedicated registry & migration marker so only legacy is active (never dual-active!).
    await rm(botRegistryPath(botsRoot), { force: true });
    await rm(join(resolution.root, '.migration', 'bot-state.json'), { force: true });

    return {
      exportedBots,
      exportedAutomations: combinedAutomations.automations.length,
      snapshotDir,
    };
  } finally {
    await ownedLease?.release();
  }
}
