import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  FIRST_MATE_MEMORY_MAX_CHARS,
  countFirstMateMemoryChars,
  normalizeFirstMateMemoryText,
  type FirstMateMigrationOutcome,
  type FirstMateMigrationPreview,
  type FirstMateUncertainEntry,
} from '@droidex/protocol';
import {
  acquireDedicatedRootLock,
  assertDirectoryWithinRoot,
  assertRegularFileWithin,
  candidateDirectoryName,
  directoryCollisionKey,
  displayDedicatedPath,
  migrationStatePath,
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
import { writeFileAtomically } from './atomicWrite.js';
import { parseTeam, renderTeam, setTeamSection } from './formats.js';
import {
  FIRST_MATE_MEMORY_FILE,
  PROJECT_OWNER_MARKER_REL,
  UNASSIGNED_DIR,
  emptyProjectRegistry,
  ensureProjectStateDir,
  firstMateMemoryPath,
  projectHandoffPath,
  projectLastValidPath,
  projectMigrationScope,
  privateArchiveDocumentSchema,
  projectPrivateArchivePath,
  readProjectRegistry,
  unassignedArchivePath,
  writeProjectRegistry,
  type PrivateArchiveEntry,
  type ProjectRegistryDocument,
} from './firstMateDirectory.js';
import { readStrictFirstMateFile, validateFirstMateMemoryContent } from './firstMateMemory.js';
import { fileVersion } from './projectFolder.js';
import { readMemoryEntry } from './projectMemory.js';
import { ProjectStore } from './projectStore.js';
import type { ProjectRecord } from './types.js';

const SHORT_ID_LENGTHS = [8, 12, 16, 20, 24, 32] as const;
const LEGACY_HANDOFF_FILE = /^lead-handoff-([a-f0-9]{16})\.md$/;
const ARCHIVE_BACKUP = 'private-archive.json';
const LEGACY_FROM_MEMORY_REL = join('notes', 'from-memory.md');

interface LegacyProjectMigrationItem {
  projectId: string;
  projectName: string;
  legacyProjectDir: string;
  targetSegment: string;
  targetDir: string;
  sourceTeamPath?: string;
  sourceTeamVersion?: string;
  targetVersion?: string;
  /** Exact raw stored leadRules lines migrated out of TEAM.md (used for safe live retirement). */
  migratedLeadRules: string[];
  candidateMemory: string;
  charCount: number;
  overLimit: boolean;
  alreadyMigrated: boolean;
  privateHandoffs: { fileName: string; hash: string; legacyPath: string }[];
  uncertainEntries: FirstMateUncertainEntry[];
  createdAt: number;
}

export interface ProjectMemoryMigrationPlan {
  version: 1;
  projectsDataDir: string;
  dedicatedRoot: string;
  projectsRoot: string;
  channel: DedicatedRootResolution['channel'];
  instanceId: string;
  projects: LegacyProjectMigrationItem[];
  unassigned: FirstMateUncertainEntry[];
  /** Project IDs whose directories were freshly allocated by this migration run. */
  newlyAllocatedProjectIds: string[];
}

interface BackupManifest {
  version: 1;
  files: { relPath: string; sourcePath: string; sha256: string }[];
}

/** Optional live coordinator hook so migration retires legacy TEAM.md lines without pausing work. */
interface LiveProjectMigrationPort {
  retireLegacyLeadMemory(
    projectId: string,
    migratedLeadRules: readonly string[],
    retiredHandoffFiles: readonly string[],
  ): Promise<void>;
  restoreLegacyFiles(
    projectId: string,
    teamContent: string | undefined,
    handoffNotes: readonly { fileName: string; content: string }[],
  ): Promise<void>;
  refreshFirstMateRegistry(): Promise<void>;
}

/** Optional read-only provider for orphaned Library `team`-scoped entries whose Project is unknown. */
interface UnassignedLibraryMemorySource {
  id: string;
  text: string;
  projectId?: string;
  sourceLabel?: string;
}

export interface ProjectMemoryMigrationOptions extends DedicatedRootOptions, MigrationRunOptions {
  /** `<userDataDir>/projects` directory holding legacy Project folders and records. */
  projectsDataDir: string;
  /** Optional single projectId filter; omit to inspect/migrate all Projects. */
  projectId?: string;
  /** Optional pre-acquired root writer lease (caller retains release responsibility). */
  lease?: DedicatedRootLease;
  /** Optional live ProjectService adapter for zero-downtime retirement & undo. */
  liveProjects?: LiveProjectMigrationPort;
  /** Optional unassigned/orphan Library team memory records to preserve privately. */
  unassignedLibraryMemories?: readonly UnassignedLibraryMemorySource[];
}

export interface ProjectMemoryDowngradeOptions extends DedicatedRootOptions {
  projectsDataDir: string;
  projectId?: string;
  lease?: DedicatedRootLease;
  liveProjects?: LiveProjectMigrationPort;
  /** Restore a compatible copy only for the explicitly selected downgrade path. */
  restoreLeadInstructions?: boolean;
  hooks?: MigrationHooks;
}

async function fileSha256(filePath: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(filePath))
    .digest('hex');
}

function previewSnippet(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(single);
  return chars.length > 100 ? `${chars.slice(0, 100).join('')}…` : single;
}

function formatLeadRulesAsFirstMateMemory(leadRules: readonly string[]): string {
  if (leadRules.length === 0) return '';
  const lines = leadRules
    .map((stored) => readMemoryEntry(stored).text.trim())
    .filter(Boolean)
    .map((text) => `- ${text.replaceAll('\n', '\n  ')}`);
  return normalizeFirstMateMemoryText(lines.join('\n'));
}

function parseFirstMateMemoryBackToLeadRules(content: string): string[] {
  const normalized = normalizeFirstMateMemoryText(content).trim();
  if (!normalized) return [];
  const entries: string[] = [];
  for (const rawLine of normalized.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#+\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#+\s+/, '').trim();
      if (heading) entries.push(`Section：${heading}`);
      continue;
    }
    if (/^\s{2,}/.test(rawLine) && entries.length > 0) {
      entries[entries.length - 1] += `\n${trimmed}`;
      continue;
    }
    entries.push(trimmed.replace(/^[-*+]\s+/, '').trim());
  }
  return entries.filter(Boolean);
}

