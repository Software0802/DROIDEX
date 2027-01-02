import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { errMsg } from '../errors.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import type { DedicatedNamespace } from './roots.js';

export type MigrationStage =
  | 'preflight'
  | 'backup'
  | 'stage'
  | 'verify'
  | 'commit'
  | 'retire_source'
  | 'completed'
  | 'rolling_back'
  | 'rolled_back';

export interface MigrationCheckpoint<TPlan> {
  version: 1;
  namespace: DedicatedNamespace;
  runId: string;
  stage: MigrationStage;
  startedAt: number;
  updatedAt: number;
  plan?: TPlan;
  backupDir?: string;
  stagingDir?: string;
  /** Item keys durably committed during the `commit` stage so resume stays idempotent. */
  committedItems: string[];
  error?: string;
}

interface MigrationRollbackContext<TPlan> {
  plan?: TPlan;
  backupDir?: string;
  stagingDir?: string;
  committedItems: readonly string[];
}

/**
 * Namespace-specific migration steps plugged into `StagedMigrator`.
 * Implemented by B3 (Bot migration) and directly reusable by B4 (Project memory migration).
 */
export interface StagedMigrationDriver<TPlan> {
  namespace: DedicatedNamespace;
  /** Inspects legacy data and returns `{ needed: false }` when nothing needs migration. */
  preflight(): Promise<{ needed: false } | { needed: true; plan: TPlan }>;
  /** Copies all source artifacts into the immutable `backupDir`. Must be idempotent on retry. */
  backup(plan: TPlan, backupDir: string): Promise<void>;
  /** Transforms and writes target artifacts into the same-volume `stagingDir`. Must be idempotent. */
  stage(plan: TPlan, stagingDir: string): Promise<void>;
  /** Verifies staged outputs (hashes, schemas, single-owner invariants) before commit. */
  verify(plan: TPlan, stagingDir: string, backupDir: string): Promise<void>;
  /**
   * Publishes staged targets into the live dedicated namespace and writes its registry.
   * Call `markCommitted(itemKey)` after each target publishes so interruption mid-commit resumes cleanly.
   */
  commit(
    plan: TPlan,
    stagingDir: string,
    committedItems: ReadonlySet<string>,
    markCommitted: (itemKey: string) => Promise<void>,
  ): Promise<void>;
  /** Retires legacy active sources so only ONE canonical copy remains active. Must be idempotent. */
  retireSource(plan: TPlan, backupDir: string): Promise<void>;
  /** Restores legacy active sources from `backupDir` and removes partial published targets. */
  rollback(context: MigrationRollbackContext<TPlan>): Promise<void>;
}

export interface MigrationHooks {
  onBeforeStage?: (stage: MigrationStage) => void | Promise<void>;
  onAfterStage?: (stage: MigrationStage) => void | Promise<void>;
}

export interface MigrationRunOptions {
  hooks?: MigrationHooks;
  /**
   * When true (default), a non-interrupt failure triggers automatic rollback to legacy.
   * When false, leaves the checkpoint at the failed stage so the caller can inspect or resume.
   */
  rollbackOnError?: boolean;
}

/**
 * Thrown by tests (or a process abort) to simulate an abrupt crash/power loss mid-stage
 * WITHOUT triggering rollback, leaving the durable checkpoint ready to resume on next boot.
 */
export class MigrationInterruptedError extends Error {
  constructor(
    readonly stage: MigrationStage,
    message = `Migration interrupted at stage "${stage}".`,
  ) {
    super(message);
    this.name = 'MigrationInterruptedError';
  }
}

export type MigrationRunResult<TPlan> =
  | { status: 'not-needed' }
  | { status: 'already-completed'; checkpoint: MigrationCheckpoint<TPlan> }
  | { status: 'completed'; checkpoint: MigrationCheckpoint<TPlan>; resumedFrom?: MigrationStage }
  | { status: 'rolled-back'; checkpoint: MigrationCheckpoint<TPlan>; error: string };

const MIGRATION_DIR = '.migration';

function migrationDir(dedicatedRoot: string): string {
  return join(dedicatedRoot, MIGRATION_DIR);
}

export function migrationStatePath(
  dedicatedRoot: string,
  namespace: DedicatedNamespace,
  scope?: string,
): string {
  return join(migrationDir(dedicatedRoot), `${namespace}${scope ? `-${scope}` : ''}-state.json`);
}

