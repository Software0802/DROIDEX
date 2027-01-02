export {
  DedicatedRootLockError,
  acquireDedicatedRootLock,
  type DedicatedRootLease,
} from './lock.js';
export {
  MigrationInterruptedError,
  StagedMigrator,
  migrationStatePath,
  removeMigration,
  type MigrationHooks,
  type MigrationRunOptions,
  type MigrationRunResult,
  type MigrationStage,
  type StagedMigrationDriver,
} from './migration.js';
export {
  allocateDedicatedDirectory,
  candidateDirectoryName,
  directoryCollisionKey,
  isWindowsReservedName,
  recoverPendingRename,
  renameDedicatedDirectory,
  sanitizeDirectoryBase,
  shortEntityId,
} from './naming.js';
export {
  dedicatedBotsRoot,
  dedicatedDataRoot,
  dedicatedProjectsRoot,
  defaultProdUserDataDir,
  displayDedicatedPath,
  isDevProfileDir,
  resolveDedicatedRoot,
  type DedicatedRootOptions,
  type DedicatedRootResolution,
} from './roots.js';
export {
  assertDirectoryWithinRoot,
  assertRegularFileWithin,
  verifyOwnerMarker,
  writeOwnerMarker,
} from './validate.js';