/** Puts migrated lead rules back and keeps every shared edit made since. */
function restoreLeadRules(current: string | undefined, original: string): string {
  if (current === undefined) return original;
  const before = parseTeam(original);
  const now = parseTeam(current);
  if (!before.ok || !now.ok) return current;
  const { leadRules = [], ...shared } = before.value;
  if (current === renderTeam(shared)) return original;
  const added = (now.value.leadRules ?? []).filter((rule) => !leadRules.includes(rule));
  const restored = [...leadRules, ...added];
  return restored.length > 0 ? setTeamSection(current, 'leadRules', restored) : current;
}

async function readArchiveEntries(projectDir: string): Promise<PrivateArchiveEntry[]> {
  const raw = await readTextIfRegularFile(projectPrivateArchivePath(projectDir));
  return raw === undefined ? [] : privateArchiveDocumentSchema.parse(JSON.parse(raw)).entries;
}

/** A renamed Project's directory has moved since its migration was planned. */
function currentTargetDir(
  plan: ProjectMemoryMigrationPlan,
  item: LegacyProjectMigrationItem,
  registry: ProjectRegistryDocument | undefined,
): string {
  const entry = registry?.entries[item.projectId];
  return entry ? join(plan.projectsRoot, entry.segment) : item.targetDir;
}