/** Deletes a finished or interrupted migration with its backup and staging copies. */
export async function removeMigration(
  dedicatedRoot: string,
  namespace: DedicatedNamespace,
  scope?: string,
): Promise<void> {
  const stateFile = migrationStatePath(dedicatedRoot, namespace, scope);
  let checkpoint: MigrationCheckpoint<unknown>;
  try {
    checkpoint = JSON.parse(await readFile(stateFile, 'utf8')) as MigrationCheckpoint<unknown>;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  for (const kind of ['backup', 'staging'])
    await rm(
      join(migrationDir(dedicatedRoot), `${namespace}-${kind}-${basename(checkpoint.runId)}`),
      { recursive: true, force: true },
    );
  await rm(stateFile, { force: true });
}

/**
 * Generic staged, checkpointed, crash-resumable, rollback-capable migrator.
 * Owns `<dedicatedRoot>/.migration/<namespace>-state.json`, backup/staging folders,
 * stage transitions, crash recovery, and clean rollback.
 */
export class StagedMigrator<TPlan> {
  private readonly stateFile: string;
  private readonly workRoot: string;

  constructor(
    private readonly dedicatedRoot: string,
    private readonly driver: StagedMigrationDriver<TPlan>,
    scope?: string,
  ) {
    this.workRoot = migrationDir(dedicatedRoot);
    this.stateFile = migrationStatePath(dedicatedRoot, driver.namespace, scope);
  }

  async readCheckpoint(): Promise<MigrationCheckpoint<TPlan> | undefined> {
    try {
      const raw = await readFile(this.stateFile, 'utf8');
      return JSON.parse(raw) as MigrationCheckpoint<TPlan>;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async saveCheckpoint(checkpoint: MigrationCheckpoint<TPlan>): Promise<void> {
    checkpoint.updatedAt = Date.now();
    await mkdir(this.workRoot, { recursive: true, mode: 0o700 });
    await writeFileAtomically(this.stateFile, `${JSON.stringify(checkpoint, null, 2)}\n`);
  }

  /**
   * Runs a fresh migration or automatically resumes an interrupted one from its
   * last durable checkpoint. If an interrupted rollback was in flight, finishes it.
   */
  async runOrResume(options: MigrationRunOptions = {}): Promise<MigrationRunResult<TPlan>> {
    const rollbackOnError = options.rollbackOnError ?? true;
    const hooks = options.hooks;
    const existing = await this.readCheckpoint();

    if (existing?.stage === 'completed') {
      return { status: 'already-completed', checkpoint: existing };
    }
    if (existing?.stage === 'rolling_back') {
      const rolled = await this.finishRollback(
        existing,
        existing.error ?? 'Resumed rollback',
        hooks,
      );
      return { status: 'rolled-back', checkpoint: rolled, error: rolled.error ?? 'Rolled back' };
    }

    let checkpoint: MigrationCheckpoint<TPlan>;
    let resumedFrom: MigrationStage | undefined;

    if (existing && existing.stage !== 'rolled_back') {
      checkpoint = existing;
      resumedFrom = existing.stage;
    } else {
      const runId = `${String(Date.now())}-${randomUUID().slice(0, 8)}`;
      checkpoint = {
        version: 1,
        namespace: this.driver.namespace,
        runId,
        stage: 'preflight',
        startedAt: Date.now(),
        updatedAt: Date.now(),
        backupDir: join(this.workRoot, `${this.driver.namespace}-backup-${runId}`),
        stagingDir: join(this.workRoot, `${this.driver.namespace}-staging-${runId}`),
        committedItems: [],
      };
    }

    try {
      if (checkpoint.stage === 'preflight') {
        await hooks?.onBeforeStage?.('preflight');
        const preflight = await this.driver.preflight();
        if (!preflight.needed) {
          // Leave no stale checkpoint when no legacy data exists to migrate.
          await rm(this.stateFile, { force: true }).catch(() => undefined);
          return { status: 'not-needed' };
        }
        checkpoint.plan = preflight.plan;
        await this.saveCheckpoint(checkpoint);
        await hooks?.onAfterStage?.('preflight');
        checkpoint.stage = 'backup';
        await this.saveCheckpoint(checkpoint);
      }

      const plan = checkpoint.plan;
      const backupDir = checkpoint.backupDir;
      const stagingDir = checkpoint.stagingDir;
      if (!plan || !backupDir || !stagingDir) {
        throw new Error('Migration checkpoint is missing plan or workspace directories.');
      }

      if (checkpoint.stage === 'backup') {
        await hooks?.onBeforeStage?.('backup');
        // Rebuild backup cleanly if a prior attempt was interrupted mid-backup.
        await rm(backupDir, { recursive: true, force: true });
        await mkdir(backupDir, { recursive: true, mode: 0o700 });
        await this.driver.backup(plan, backupDir);
        await hooks?.onAfterStage?.('backup');
        checkpoint.stage = 'stage';
        await this.saveCheckpoint(checkpoint);
      }

      if (checkpoint.stage === 'stage') {
        await hooks?.onBeforeStage?.('stage');
        // Staging is deterministic and idempotent, so wipe partial staging before re-staging.
        await rm(stagingDir, { recursive: true, force: true });
        await mkdir(stagingDir, { recursive: true, mode: 0o700 });
        await this.driver.stage(plan, stagingDir);
        await hooks?.onAfterStage?.('stage');
        checkpoint.stage = 'verify';
        await this.saveCheckpoint(checkpoint);
      }

      if (checkpoint.stage === 'verify') {
        await hooks?.onBeforeStage?.('verify');
        await this.driver.verify(plan, stagingDir, backupDir);
        await hooks?.onAfterStage?.('verify');
        checkpoint.stage = 'commit';
        await this.saveCheckpoint(checkpoint);
      }

      if (checkpoint.stage === 'commit') {
        await hooks?.onBeforeStage?.('commit');
        const committed = new Set(checkpoint.committedItems);
        await this.driver.commit(plan, stagingDir, committed, async (itemKey) => {
          if (committed.has(itemKey)) return;
          committed.add(itemKey);
          checkpoint.committedItems = [...committed];
          await this.saveCheckpoint(checkpoint);
        });
        await hooks?.onAfterStage?.('commit');
        checkpoint.stage = 'retire_source';
        await this.saveCheckpoint(checkpoint);
      }

      if (checkpoint.stage === 'retire_source') {
        await hooks?.onBeforeStage?.('retire_source');
        await this.driver.retireSource(plan, backupDir);
        await hooks?.onAfterStage?.('retire_source');
        // Staging is no longer needed once retired; keep immutable backup for downgrade/audit.
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        checkpoint.stage = 'completed';
        delete checkpoint.error;
        await this.saveCheckpoint(checkpoint);
      }

      return {
        status: 'completed',
        checkpoint,
        ...(resumedFrom !== undefined ? { resumedFrom } : {}),
      };
    } catch (error) {
      if (error instanceof MigrationInterruptedError || !rollbackOnError) {
        throw error;
      }
      const message = errMsg(error);
      const rolled = await this.finishRollback(checkpoint, message, hooks);
      return { status: 'rolled-back', checkpoint: rolled, error: message };
    }
  }

  /** Explicitly rolls back an active or interrupted migration to the legacy layout. */
  async rollback(
    hooks?: MigrationHooks,
    reason = 'Explicit rollback',
  ): Promise<MigrationCheckpoint<TPlan>> {
    const existing = await this.readCheckpoint();
    if (!existing) {
      throw new Error(`No ${this.driver.namespace} migration checkpoint exists to roll back.`);
    }
    return this.finishRollback(existing, reason, hooks);
  }

  private async finishRollback(
    checkpoint: MigrationCheckpoint<TPlan>,
    reason: string,
    hooks?: MigrationHooks,
  ): Promise<MigrationCheckpoint<TPlan>> {
    checkpoint.stage = 'rolling_back';
    checkpoint.error = reason;
    await this.saveCheckpoint(checkpoint);
    await hooks?.onBeforeStage?.('rolling_back');
    await this.driver.rollback({
      plan: checkpoint.plan,
      backupDir: checkpoint.backupDir,
      stagingDir: checkpoint.stagingDir,
      committedItems: checkpoint.committedItems,
    });
    if (checkpoint.stagingDir) {
      await rm(checkpoint.stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
    await hooks?.onAfterStage?.('rolling_back');
    checkpoint.stage = 'rolled_back';
    checkpoint.committedItems = [];
    await this.saveCheckpoint(checkpoint);
    return checkpoint;
  }
}
