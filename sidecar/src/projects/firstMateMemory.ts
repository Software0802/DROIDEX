import { open, readFile } from 'node:fs/promises';
import {
  FIRST_MATE_MEMORY_MAX_CHARS,
  countFirstMateMemoryChars,
  normalizeFirstMateMemoryText,
  type FirstMateMemoryView,
} from '@droidex/protocol';
import { assertRegularFileWithin, migrationStatePath } from '../dedicatedDir/index.js';
import { errMsg } from '../errors.js';
import { writeFileAtomically } from './atomicWrite.js';
import { parseTeam, renderTeam, setTeamSection } from './formats.js';
import {
  FIRST_MATE_MEMORY_FILE,
  ProjectFirstMateDirectory,
  firstMateMemoryPath,
  projectHandoffPath,
  projectLastValidPath,
  projectMigrationScope,
  type ProjectFirstMateDirectoryOptions,
} from './firstMateDirectory.js';
import { fileVersion, type ProjectFolder } from './projectFolder.js';
import type { ProjectRecord } from './types.js';

/** Hard byte cap before decoding `FirstMateMemory.md` so adversarial huge files never OOM. */
export const MAX_FIRST_MATE_READ_BYTES = 64 * 1024;
export const EMPTY_FIRST_MATE_VERSION = fileVersion('');

const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class FirstMateMemoryLimitError extends Error {
  readonly code = 'FIRST_MATE_MEMORY_LIMIT_EXCEEDED';

  constructor(
    readonly chars: number,
    readonly maxChars: number = FIRST_MATE_MEMORY_MAX_CHARS,
  ) {
    super(
      `${FIRST_MATE_MEMORY_FILE} exceeds the ${maxChars.toLocaleString()}-character limit (${chars.toLocaleString()} / ${maxChars.toLocaleString()} Unicode characters, including headings, spaces, and newlines). Not saved and not truncated; the previous valid version was preserved.`,
    );
    this.name = 'FirstMateMemoryLimitError';
  }
}

export class FirstMateMemoryInvalidError extends Error {
  readonly code = 'FIRST_MATE_MEMORY_INVALID';

  constructor(message: string) {
    super(message);
    this.name = 'FirstMateMemoryInvalidError';
  }
}

/**
 * Normalizes line endings to LF and enforces the exact 2,000 Unicode code-point ceiling
 * (headings, Markdown syntax, spaces, newlines, CJK, and surrogate-pair emoji all counted).
 * Throws `FirstMateMemoryLimitError` when `chars > 2000`; NEVER truncates.
 */
export function validateFirstMateMemoryContent(text: string): {
  normalized: string;
  chars: number;
} {
  if (/[\uD800-\uDFFF]/u.test(text)) {
    throw new FirstMateMemoryInvalidError('First Mate memory contains invalid Unicode text.');
  }
  const normalized = normalizeFirstMateMemoryText(text);
  const chars = countFirstMateMemoryChars(normalized);
  if (chars > FIRST_MATE_MEMORY_MAX_CHARS) {
    throw new FirstMateMemoryLimitError(chars, FIRST_MATE_MEMORY_MAX_CHARS);
  }
  return { normalized, chars };
}