async function readOccupiedDirectoryKeys(
  projectsRoot: string,
  registry: ProjectRegistryDocument,
): Promise<Set<string>> {
  const occupied = new Set<string>();
  for (const entry of Object.values(registry.entries)) {
    occupied.add(directoryCollisionKey(entry.segment));
  }
  try {
    for (const name of await readdir(projectsRoot)) {
      occupied.add(directoryCollisionKey(name));
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  return occupied;
}

function chooseUniqueProjectSegment(
  displayName: string,
  projectId: string,
  projectsRoot: string,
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
    const segment = candidateDirectoryName(displayName, projectId, {
      fallbackPrefix: 'project',
      suffixLength: attempt.suffixLength,
      collisionCounter: attempt.collisionCounter,
      rootPath: projectsRoot,
    });
    const key = directoryCollisionKey(segment);
    if (occupied.has(key)) continue;
    occupied.add(key);
    return segment;
  }
  throw new Error(`Could not allocate a unique directory for Project ${projectId}.`);
}

async function readTextIfRegularFile(filePath: string): Promise<string | undefined> {
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return undefined;
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function loadKnownProjectRecords(projectsDataDir: string): Promise<ProjectRecord[]> {
  if (!existsSync(projectsDataDir)) return [];
  const store = new ProjectStore(join(projectsDataDir, 'records.json'));
  try {
    const inspection = await store.inspectReadOnly();
    return inspection.records;
  } catch {
    return [];
  }
}

async function collectFromMemoryUncertainEntries(
  projectDir: string,
  sourcePrefix: string,
): Promise<FirstMateUncertainEntry[]> {
  const fromMemoryPath = join(projectDir, LEGACY_FROM_MEMORY_REL);
  const raw = await readTextIfRegularFile(fromMemoryPath);
  if (!raw?.trim()) return [];
  const entries: FirstMateUncertainEntry[] = [];
  const lines = normalizeFirstMateMemoryText(raw)
    .split('\n')
    .filter((line) => line.trim().startsWith('- '))
    .map((line) => line.trim().slice(2).trim())
    .filter(Boolean);
  for (const [index, text] of lines.entries()) {
    entries.push({
      id: `${sourcePrefix}:from-memory:${String(index)}`,
      source: 'notes/from-memory.md',
      reason: 'unconfirmed-audience',
      preview: previewSnippet(text),
      text,
    });
  }
  return entries;
}

async function inspectLegacyMigrationPlan(options: ProjectMemoryMigrationOptions): Promise<{
  resolution: DedicatedRootResolution;
  plan: ProjectMemoryMigrationPlan;
  needed: boolean;
}> {
  const resolution = resolveDedicatedRoot({
    ...options,
    profileDir: options.profileDir ?? dirname(options.projectsDataDir),
  });
  const projectsRoot = join(resolution.root, 'project');
  const workingRegistry = (await readProjectRegistry(projectsRoot)) ?? emptyProjectRegistry();
  const occupied = await readOccupiedDirectoryKeys(projectsRoot, workingRegistry);

  const records = await loadKnownProjectRecords(options.projectsDataDir);
  const knownIds = new Set(records.map((record) => record.id));
  const filteredRecords = options.projectId
    ? records.filter((record) => record.id === options.projectId)
    : records;

  const projects: LegacyProjectMigrationItem[] = [];
  const newlyAllocatedProjectIds: string[] = [];

  for (const record of filteredRecords) {
    const legacyProjectDir = join(options.projectsDataDir, record.id);
    if (!existsSync(legacyProjectDir)) continue;
    await assertDirectoryWithinRoot(legacyProjectDir, options.projectsDataDir);
    const existingEntry = Object.hasOwn(workingRegistry.entries, record.id)
      ? workingRegistry.entries[record.id]
      : undefined;
    const targetSegment =
      existingEntry?.segment ??
      chooseUniqueProjectSegment(record.name, record.id, projectsRoot, occupied);
    const targetDir = join(projectsRoot, targetSegment);
    if (!existingEntry) newlyAllocatedProjectIds.push(record.id);

    let existingDedicated;
    if (existingEntry) {
      await assertDirectoryWithinRoot(targetDir, projectsRoot);
      await verifyOwnerMarker(targetDir, PROJECT_OWNER_MARKER_REL, {
        kind: 'project',
        id: record.id,
        channel: resolution.channel,
        instanceId: resolution.instanceId,
      });
      existingDedicated = await readStrictFirstMateFile(firstMateMemoryPath(targetDir), targetDir);
    }

    const teamPath = join(legacyProjectDir, 'TEAM.md');
    const teamRaw = await readTextIfRegularFile(teamPath);
    const uncertainEntries: FirstMateUncertainEntry[] = [];
    let migratedLeadRules: string[] = [];
    let candidateMemory = '';
    if (teamRaw !== undefined) {
      const parsed = parseTeam(teamRaw);
      if (parsed.ok) {
        migratedLeadRules = [...(parsed.value.leadRules ?? [])];
        const saved = existingDedicated?.content ?? '';
        const formatted = formatLeadRulesAsFirstMateMemory(
          migratedLeadRules.filter(
            (rule) => !`\n${saved}\n`.includes(`\n${formatLeadRulesAsFirstMateMemory([rule])}\n`),
          ),
        );
        if (existingDedicated?.content.trim() && formatted) {
          candidateMemory = normalizeFirstMateMemoryText(
            `${existingDedicated.content.trimEnd()}\n\n${formatted}`,
          );
        } else {
          candidateMemory = formatted === '' ? (existingDedicated?.content ?? '') : formatted;
        }
      } else {
        uncertainEntries.push({
          id: `${record.id}:unparseable-team`,
          source: 'TEAM.md',
          reason: 'unparseable-team',
          preview: previewSnippet(teamRaw),
          text: teamRaw,
        });
      }
    }

    const privateHandoffs: LegacyProjectMigrationItem['privateHandoffs'] = [];
    const notesDir = join(legacyProjectDir, 'notes');
    if (existsSync(notesDir)) {
      await assertDirectoryWithinRoot(notesDir, legacyProjectDir);
      const noteEntries = await readdir(notesDir, { withFileTypes: true }).catch(() => []);
      for (const entry of noteEntries) {
        if (!entry.isFile()) continue;
        const match = LEGACY_HANDOFF_FILE.exec(entry.name);
        if (!match) continue;
        privateHandoffs.push({
          fileName: entry.name,
          hash: match[1],
          legacyPath: join(notesDir, entry.name),
        });
      }
    }

    const fromMemoryUncertain = await collectFromMemoryUncertainEntries(
      legacyProjectDir,
      record.id,
    );
    uncertainEntries.push(...fromMemoryUncertain);

    const charCount = countFirstMateMemoryChars(candidateMemory);
    const overLimit = charCount > FIRST_MATE_MEMORY_MAX_CHARS;
    if (overLimit) {
      uncertainEntries.push({
        id: `${record.id}:over-limit-lead-rules`,
        source: 'TEAM.md (Lead instructions)',
        reason: 'over-limit-needs-review',
        preview: previewSnippet(candidateMemory),
        text: candidateMemory,
      });
    }

    const alreadyMigrated =
      existingDedicated !== undefined &&
      migratedLeadRules.length === 0 &&
      privateHandoffs.length === 0 &&
      uncertainEntries.length === 0;

    if (
      migratedLeadRules.length > 0 ||
      privateHandoffs.length > 0 ||
      uncertainEntries.length > 0 ||
      existingDedicated !== undefined
    ) {
      projects.push({
        projectId: record.id,
        projectName: record.name,
        legacyProjectDir,
        targetSegment,
        targetDir,
        ...(teamRaw !== undefined
          ? { sourceTeamPath: teamPath, sourceTeamVersion: fileVersion(teamRaw) }
          : {}),
        targetVersion: existingDedicated?.version,
        migratedLeadRules,
        candidateMemory,
        charCount,
        overLimit,
        alreadyMigrated,
        privateHandoffs,
        uncertainEntries,
        createdAt: record.createdAt || Date.now(),
      });
    }
  }

  // Scan for orphaned legacy project folders (ownership unknown -> preserve privately, never discard).
  const unassigned: FirstMateUncertainEntry[] = [];
  if (!options.projectId && existsSync(options.projectsDataDir)) {
    const dirEntries = await readdir(options.projectsDataDir, { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of dirEntries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (knownIds.has(entry.name)) continue;
      const orphanDir = join(options.projectsDataDir, entry.name);
      const orphanTeam = await readTextIfRegularFile(join(orphanDir, 'TEAM.md'));
      if (orphanTeam !== undefined) {
        const parsed = parseTeam(orphanTeam);
        const leadRules = parsed.ok ? (parsed.value.leadRules ?? []) : [];
        const text = parsed.ok ? formatLeadRulesAsFirstMateMemory(leadRules) : orphanTeam.trim();
        if (text) {
          unassigned.push({
            id: `orphan:${entry.name}:TEAM.md`,
            source: `projects/${entry.name}/TEAM.md`,
            reason: 'unknown-project',
            preview: previewSnippet(text),
            text,
          });
        }
      }
      const orphanNotesDir = join(orphanDir, 'notes');
      if (existsSync(orphanNotesDir)) {
        const noteEntries = await readdir(orphanNotesDir, { withFileTypes: true }).catch(() => []);
        for (const note of noteEntries) {
          if (!note.isFile()) continue;
          if (!LEGACY_HANDOFF_FILE.test(note.name) && note.name !== 'from-memory.md') continue;
          const noteText = await readTextIfRegularFile(join(orphanNotesDir, note.name));
          if (noteText?.trim()) {
            unassigned.push({
              id: `orphan:${entry.name}:notes/${note.name}`,
              source: `projects/${entry.name}/notes/${note.name}`,
              reason: 'unknown-project',
              preview: previewSnippet(noteText),
              text: noteText,
            });
          }
        }
      }
    }
  }

  for (const mem of options.unassignedLibraryMemories ?? []) {
    if (mem.projectId && knownIds.has(mem.projectId)) continue;
    unassigned.push({
      id: `library:${mem.id}`,
      source: mem.sourceLabel ?? 'library:team',
      reason: 'unknown-project-library-memory',
      preview: previewSnippet(mem.text),
      text: mem.text,
    });
  }

  const needed =
    projects.some(
      (item) =>
        item.migratedLeadRules.length > 0 ||
        item.privateHandoffs.length > 0 ||
        item.uncertainEntries.length > 0,
    ) || unassigned.length > 0;

  return {
    resolution,
    needed,
    plan: {
      version: 1,
      projectsDataDir: options.projectsDataDir,
      dedicatedRoot: resolution.root,
      projectsRoot,
      channel: resolution.channel,
      instanceId: resolution.instanceId,
      projects,
      unassigned,
      newlyAllocatedProjectIds,
    },
  };
}

/**
 * Pure read-only dry-run preview of legacy Project memory migration.
 * Creates NO directories, acquires NO write locks, and leaves live Projects completely untouched.
 */
export async function previewProjectMemoryMigration(
  options: ProjectMemoryMigrationOptions,
): Promise<FirstMateMigrationPreview> {
  const { resolution, plan, needed } = await inspectLegacyMigrationPlan(options);
  let canUndo = false;
  let resumable = false;
  try {
    const raw = await readFile(
      migrationStatePath(resolution.root, 'project', projectMigrationScope(options.projectId)),
      'utf8',
    );
    const parsed = JSON.parse(raw) as { stage?: string };
    canUndo = parsed.stage === 'completed';
    resumable = !!parsed.stage && parsed.stage !== 'completed' && parsed.stage !== 'rolled_back';
  } catch {
    canUndo = false;
  }

  return {
    needed: needed || resumable,
    projectsRoot: displayDedicatedPath(plan.projectsRoot, options.home),
    projects: plan.projects.map((item) => ({
      projectId: item.projectId,
      projectName: item.projectName,
      targetSegment: item.targetSegment,
      targetDisplayPath: displayDedicatedPath(
        join(plan.projectsRoot, item.targetSegment, FIRST_MATE_MEMORY_FILE),
        options.home,
      ),
      leadRulesCount: item.migratedLeadRules.length,
      privateHandoffNotes: item.privateHandoffs.map((h) => h.fileName),
      uncertainEntries: item.uncertainEntries,
      candidateMemory: item.candidateMemory,
      charCount: item.charCount,
      maxChars: FIRST_MATE_MEMORY_MAX_CHARS,
      overLimit: item.overLimit,
      alreadyMigrated: item.alreadyMigrated,
    })),
    unassigned: plan.unassigned,
    canUndo,
  };
}

function createProjectMigrationDriver(
  options: ProjectMemoryMigrationOptions,
): StagedMigrationDriver<ProjectMemoryMigrationPlan> {
  return {
    namespace: 'project',

    async preflight() {
      const { needed, plan } = await inspectLegacyMigrationPlan(options);
      if (!needed) return { needed: false };
      return { needed: true, plan };
    },

    async backup(plan, backupDir) {
      const manifest: BackupManifest = { version: 1, files: [] };
      const recordBackup = async (sourcePath: string, relPath: string) => {
        if (!existsSync(sourcePath)) return;
        const st = await lstat(sourcePath);
        if (st.isSymbolicLink() || !st.isFile()) return;
        const dest = join(backupDir, relPath);
        await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
        await copyFile(sourcePath, dest);
        manifest.files.push({ relPath, sourcePath, sha256: await fileSha256(dest) });
      };

      for (const item of plan.projects) {
        if (item.sourceTeamPath) {
          const source = await readTextIfRegularFile(item.sourceTeamPath);
          if (source === undefined || fileVersion(source) !== item.sourceTeamVersion)
            throw new Error('Legacy Project memory changed. Preview it again before migrating.');
          await recordBackup(item.sourceTeamPath, join('projects', item.projectId, 'TEAM.md'));
        }
        for (const handoff of item.privateHandoffs) {
          await recordBackup(
            handoff.legacyPath,
            join('projects', item.projectId, 'notes', handoff.fileName),
          );
        }
        const fromMemory = join(item.legacyProjectDir, LEGACY_FROM_MEMORY_REL);
        if (existsSync(fromMemory)) {
          await recordBackup(fromMemory, join('projects', item.projectId, LEGACY_FROM_MEMORY_REL));
        }
        const existingDedicated = firstMateMemoryPath(item.targetDir);
        if (existsSync(existingDedicated)) {
          await recordBackup(
            existingDedicated,
            join('dedicated-before', item.projectId, FIRST_MATE_MEMORY_FILE),
          );
        }
        await recordBackup(
          projectPrivateArchivePath(item.targetDir),
          join('dedicated-before', item.projectId, ARCHIVE_BACKUP),
        );
      }

      if (plan.unassigned.length > 0) {
        await writeFileAtomically(
          join(backupDir, 'unassigned-source.json'),
          `${JSON.stringify(plan.unassigned, null, 2)}\n`,
        );
      }

      await writeFileAtomically(
        join(backupDir, 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    },

    async stage(plan, stagingDir) {
      const stagedProjectsDir = join(stagingDir, 'project');
      await mkdir(stagedProjectsDir, { recursive: true, mode: 0o700 });
      const now = Date.now();

      for (const item of plan.projects) {
        const dir = join(stagedProjectsDir, item.targetSegment);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await ensureProjectStateDir(dir);
        await writeOwnerMarker(dir, PROJECT_OWNER_MARKER_REL, {
          kind: 'project',
          id: item.projectId,
          instanceId: plan.instanceId,
          channel: plan.channel,
          createdAt: item.createdAt,
        });

        // NEVER truncate over-limit entries; stage only valid <= 2,000-char FirstMateMemory.md.
        if (!item.overLimit && item.candidateMemory.trim()) {
          const { normalized } = validateFirstMateMemoryContent(item.candidateMemory);
          await writeFileAtomically(firstMateMemoryPath(dir), normalized);
          await writeFileAtomically(projectLastValidPath(dir), normalized);
        }

        for (const handoff of item.privateHandoffs) {
          const text = await readTextIfRegularFile(handoff.legacyPath);
          if (text !== undefined) {
            await writeFileAtomically(projectHandoffPath(dir, handoff.hash), text);
          }
        }

        if (item.uncertainEntries.length > 0) {
          const archived = await readArchiveEntries(item.targetDir);
          const archiveEntries: PrivateArchiveEntry[] = [
            ...archived,
            ...item.uncertainEntries
              .filter(
                ({ source, text }) =>
                  !archived.some((entry) => entry.source === source && entry.text === text),
              )
              .map((entry) => ({
                id: entry.id,
                source: entry.source,
                reason: entry.reason,
                text: entry.text,
                archivedAt: now,
                projectId: item.projectId,
                projectName: item.projectName,
              })),
          ];
          await writeFileAtomically(
            projectPrivateArchivePath(dir),
            `${JSON.stringify({ version: 1, updatedAt: now, entries: archiveEntries }, null, 2)}\n`,
          );
        }
      }

      if (plan.unassigned.length > 0) {
        const unassignedDir = join(stagedProjectsDir, UNASSIGNED_DIR);
        await mkdir(unassignedDir, { recursive: true, mode: 0o700 });
        const entries: PrivateArchiveEntry[] = plan.unassigned.map((entry) => ({
          id: entry.id,
          source: entry.source,
          reason: entry.reason,
          text: entry.text,
          archivedAt: now,
        }));
        await writeFileAtomically(
          unassignedArchivePath(stagedProjectsDir),
          `${JSON.stringify({ version: 1, updatedAt: now, entries }, null, 2)}\n`,
        );
      }
    },

    async verify(plan, stagingDir, backupDir) {
      const manifestRaw = await readFile(join(backupDir, 'manifest.json'), 'utf8');
      const manifest = JSON.parse(manifestRaw) as BackupManifest;
      for (const entry of manifest.files) {
        const actual = await fileSha256(join(backupDir, entry.relPath));
        if (actual !== entry.sha256) {
          throw new Error(`Backup checksum mismatch for ${entry.relPath}.`);
        }
      }

      const stagedProjectsDir = join(stagingDir, 'project');
      for (const item of plan.projects) {
        const dir = join(stagedProjectsDir, item.targetSegment);
        await assertDirectoryWithinRoot(dir, stagedProjectsDir);
        await verifyOwnerMarker(dir, PROJECT_OWNER_MARKER_REL, {
          kind: 'project',
          id: item.projectId,
          channel: plan.channel,
          instanceId: plan.instanceId,
        });
        if (!item.overLimit && item.candidateMemory.trim()) {
          const read = await readStrictFirstMateFile(firstMateMemoryPath(dir), dir);
          if (!read || read.chars > FIRST_MATE_MEMORY_MAX_CHARS) {
            throw new Error(`Staged FirstMateMemory.md for ${item.projectId} failed validation.`);
          }
        }
        if (item.uncertainEntries.length > 0) {
          const kept = new Set((await readArchiveEntries(dir)).map(({ text }) => text));
          if (item.uncertainEntries.some(({ text }) => !kept.has(text))) {
            throw new Error(`Staged private archive is incomplete for ${item.projectId}.`);
          }
        }
      }

      if (plan.unassigned.length > 0) {
        const rawUnassigned = await readFile(unassignedArchivePath(stagedProjectsDir), 'utf8');
        const parsed = JSON.parse(rawUnassigned) as { entries?: unknown[] };
        if ((parsed.entries?.length ?? 0) !== plan.unassigned.length) {
          throw new Error('Staged unassigned archive count mismatch.');
        }
      }
    },

    async commit(plan, stagingDir, committedItems, markCommitted) {
      await mkdir(plan.projectsRoot, { recursive: true, mode: 0o700 });
      const stagedProjectsDir = join(stagingDir, 'project');
      const registry = (await readProjectRegistry(plan.projectsRoot)) ?? emptyProjectRegistry();
      const now = Date.now();

      for (const item of plan.projects) {
        const commitKey = `project:${item.projectId}`;
        if (committedItems.has(commitKey)) continue;
        if (item.sourceTeamPath) {
          const source = await readTextIfRegularFile(item.sourceTeamPath);
          if (source === undefined || fileVersion(source) !== item.sourceTeamVersion)
            throw new Error('Legacy Project memory changed during migration.');
        }
        const stagedDir = join(stagedProjectsDir, item.targetSegment);
        const liveDir = join(plan.projectsRoot, item.targetSegment);

        // A new directory publishes whole. After an interruption it is already in place.
        if (!existsSync(liveDir)) await rename(stagedDir, liveDir);
        await assertDirectoryWithinRoot(liveDir, plan.projectsRoot);
        await verifyOwnerMarker(liveDir, PROJECT_OWNER_MARKER_REL, {
          kind: 'project',
          id: item.projectId,
          channel: plan.channel,
          instanceId: plan.instanceId,
        });
        if (existsSync(stagedDir)) {
          const target = await readStrictFirstMateFile(firstMateMemoryPath(liveDir), liveDir);
          if (target?.version !== item.targetVersion && target?.content !== item.candidateMemory)
            throw new Error(
              'First Mate memory changed during migration. The newer text was preserved.',
            );
          if (!item.overLimit && item.candidateMemory.trim()) {
            const { normalized } = validateFirstMateMemoryContent(item.candidateMemory);
            await writeFileAtomically(firstMateMemoryPath(liveDir), normalized);
            await writeFileAtomically(projectLastValidPath(liveDir), normalized);
          }
          for (const { hash } of item.privateHandoffs) {
            const handoff = await readTextIfRegularFile(projectHandoffPath(stagedDir, hash));
            if (handoff !== undefined)
              await writeFileAtomically(projectHandoffPath(liveDir, hash), handoff);
          }
          if (item.uncertainEntries.length > 0) {
            await writeFileAtomically(
              projectPrivateArchivePath(liveDir),
              await readFile(projectPrivateArchivePath(stagedDir), 'utf8'),
            );
          }
        }

        registry.entries[item.projectId] = {
          projectId: item.projectId,
          segment: item.targetSegment,
          createdAt: Object.hasOwn(registry.entries, item.projectId)
            ? registry.entries[item.projectId].createdAt
            : item.createdAt,
          updatedAt: now,
        };
        await writeProjectRegistry(plan.projectsRoot, registry);
        await markCommitted(commitKey);
      }

      if (plan.unassigned.length > 0 && !committedItems.has('unassigned')) {
        const liveUnassignedDir = join(plan.projectsRoot, UNASSIGNED_DIR);
        await mkdir(liveUnassignedDir, { recursive: true, mode: 0o700 });
        await assertDirectoryWithinRoot(liveUnassignedDir, plan.projectsRoot);
        const stagedUnassigned = await readFile(unassignedArchivePath(stagedProjectsDir), 'utf8');
        await writeFileAtomically(unassignedArchivePath(plan.projectsRoot), stagedUnassigned);
        await markCommitted('unassigned');
      }

      await options.liveProjects?.refreshFirstMateRegistry();
    },

    async retireSource(plan, backupDir) {
      for (const item of plan.projects) {
        if (item.overLimit) continue;
        const retiredHandoffs = item.privateHandoffs.map((h) => h.fileName);
        if (item.uncertainEntries.some(({ source }) => source === 'notes/from-memory.md')) {
          const legacy = join(item.legacyProjectDir, LEGACY_FROM_MEMORY_REL);
          const backup = join(backupDir, 'projects', item.projectId, LEGACY_FROM_MEMORY_REL);
          const current = await readTextIfRegularFile(legacy);
          // Lines added since the backup stay where they are.
          if (current === (await readTextIfRegularFile(backup)))
            retiredHandoffs.push('from-memory.md');
        }
        if (item.migratedLeadRules.length === 0 && retiredHandoffs.length === 0) continue;

        if (options.liveProjects) {
          await options.liveProjects.retireLegacyLeadMemory(
            item.projectId,
            item.migratedLeadRules,
            retiredHandoffs,
          );
          continue;
        }

        // Offline retirement: remove only the migrated Lead instructions, preserving Rules/Decisions/Routing.
        if (item.sourceTeamPath && item.migratedLeadRules.length > 0) {
          const currentTeam = await readTextIfRegularFile(item.sourceTeamPath);
          if (currentTeam !== undefined) {
            const parsed = parseTeam(currentTeam);
            if (parsed.ok) {
              const migratedSet = new Set(item.migratedLeadRules);
              const remaining = (parsed.value.leadRules ?? []).filter(
                (entry) => !migratedSet.has(entry),
              );
              const nextTeam =
                remaining.length > 0
                  ? setTeamSection(currentTeam, 'leadRules', remaining)
                  : renderTeam({
                      rules: parsed.value.rules,
                      decisions: parsed.value.decisions,
                      routing: parsed.value.routing,
                    });
              if (nextTeam !== currentTeam) {
                await writeFileAtomically(item.sourceTeamPath, nextTeam);
              }
            }
          }
        }
        for (const fileName of retiredHandoffs) {
          await rm(join(item.legacyProjectDir, 'notes', fileName), { force: true });
        }
      }
    },

    async rollback({ plan, backupDir, committedItems }) {
      if (!plan) return;
      const registry = (await readProjectRegistry(plan.projectsRoot)) ?? emptyProjectRegistry();
      // 1. Restore every backed-up legacy TEAM.md and handoff note verbatim (verifying SHA-256).
      if (backupDir && existsSync(join(backupDir, 'manifest.json'))) {
        const manifest = JSON.parse(
          await readFile(join(backupDir, 'manifest.json'), 'utf8'),
        ) as BackupManifest;
        const overLimit = new Set(
          plan.projects.filter((item) => item.overLimit).map((item) => item.projectId),
        );
        const restoredByProject = new Map<
          string,
          { team?: string; handoffs: { fileName: string; content: string }[] }
        >();

        for (const entry of manifest.files) {
          const backupPath = join(backupDir, entry.relPath);
          if (!existsSync(backupPath)) continue;
          const actual = await fileSha256(backupPath);
          if (actual !== entry.sha256) {
            throw new Error(`Rollback backup verification failed for ${entry.relPath}.`);
          }
          if (entry.relPath.startsWith('dedicated-before')) continue;
          const content = await readFile(backupPath, 'utf8');
          const relParts = entry.relPath.split(/[/\\]/);
          if (relParts[0] === 'projects' && relParts[1]) {
            const projectId = relParts[1];
            // Sources are untouched until every target is committed.
            if (!committedItems.includes(`project:${projectId}`) || overLimit.has(projectId))
              continue;
            const bucket = restoredByProject.get(projectId) ?? { handoffs: [] };
            if (relParts[2] === 'TEAM.md') {
              bucket.team = restoreLeadRules(
                await readTextIfRegularFile(entry.sourcePath),
                content,
              );
            } else if (
              relParts[2] === 'notes' &&
              relParts[3] &&
              (LEGACY_HANDOFF_FILE.test(relParts[3]) || relParts[3] === 'from-memory.md')
            ) {
              // Tidying may have written new lines to this history since.
              const added = (await readTextIfRegularFile(entry.sourcePath)) ?? '';
              bucket.handoffs.push({
                fileName: relParts[3],
                content: added.includes(content.trimEnd()) ? added : `${content}${added}`,
              });
            } else {
              await mkdir(dirname(entry.sourcePath), { recursive: true, mode: 0o700 });
              await writeFileAtomically(entry.sourcePath, content);
            }
            restoredByProject.set(projectId, bucket);
          }
        }

        for (const [projectId, bucket] of restoredByProject) {
          if (options.liveProjects) {
            await options.liveProjects.restoreLegacyFiles(projectId, bucket.team, bucket.handoffs);
          } else {
            const legacyDir = join(plan.projectsDataDir, projectId);
            if (bucket.team !== undefined) {
              await writeFileAtomically(join(legacyDir, 'TEAM.md'), bucket.team);
            }
            for (const handoff of bucket.handoffs) {
              await writeFileAtomically(
                join(legacyDir, 'notes', handoff.fileName),
                handoff.content,
              );
            }
          }
        }
      }

      // 2. Move new directories into the backup. Undo this migration's writes in older ones.
      const newlyAllocated = new Set(plan.newlyAllocatedProjectIds);
      for (const item of plan.projects) {
        const targetDir = currentTargetDir(plan, item, registry);
        if (!existsSync(targetDir)) continue;
        try {
          await assertDirectoryWithinRoot(targetDir, plan.projectsRoot);
          await verifyOwnerMarker(targetDir, PROJECT_OWNER_MARKER_REL, {
            kind: 'project',
            id: item.projectId,
            channel: plan.channel,
            instanceId: plan.instanceId,
          });
        } catch {
          continue;
        }
        if (newlyAllocated.has(item.projectId) && backupDir) {
          const undone = join(backupDir, 'undone');
          await mkdir(undone, { recursive: true, mode: 0o700 });
          await rename(targetDir, join(undone, item.projectId));
          Reflect.deleteProperty(registry.entries, item.projectId);
          continue;
        }
        const before = join(backupDir ?? '', 'dedicated-before', item.projectId);
        const memory = await readTextIfRegularFile(firstMateMemoryPath(targetDir));
        // An edit made since the migration is newer than the backup.
        if (!item.overLimit && memory !== undefined && memory === item.candidateMemory) {
          const previous = await readTextIfRegularFile(join(before, FIRST_MATE_MEMORY_FILE));
          for (const file of [firstMateMemoryPath(targetDir), projectLastValidPath(targetDir)]) {
            if (previous === undefined) await rm(file, { force: true });
            else await writeFileAtomically(file, previous);
          }
        }
        const archive = await readTextIfRegularFile(join(before, ARCHIVE_BACKUP));
        if (archive === undefined) await rm(projectPrivateArchivePath(targetDir), { force: true });
        else await writeFileAtomically(projectPrivateArchivePath(targetDir), archive);
        for (const handoff of item.privateHandoffs) {
          await rm(projectHandoffPath(targetDir, handoff.hash), { force: true });
        }
      }

      if (plan.unassigned.length > 0) {
        await rm(unassignedArchivePath(plan.projectsRoot), { force: true }).catch(() => undefined);
      }

      await writeProjectRegistry(plan.projectsRoot, registry);
      await options.liveProjects?.refreshFirstMateRegistry();
    },
  };
}

/**
 * Runs or resumes staged legacy Project memory migration via `StagedMigrator`.
 * Preserves running Projects (no downtime), preserves uncertain & over-limit entries privately,
 * and leaves an immutable backup for undo or downgrade.
 */
export async function migrateProjectMemoryToDedicatedRoot(
  options: ProjectMemoryMigrationOptions,
): Promise<MigrationRunResult<ProjectMemoryMigrationPlan>> {
  const resolution = resolveDedicatedRoot({
    ...options,
    profileDir: options.profileDir ?? dirname(options.projectsDataDir),
  });
  const ownedLease = options.lease ? undefined : await acquireDedicatedRootLock(resolution);
  try {
    const migrator = new StagedMigrator(
      resolution.root,
      createProjectMigrationDriver(options),
      projectMigrationScope(options.projectId),
    );
    const existing = await migrator.readCheckpoint();
    if (existing?.stage === 'completed') {
      const check = await inspectLegacyMigrationPlan(options);
      if (
        check.needed &&
        check.plan.projects.some(
          (item) =>
            item.privateHandoffs.length > 0 ||
            (!item.overLimit && item.migratedLeadRules.length > 0),
        )
      ) {
        // Re-upgrade after downgrade or newly added legacy project: start a fresh staged run
        // while leaving the prior backup directory untouched on disk.
        await rm(
          migrationStatePath(resolution.root, 'project', projectMigrationScope(options.projectId)),
          { force: true },
        );
      }
    }
    if (
      existing?.plan &&
      ['backup', 'stage', 'verify', 'commit'].includes(existing.stage) &&
      existing.committedItems.length === 0
    ) {
      // Nothing is published yet, so memory edited since the interruption starts a new plan.
      const { plan } = await inspectLegacyMigrationPlan(options);
      const versions = (items: LegacyProjectMigrationItem[]) =>
        JSON.stringify(
          items.map((item) => [item.projectId, item.sourceTeamVersion, item.targetVersion]),
        );
      if (versions(plan.projects) !== versions(existing.plan.projects))
        await migrator.rollback(options.hooks, 'Project memory changed after an interruption');
    }
    return await migrator.runOrResume({
      hooks: options.hooks,
      rollbackOnError: options.rollbackOnError ?? false,
    });
  } finally {
    await ownedLease?.release();
  }
}

/**
 * Explicitly undoes a completed (or interrupted) legacy Project memory migration,
 * restoring legacy `TEAM.md` and handoff structure verbatim without losing any data.
 */
export async function undoProjectMemoryMigration(
  options: ProjectMemoryMigrationOptions,
): Promise<FirstMateMigrationOutcome> {
  const resolution = resolveDedicatedRoot({
    ...options,
    profileDir: options.profileDir ?? dirname(options.projectsDataDir),
  });
  const ownedLease = options.lease ? undefined : await acquireDedicatedRootLock(resolution);
  try {
    const migrator = new StagedMigrator(
      resolution.root,
      createProjectMigrationDriver(options),
      projectMigrationScope(options.projectId),
    );
    const previous = await migrator.readCheckpoint();
    if (previous?.stage === 'completed' && previous.plan) {
      const registry = await readProjectRegistry(join(resolution.root, 'project'));
      for (const item of previous.plan.projects) {
        const targetDir = currentTargetDir(previous.plan, item, registry);
        const target = await readStrictFirstMateFile(firstMateMemoryPath(targetDir), targetDir);
        const expected =
          !item.overLimit && item.candidateMemory.trim()
            ? fileVersion(item.candidateMemory)
            : item.targetVersion;
        if (target?.version !== expected) {
          throw new Error(
            'First Mate memory was edited after migration. The newer version was preserved. Export a private backup instead.',
          );
        }
      }
    }
    const checkpoint = await migrator.rollback(options.hooks, 'User requested migration undo');
    const restoredProjects = checkpoint.plan?.projects.length ?? 0;
    return {
      status: 'undone',
      migratedProjects: 0,
      skippedOverLimitProjects: 0,
      preservedUncertainCount: 0,
      restoredProjects,
      ...(checkpoint.backupDir
        ? { backupDisplayPath: displayDedicatedPath(checkpoint.backupDir, options.home) }
        : {}),
    };
  } finally {
    await ownedLease?.release();
  }
}

/**
 * Downgrades migrated Project FirstMateMemory.md data back to the legacy layout so an older
 * DROIDEX version can resume without losing post-migration edits or archived entries.
 */
export async function downgradeProjectMemoryToLegacy(
  options: ProjectMemoryDowngradeOptions,
): Promise<FirstMateMigrationOutcome> {
  const resolution = resolveDedicatedRoot({
    ...options,
    profileDir: options.profileDir ?? dirname(options.projectsDataDir),
  });
  const projectsRoot = join(resolution.root, 'project');
  const restoreLeadInstructions = options.restoreLeadInstructions ?? false;
  const ownedLease = options.lease ? undefined : await acquireDedicatedRootLock(resolution);
  try {
    const registry = await readProjectRegistry(projectsRoot);
    const snapshotDir = join(
      resolution.root,
      '.migration',
      `project-downgrade-${String(Date.now())}`,
    );
    await mkdir(snapshotDir, { recursive: true, mode: 0o700 });

    let restoredProjects = 0;
    let preservedUncertainCount = 0;

    if (registry) {
      for (const entry of Object.values(registry.entries)) {
        if (options.projectId && options.projectId !== entry.projectId) continue;
        const projectDir = join(projectsRoot, entry.segment);
        if (!existsSync(projectDir)) continue;
        await assertDirectoryWithinRoot(projectDir, projectsRoot);
        await verifyOwnerMarker(projectDir, PROJECT_OWNER_MARKER_REL, {
          kind: 'project',
          id: entry.projectId,
          channel: resolution.channel,
          instanceId: resolution.instanceId,
        });

        const memoryFile = firstMateMemoryPath(projectDir);
        const memory = await readStrictFirstMateFile(memoryFile, projectDir).catch(() => undefined);
        const projectSnapDir = join(snapshotDir, 'projects', entry.projectId);
        await mkdir(projectSnapDir, { recursive: true, mode: 0o700 });

        if (memory && memory.content.trim()) {
          await writeFileAtomically(join(projectSnapDir, FIRST_MATE_MEMORY_FILE), memory.content);
          if (restoreLeadInstructions) {
            const teamPath = join(options.projectsDataDir, entry.projectId, 'TEAM.md');
            const teamRaw = await readTextIfRegularFile(teamPath);
            if (teamRaw !== undefined) {
              const parsed = parseTeam(teamRaw);
              if (parsed.ok) {
                const rulesToRestore = parseFirstMateMemoryBackToLeadRules(memory.content);
                const merged = [
                  ...(parsed.value.leadRules ?? []),
                  ...rulesToRestore.filter(
                    (line) => !(parsed.value.leadRules ?? []).includes(line),
                  ),
                ];
                const nextTeam = setTeamSection(teamRaw, 'leadRules', merged);
                if (options.liveProjects) {
                  await options.liveProjects.restoreLegacyFiles(entry.projectId, nextTeam, []);
                } else {
                  await writeFileAtomically(teamPath, nextTeam);
                }
                restoredProjects += 1;
              }
            }
          } else {
            restoredProjects += 1;
          }
        }

        const privateArchive = projectPrivateArchivePath(projectDir);
        if (existsSync(privateArchive)) {
          await assertRegularFileWithin(privateArchive, projectDir);
          const raw = await readFile(privateArchive, 'utf8');
          const parsed = JSON.parse(raw) as { entries?: unknown[] };
          preservedUncertainCount += parsed.entries?.length ?? 0;
          await writeFileAtomically(join(projectSnapDir, 'private-archive.json'), raw);
        }
      }
    }

    const unassignedPath = unassignedArchivePath(projectsRoot);
    if (!options.projectId && existsSync(unassignedPath)) {
      const unassignedDir = join(projectsRoot, UNASSIGNED_DIR);
      await assertDirectoryWithinRoot(unassignedDir, projectsRoot);
      await assertRegularFileWithin(unassignedPath, unassignedDir);
      const raw = await readFile(unassignedPath, 'utf8');
      const parsed = JSON.parse(raw) as { entries?: unknown[] };
      preservedUncertainCount += parsed.entries?.length ?? 0;
      await writeFileAtomically(join(snapshotDir, 'unassigned-memory.json'), raw);
    }

    return {
      status: 'downgraded',
      migratedProjects: 0,
      skippedOverLimitProjects: 0,
      preservedUncertainCount,
      restoredProjects,
      backupDisplayPath: displayDedicatedPath(snapshotDir, options.home),
    };
  } finally {
    await ownedLease?.release();
  }
}

/** Converts a `StagedMigrator` run result into a protocol-safe `FirstMateMigrationOutcome`. */
export function toMigrationOutcome(
  result: MigrationRunResult<ProjectMemoryMigrationPlan>,
  home?: string,
): FirstMateMigrationOutcome {
  if (result.status === 'not-needed') {
    return {
      status: 'not-needed',
      migratedProjects: 0,
      skippedOverLimitProjects: 0,
      preservedUncertainCount: 0,
    };
  }
  const plan = result.checkpoint.plan;
  const migratedProjects = plan?.projects.filter((p) => !p.overLimit).length ?? 0;
  const skippedOverLimitProjects = plan?.projects.filter((p) => p.overLimit).length ?? 0;
  const preservedUncertainCount =
    (plan?.unassigned.length ?? 0) +
    (plan?.projects.reduce((sum, item) => sum + item.uncertainEntries.length, 0) ?? 0);
  const backupDisplayPath = result.checkpoint.backupDir
    ? displayDedicatedPath(result.checkpoint.backupDir, home)
    : undefined;

  if (result.status === 'rolled-back') {
    return {
      status: 'rolled-back',
      migratedProjects: 0,
      skippedOverLimitProjects,
      preservedUncertainCount,
      ...(backupDisplayPath ? { backupDisplayPath } : {}),
      error: result.error,
    };
  }

  return {
    status: result.status,
    migratedProjects,
    skippedOverLimitProjects,
    preservedUncertainCount,
    ...(backupDisplayPath ? { backupDisplayPath } : {}),
  };
}