/** Reads a regular file with a hard byte ceiling and strict fatal UTF-8 decoding. */
export async function readStrictFirstMateFile(
  filePath: string,
  entityDir: string,
): Promise<{ content: string; version: string; chars: number } | undefined> {
  try {
    await assertRegularFileWithin(filePath, entityDir);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  const file = await open(filePath, 'r');
  let decoded: string;
  try {
    const size = (await file.stat()).size;
    if (size > MAX_FIRST_MATE_READ_BYTES) {
      throw new FirstMateMemoryInvalidError(
        `${FIRST_MATE_MEMORY_FILE} exceeds the maximum readable file size.`,
      );
    }
    const buffer = Buffer.alloc(size + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== size) {
      throw new FirstMateMemoryInvalidError(`${FIRST_MATE_MEMORY_FILE} changed while being read.`);
    }
    try {
      decoded = STRICT_UTF8.decode(buffer.subarray(0, bytesRead));
    } catch {
      throw new FirstMateMemoryInvalidError(`${FIRST_MATE_MEMORY_FILE} is not valid UTF-8 text.`);
    }
  } finally {
    await file.close();
  }
  const { normalized, chars } = validateFirstMateMemoryContent(decoded);
  return { content: normalized, version: fileVersion(normalized), chars };
}

/** Renders the lead-only start injection block WITHOUT including any filesystem path. */
export function renderFirstMateLeadSection(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return '';
  return `## First Mate Memory\n\n${content}`;
}

export interface FirstMateMemoryPort {
  change<T>(edit: () => Promise<T>): Promise<T>;
  record(id: string): Readonly<ProjectRecord>;
  leadRecord(id: string): Readonly<ProjectRecord>;
  find(id: string): Readonly<ProjectRecord> | undefined;
  folder: ProjectFolder;
}

export interface FirstMateLeadReadResult {
  content: string;
  version: string;
  chars: number;
  fallbackToLastValid?: boolean;
}

/**
 * Single authorized owner for each Project's private `FirstMateMemory.md` and lead-private
 * handoff notes. Enforces strict ownership, symlink checks, fatal UTF-8 decoding, exact
 * 2,000 Unicode code-point limits without truncation, and optimistic version checks.
 */
export class FirstMateMemoryStore {
  constructor(
    readonly directory: ProjectFirstMateDirectory,
    private readonly port: FirstMateMemoryPort,
  ) {}

  static async open(
    options: ProjectFirstMateDirectoryOptions,
    port: FirstMateMemoryPort,
  ): Promise<FirstMateMemoryStore> {
    const directory = await ProjectFirstMateDirectory.open(options);
    return new FirstMateMemoryStore(directory, port);
  }

  /**
   * Reads `FirstMateMemory.md` exclusively for the active Project lead.
   * Re-checks `checkCurrent` before and after every async boundary.
   * Never exposes filesystem paths, and never injects invalid or >2000-char text.
   */
  async readForLead(
    projectId: string,
    checkCurrent?: () => void,
  ): Promise<FirstMateLeadReadResult | undefined> {
    checkCurrent?.();
    const record = this.port.find(projectId);
    if (!record || record.archivedAt !== undefined) return undefined;
    await this.directory.refreshRegistry();
    checkCurrent?.();
    const projectDir = this.directory.projectDirOf(projectId);
    if (!projectDir) return undefined;
    await this.directory.verifyProjectDirectory(projectId, projectDir);
    checkCurrent?.();
    const primaryPath = firstMateMemoryPath(projectDir);
    try {
      const read = await readStrictFirstMateFile(primaryPath, projectDir);
      checkCurrent?.();
      if (!read || !read.content.trim()) return undefined;
      return read;
    } catch (error) {
      if (
        !(error instanceof FirstMateMemoryLimitError) &&
        !(error instanceof FirstMateMemoryInvalidError)
      ) {
        throw error;
      }
      // On-disk file was externally modified past 2,000 chars or corrupted: NEVER inject or
      // truncate it; fall back to the last verified valid snapshot if present and valid.
      const fallback = await readStrictFirstMateFile(
        projectLastValidPath(projectDir),
        projectDir,
      ).catch(() => undefined);
      checkCurrent?.();
      if (!fallback || !fallback.content.trim()) return undefined;
      return { ...fallback, fallbackToLastValid: true };
    }
  }

  /**
   * Validates that the current on-disk `FirstMateMemory.md` (if present) is owned, valid UTF-8,
   * and within the 2,000 Unicode code-point ceiling before periodic rotation proceeds.
   */
  async validateForRotation(
    projectId: string,
    checkCurrent?: () => void,
  ): Promise<{ content: string; version: string; chars: number }> {
    checkCurrent?.();
    this.port.leadRecord(projectId);
    await this.directory.refreshRegistry();
    checkCurrent?.();
    const projectDir = this.directory.projectDirOf(projectId);
    if (!projectDir) {
      return { content: '', version: EMPTY_FIRST_MATE_VERSION, chars: 0 };
    }
    await this.directory.verifyProjectDirectory(projectId, projectDir);
    checkCurrent?.();
    const read = await readStrictFirstMateFile(firstMateMemoryPath(projectDir), projectDir);
    checkCurrent?.();
    return read ?? { content: '', version: EMPTY_FIRST_MATE_VERSION, chars: 0 };
  }

  /**
   * Reads the user-facing Project Memory Settings view (never called by workers, Bots,
   * ordinary chats, or other Projects).
   */
  async readForUser(
    projectId: string,
    options?: { migrationNeeded?: boolean },
  ): Promise<FirstMateMemoryView> {
    const record = this.port.record(projectId);
    await this.directory.refreshRegistry();
    const displayPath = this.directory.displayFirstMatePath(projectId, record.name);
    const projectDir = this.directory.projectDirOf(projectId);
    const migrationStage = await this.migrationStage(projectId);
    const canUndoMigration = migrationStage === 'completed';
    const migrationNeeded =
      options?.migrationNeeded ||
      (migrationStage !== undefined &&
        migrationStage !== 'completed' &&
        migrationStage !== 'rolled_back');
    if (!projectDir) {
      return {
        content: '',
        version: EMPTY_FIRST_MATE_VERSION,
        chars: 0,
        maxChars: FIRST_MATE_MEMORY_MAX_CHARS,
        displayPath,
        ...(canUndoMigration ? { canUndoMigration: true } : {}),
        ...(migrationNeeded ? { migrationNeeded: true } : {}),
      };
    }

    let content = '';
    let version = EMPTY_FIRST_MATE_VERSION;
    let chars = 0;
    let problem: string | undefined;
    try {
      await this.directory.verifyProjectDirectory(projectId, projectDir);
      const primary = firstMateMemoryPath(projectDir);
      try {
        const read = await readStrictFirstMateFile(primary, projectDir);
        if (read) {
          content = read.content;
          version = read.version;
          chars = read.chars;
        }
      } catch (error) {
        problem = errMsg(error);
        const fallback = await readStrictFirstMateFile(
          projectLastValidPath(projectDir),
          projectDir,
        ).catch(() => undefined);
        if (fallback) {
          content = fallback.content;
          version = fallback.version;
          chars = fallback.chars;
        }
      }
    } catch (error) {
      problem = errMsg(error);
    }

    const privateArchive = await this.directory
      .readPrivateArchive(projectId)
      .catch(() => undefined);
    const privateArchiveCount = privateArchive?.entries.length ?? 0;

    return {
      content,
      version,
      chars,
      maxChars: FIRST_MATE_MEMORY_MAX_CHARS,
      displayPath,
      ...(problem ? { problem } : {}),
      ...(privateArchiveCount > 0 ? { privateArchiveCount } : {}),
      ...(canUndoMigration ? { canUndoMigration: true } : {}),
      ...(migrationNeeded ? { migrationNeeded: true } : {}),
    };
  }

  /**
   * Validates and atomically persists `FirstMateMemory.md` and `.state/last-valid.md`.
   * Rejects any content exceeding 2,000 Unicode code points WITHOUT modifying or truncating
   * the previous valid file on disk.
   */
  write(
    projectId: string,
    content: string,
    options?: { baseVersion?: string; checkCurrent?: () => void },
  ): Promise<{ content: string; version: string; chars: number }> {
    return this.port.change(async () => {
      options?.checkCurrent?.();
      const record = this.port.leadRecord(projectId);
      // Enforce the exact 2,000-character limit BEFORE touching disk or allocating anything.
      const { normalized, chars } = validateFirstMateMemoryContent(content);
      const { projectDir } = await this.directory.allocateProjectDirectory(projectId, record.name);
      return this.directory.runUnderWriteLock(async () => {
        options?.checkCurrent?.();
        await this.directory.verifyProjectDirectory(projectId, projectDir);
        const filePath = firstMateMemoryPath(projectDir);
        const lastValidPath = projectLastValidPath(projectDir);
        let existingVersion = EMPTY_FIRST_MATE_VERSION;
        try {
          const existing = await readStrictFirstMateFile(filePath, projectDir);
          existingVersion = existing?.version ?? EMPTY_FIRST_MATE_VERSION;
        } catch (error) {
          if (
            !(
              error instanceof FirstMateMemoryInvalidError ||
              error instanceof FirstMateMemoryLimitError
            )
          ) {
            throw error;
          }
          const fallback = await readStrictFirstMateFile(lastValidPath, projectDir).catch(
            () => undefined,
          );
          existingVersion = fallback?.version ?? EMPTY_FIRST_MATE_VERSION;
        }
        if (options?.baseVersion !== undefined && options.baseVersion !== existingVersion) {
          throw new Error(
            `${FIRST_MATE_MEMORY_FILE} changed since you read it; reload and try again.`,
          );
        }
        const version = fileVersion(normalized);
        await writeFileAtomically(filePath, normalized, options?.checkCurrent);
        await writeFileAtomically(lastValidPath, normalized);
        return { content: normalized, version, chars };
      });
    });
  }

  /**
   * Stores a lead-private rotation handoff note inside `<projectDedicatedDir>/.state/`.
   * Never writes into shared `notes/`, so workers/Bots/other Projects can never read it.
   */
  async savePrivateHandoff(
    projectId: string,
    hash: string,
    content?: string,
    checkCurrent?: () => void,
  ): Promise<string | undefined> {
    checkCurrent?.();
    const record = this.port.leadRecord(projectId);
    const existing = await this.readPrivateHandoff(projectId, hash);
    checkCurrent?.();
    if (existing !== undefined || content === undefined) return existing;
    const { projectDir } = await this.directory.allocateProjectDirectory(projectId, record.name);
    await this.directory.runUnderWriteLock(async () => {
      checkCurrent?.();
      await this.directory.verifyProjectDirectory(projectId, projectDir);
      await writeFileAtomically(projectHandoffPath(projectDir, hash), content, checkCurrent);
    });
    return content;
  }

  /** Reads a lead-private rotation handoff note from `<projectDedicatedDir>/.state/`. */
  async readPrivateHandoff(projectId: string, hash: string): Promise<string | undefined> {
    await this.directory.refreshRegistry();
    const projectDir = this.directory.projectDirOf(projectId);
    if (!projectDir) return undefined;
    await this.directory.verifyProjectDirectory(projectId, projectDir);
    const file = projectHandoffPath(projectDir, hash);
    try {
      await assertRegularFileWithin(file, projectDir);
      return await readFile(file, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  projectsDataDir(): string {
    return this.port.folder.rootDir();
  }

  runMigration<T>(
    edit: (port: ReturnType<FirstMateMemoryStore['liveMigrationPort']>) => Promise<T>,
  ) {
    return this.port.change(() => edit(this.liveMigrationPort(true)));
  }

  /** Coordinator port for zero-downtime live migration retirement and undo/downgrade restoration. */
  liveMigrationPort(inQueue = false) {
    const change = (edit: () => Promise<void>) => (inQueue ? edit() : this.port.change(edit));
    return {
      retireLegacyLeadMemory: async (
        projectId: string,
        migratedLeadRules: readonly string[],
        retiredHandoffFiles: readonly string[],
      ) => {
        await change(async () => {
          if (!this.port.find(projectId)) return;
          if (migratedLeadRules.length > 0) {
            const file = await this.port.folder.readIfPresent(projectId, 'TEAM.md');
            if (file) {
              const parsed = parseTeam(file.content);
              if (parsed.ok) {
                const migratedSet = new Set(migratedLeadRules);
                const remaining = (parsed.value.leadRules ?? []).filter(
                  (entry) => !migratedSet.has(entry),
                );
                const nextTeam =
                  remaining.length > 0
                    ? setTeamSection(file.content, 'leadRules', remaining)
                    : renderTeam({
                        rules: parsed.value.rules,
                        decisions: parsed.value.decisions,
                        routing: parsed.value.routing,
                      });
                if (nextTeam !== file.content) {
                  await this.port.folder.put(projectId, 'TEAM.md', nextTeam);
                }
              }
            }
          }
          for (const fileName of retiredHandoffFiles) {
            await this.port.folder.restore(projectId, `notes/${fileName}`, undefined);
          }
        });
      },
      restoreLegacyFiles: async (
        projectId: string,
        teamContent: string | undefined,
        handoffNotes: readonly { fileName: string; content: string }[],
      ) => {
        await change(async () => {
          if (teamContent !== undefined) {
            await this.port.folder.restore(projectId, 'TEAM.md', teamContent);
          }
          for (const { fileName, content } of handoffNotes) {
            await this.port.folder.restore(projectId, `notes/${fileName}`, content);
          }
        });
      },
      refreshFirstMateRegistry: () => this.directory.refreshRegistry(),
    };
  }

  async onProjectCreated(projectId: string, name: string): Promise<void> {
    await this.directory.allocateProjectDirectory(projectId, name);
  }

  async onProjectRenamed(projectId: string, newName: string): Promise<void> {
    await this.directory.renameProjectDirectory(projectId, newName);
  }

  async onProjectDeleted(projectId: string): Promise<void> {
    await this.directory.deleteProjectDirectory(projectId);
  }

  private async migrationStage(projectId: string): Promise<string | undefined> {
    try {
      const raw = await readFile(
        migrationStatePath(
          this.directory.resolution.root,
          'project',
          projectMigrationScope(projectId),
        ),
        'utf8',
      );
      const parsed = JSON.parse(raw) as { stage?: string };
      return parsed.stage;
    } catch {
      return undefined;
    }
  }

  close(): Promise<void> {
    return this.directory.close();
  }
}
