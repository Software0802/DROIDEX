import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { build as esbuild } from 'esbuild';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

import { initWorktreeRepo } from '../testing/projectRuntimeFixture.js';
import {
  CrossProjectAccessError,
  DowngradeProtectionError,
  parseProvenanceHeader,
  PROJECT_STORAGE_FORMAT_VERSION,
  recordFingerprint,
  UnrecoverableProjectStoreError,
} from './projectIsolation.js';
import { ProjectService } from './ProjectService.js';
import { ProjectStore, type MigrationStage } from './projectStore.js';
import type { ProjectRecord } from './types.js';

async function tempRoot(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'droidex-isolation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeRecord(overrides: Partial<ProjectRecord> & { cwd: string }): ProjectRecord {
  const now = overrides.createdAt ?? 1_700_000_000_000;
  return {
    id: overrides.id ?? randomUUID(),
    name: overrides.name ?? 'Sample',
    goal: overrides.goal ?? 'Fix offline export blank pages',
    cwd: overrides.cwd,
    lead: overrides.lead ?? { provider: 'droid' },
    tasks: overrides.tasks ?? [],
    wakes: overrides.wakes ?? [],
    inbox: overrides.inbox ?? [],
    waiting: overrides.waiting ?? [],
    createdAt: now,
    updatedAt: overrides.updatedAt ?? now,
    ...(overrides.integrationBranch ? { integrationBranch: overrides.integrationBranch } : {}),
    ...(overrides.earlierLeads ? { earlierLeads: overrides.earlierLeads } : {}),
    ...(overrides.heldLead ? { heldLead: overrides.heldLead } : {}),
    ...(overrides.downgradeProtection
      ? { downgradeProtection: overrides.downgradeProtection }
      : {}),
    ...(overrides.copiedProvenance ? { copiedProvenance: overrides.copiedProvenance } : {}),
    ...(overrides.archivedAt !== undefined ? { archivedAt: overrides.archivedAt } : {}),
  };
}

async function snapshotFiles(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (current: string, prefix: string) => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else if (entry.isFile()) out.set(rel, await readFile(full, 'utf8'));
    }
  };
  await walk(dir, '');
  return out;
}

const PLAN_REPO_A = [
  '# PLAN',
  'goal: Repo A goal',
  '## T1: Fix export in Repo A',
  'owner: builder',
  'harness: claude',
  'order: 1',
  'done when: Repo A export passes',
  'assumptions: none',
  '',
].join('\n');

const PLAN_REPO_B = [
  '# PLAN',
  'goal: Repo B goal',
  '## T1: Fix parser in Repo B',
  'owner: builder',
  'harness: codex',
  'order: 1',
  'done when: Repo B parser passes',
  'assumptions: none',
  '',
].join('\n');

test('inspectReadOnly never writes back, repairs, or migrates anything on disk', async (t) => {
  const root = await tempRoot(t);
  const projectsRoot = join(root, 'projects');
  await mkdir(projectsRoot, { recursive: true });
  const record = makeRecord({ cwd: root, name: 'Legacy Readonly' });
  await mkdir(join(projectsRoot, record.id), { recursive: true });
  await writeFile(join(projectsRoot, record.id, 'PLAN.md'), PLAN_REPO_A);
  await writeFile(
    join(projectsRoot, 'records.json'),
    JSON.stringify([{ ...record, goalWakes: 4, futureVendorMeta: { tier: 'gold' } }]),
  );

  const before = await snapshotFiles(projectsRoot);
  const storeInspection = await new ProjectStore(
    join(projectsRoot, 'records.json'),
  ).inspectReadOnly();
  const serviceInspection = await ProjectService.inspectReadOnly(projectsRoot);
  const after = await snapshotFiles(projectsRoot);

  assert.deepEqual(after, before);
  assert.equal(storeInspection.storageMode, 'legacy-only');
  assert.equal(storeInspection.indexState, 'missing');
  assert.equal(storeInspection.records.length, 1);
  assert.deepEqual(storeInspection.envelopes[0].preservedUnknownFields, {
    futureVendorMeta: { tier: 'gold' },
  });
  assert.equal(serviceInspection.planStates[record.id], 'valid');
  assert.equal(existsSync(join(projectsRoot, 'index.json')), false);
  assert.equal(existsSync(join(projectsRoot, record.id, 'record.json')), false);
  assert.equal(existsSync(join(projectsRoot, record.id, 'LEAD.md')), false);
});

test('legacy migration preserves unknown fields, migrates ultra/wake-cap/retired fields, verifies backup, and writes per-project records', async (t) => {
  const root = await tempRoot(t);
  const projectsRoot = join(root, 'projects');
  await mkdir(projectsRoot, { recursive: true });
  const record = makeRecord({
    cwd: root,
    name: 'Legacy Ultra',
    tasks: [
      {
        id: 'T1',
        state: 'queued',
        workers: [
          {
            id: 'W1',
            label: 'builder',
            harness: 'claude',
            state: 'queued',
            queuedAt: 100,
            queuedLaunch: {
              harness: 'claude',
              model: 'claude-opus-4-6',
              effort: 'xhigh',
              restart: false,
            },
          },
        ],
      },
    ],
  });
  const legacyPayload = [
    {
      ...record,
      goalWakes: 7,
      customExternalRef: { key: 'EXT-42', preserved: true },
      tasks: [
        {
          ...record.tasks[0],
          workers: [
            {
              ...record.tasks[0].workers[0],
              sharedWorktreeFrom: 'W0',
              queuedLaunch: {
                harness: 'claude',
                model: 'claude-opus-4-6',
                effort: 'ultra',
                restart: false,
              },
            },
          ],
        },
      ],
      waiting: [
        {
          id: 'cap-1',
          kind: 'wake-cap',
          text: 'Continue?',
          options: ['Continue', 'Stop'],
          createdAt: record.createdAt,
        },
      ],
    },
  ];
  await writeFile(join(projectsRoot, 'records.json'), JSON.stringify(legacyPayload));

  const service = await ProjectService.open(projectsRoot, () => undefined);
  assert.equal(service.list().length, 1);
  assert.equal(service.quarantinedProjects().length, 0);
  const loaded = service.find(record.id);
  assert.ok(loaded);
  assert.equal(loaded.tasks[0].workers[0].queuedLaunch?.effort, 'xhigh');
  assert.equal(loaded.tasks[0].workers[0].queuedLaunch?.ultracode, true);
  assert.equal(loaded.waiting.length, 0);
  assert.equal(existsSync(join(projectsRoot, 'records.legacy.backup.json')), true);
  assert.equal(existsSync(join(projectsRoot, 'index.json')), true);
  assert.equal(existsSync(join(projectsRoot, record.id, 'record.json')), true);

  // Subsequent save keeps preserved unknown fields intact in the per-project record.
  await service.rename(record.id, 'Legacy Ultra Renamed');
  const perProjectEnvelope = JSON.parse(
    await readFile(join(projectsRoot, record.id, 'record.json'), 'utf8'),
  );
  assert.equal(perProjectEnvelope.formatVersion, PROJECT_STORAGE_FORMAT_VERSION);
  assert.deepEqual(perProjectEnvelope.preservedUnknownFields, {
    customExternalRef: { key: 'EXT-42', preserved: true },
  });
});

test('single damaged project, bad field, or duplicate id is quarantined while healthy projects keep working', async (t) => {
  const root = await tempRoot(t);
  const projectsRoot = join(root, 'projects');
  await mkdir(projectsRoot, { recursive: true });

  const healthy = makeRecord({ cwd: root, name: 'Healthy Project' });
  const duplicateId = randomUUID();
  const dupA = makeRecord({ id: duplicateId, cwd: root, name: 'Dup A' });
  const dupB = makeRecord({ id: duplicateId, cwd: root, name: 'Dup B' });
  const badField = {
    ...makeRecord({ cwd: root, name: 'Bad Field' }),
    lead: { provider: 'not-a-provider' },
  };
  await writeFile(
    join(projectsRoot, 'records.json'),
    JSON.stringify([healthy, dupA, dupB, badField]),
  );

  const service = await ProjectService.open(projectsRoot, () => undefined);
  assert.deepEqual(
    service.list().map((p) => p.id),
    [healthy.id],
  );
  const reasons = service.quarantinedProjects().map((q) => q.reason);
  assert.ok(reasons.includes('duplicate-id'));
  assert.ok(reasons.includes('invalid-schema'));
  assert.equal(service.quarantinedProjects().filter((q) => q.projectId === duplicateId).length, 2);

  // Healthy project still saves normally; now add a second healthy project then corrupt its per-project file.
  const second = await service.create({
    name: 'Second Healthy',
    goal: 'Run independently',
    cwd: root,
    lead: { provider: 'droid' },
  });
  const corruptRaw = '{"formatVersion":2,"record":TRUNCATED';
  const secondRecordPath = join(projectsRoot, second.id, 'record.json');
  await writeFile(secondRecordPath, corruptRaw);

  const reopened = await ProjectService.open(projectsRoot, () => undefined);
  assert.deepEqual(
    reopened.list().map((p) => p.id),
    [healthy.id],
  );
  const corruptDiag = reopened.quarantinedProjects().find((q) => q.projectId === second.id);
  assert.ok(corruptDiag);
  assert.equal(corruptDiag.reason, 'invalid-json');
  assert.equal(corruptDiag.rawPayload, corruptRaw);

  // Saving the healthy project must NEVER erase or overwrite the quarantined project's raw file.
  await reopened.rename(healthy.id, 'Healthy Still Working');
  assert.equal(await readFile(secondRecordPath, 'utf8'), corruptRaw);
});

test('truncated records.json recovers latest per-project snapshots with cutoff, and reports unrecoverable when no snapshots exist', async (t) => {
  const root = await tempRoot(t);
  const withSnapshots = join(root, 'with-snapshots');
  let clock = 1_700_000_010_000;
  const service = await ProjectService.open(
    withSnapshots,
    () => undefined,
    () => clock,
  );
  const created = await service.create({
    name: 'Recoverable',
    goal: 'Survive records.json truncation',
    cwd: root,
    lead: { provider: 'droid' },
  });
  clock = 1_700_000_025_000;
  await service.rename(created.id, 'Recoverable V2');

  // Truncate records.json on disk.
  await writeFile(join(withSnapshots, 'records.json'), '[{"id":"truncated');

  const inspection = await ProjectService.inspectReadOnly(withSnapshots);
  assert.equal(inspection.legacyState, 'truncated-or-corrupt');
  assert.equal(inspection.recoveredFromSnapshots, true);
  assert.equal(inspection.recoveryCutoffAt, 1_700_000_025_000);
  assert.equal(inspection.unrecoverable, false);
  assert.equal(inspection.records.length, 1);
  assert.equal(inspection.records[0].name, 'Recoverable V2');

  const reopened = await ProjectService.open(withSnapshots, () => undefined);
  assert.equal(reopened.storageDiagnostics().recoveredFromSnapshots, true);
  assert.equal(reopened.storageDiagnostics().recoveryCutoffAt, 1_700_000_025_000);
  assert.equal(reopened.find(created.id)?.name, 'Recoverable V2');

  // Without any per-project snapshots, truncated records.json is explicitly unrecoverable.
  const withoutSnapshots = join(root, 'no-snapshots');
  await mkdir(withoutSnapshots, { recursive: true });
  await writeFile(join(withoutSnapshots, 'records.json'), '[{"id":"truncated');
  const unrecInspection = await ProjectService.inspectReadOnly(withoutSnapshots);
  assert.equal(unrecInspection.unrecoverable, true);
  assert.match(unrecInspection.unrecoverableReason ?? '', /truncated or corrupted/);
  await assert.rejects(
    ProjectService.open(withoutSnapshots, () => undefined),
    UnrecoverableProjectStoreError,
  );
});

test('migration interrupted at every breakpoint recovers cleanly to a single consistent writable state', async (t) => {
  const breakpoints: MigrationStage['stage'][] = [
    'before-backup',
    'after-backup',
    'after-project-staged',
    'before-switch',
    'after-switch',
  ];
  for (const crashStage of breakpoints) {
    const root = await tempRoot(t);
    const projectsRoot = join(root, 'projects');
    await mkdir(projectsRoot, { recursive: true });
    const a = makeRecord({ cwd: root, name: 'Alpha', createdAt: 1_000, updatedAt: 1_000 });
    const b = makeRecord({ cwd: root, name: 'Beta', createdAt: 2_000, updatedAt: 2_000 });
    const expectedHashes = new Map([
      [a.id, recordFingerprint(a)],
      [b.id, recordFingerprint(b)],
    ]);
    await writeFile(join(projectsRoot, 'records.json'), JSON.stringify([a, b]));

    const store = new ProjectStore(join(projectsRoot, 'records.json'));
    let failed = false;
    await assert.rejects(
      store.migrateLegacy({
        onStage: (event) => {
          if (event.stage === crashStage && !failed) {
            failed = true;
            throw new Error(`Simulated crash at ${crashStage}`);
          }
        },
      }),
      new RegExp(`Simulated crash at ${crashStage}`),
    );

    // Read-only inspection right after the crash sees both records intact and zero split-brain.
    const mid = await store.inspectReadOnly();
    assert.equal(mid.unrecoverable, false, crashStage);
    assert.equal(mid.records.length, 2, crashStage);

    // Reopening completes migration cleanly with exact fingerprints.
    const recovered = await ProjectService.open(projectsRoot, () => undefined);
    assert.equal(recovered.list().length, 2, crashStage);
    for (const [id, hash] of expectedHashes) {
      const rec = recovered.find(id);
      assert.ok(rec, `${crashStage} missing ${id}`);
      assert.equal(recordFingerprint(rec), hash, `${crashStage} hash mismatch for ${id}`);
    }
    assert.equal(existsSync(join(projectsRoot, 'index.json')), true, crashStage);
  }

  // Also test crash after first new write (index.json lost while per-project record.json holds the new write).
  const root = await tempRoot(t);
  const projectsRoot = join(root, 'projects');
  const service = await ProjectService.open(projectsRoot, () => undefined);
  const created = await service.create({
    name: 'Before Crash',
    goal: 'Persist first new write',
    cwd: root,
    lead: { provider: 'droid' },
  });
  await service.rename(created.id, 'After First New Write');
  await rm(join(projectsRoot, 'index.json'), { force: true });

  const afterIndexLoss = await ProjectService.open(projectsRoot, () => undefined);
  assert.equal(afterIndexLoss.find(created.id)?.name, 'After First New Write');
  assert.equal(existsSync(join(projectsRoot, 'index.json')), true);
});

test('two repos with same task T1 stay strictly isolated across writes, waiting items, and restarts', async (t) => {
  const root = await tempRoot(t);
  const repoA = join(root, 'repo-a');
  const repoB = join(root, 'repo-b');
  await mkdir(repoA);
  await mkdir(repoB);
  await initWorktreeRepo(repoA);
  await initWorktreeRepo(repoB);
  const projectsRoot = join(root, 'projects');

  const service = await ProjectService.open(projectsRoot, () => undefined);
  const projA = await service.create({
    name: 'Project A',
    goal: 'Repo A goal',
    cwd: repoA,
    lead: { provider: 'droid' },
  });
  const projB = await service.create({
    name: 'Project B',
    goal: 'Repo B goal',
    cwd: repoB,
    lead: { provider: 'droid' },
  });

  await service.writeFile(projA.id, 'PLAN.md', PLAN_REPO_A);
  await service.writeFile(projB.id, 'PLAN.md', PLAN_REPO_B);
  await service.writeFile(projA.id, 'notes/secret-a.md', 'Repo A private note');
  const { waitingId: waitA } = await service.askQuestion(
    projA.id,
    'Ship Repo A?',
    ['Yes', 'No'],
    'T1',
    () => undefined,
  );

  // Answering Project A's waiting item through Project B fails and does not touch Project A.
  await assert.rejects(service.answer(projB.id, waitA, 'Yes'), /no longer waiting on you/);

  // Reopen and verify T1 in both projects stayed completely separate.
  const reopened = await ProjectService.open(projectsRoot, () => undefined);
  assert.equal(reopened.read(projA.id).tasks[0].title, 'Fix export in Repo A');
  assert.equal(reopened.read(projA.id).tasks[0].state, 'waiting on you');
  assert.equal(reopened.read(projB.id).tasks[0].title, 'Fix parser in Repo B');
  assert.equal(reopened.read(projB.id).tasks[0].state, 'planned');
});

test('cross-project resource access is denied, and explicit read-only copy preserves provenance without inheriting permissions', async (t) => {
  const root = await tempRoot(t);
  const repoA = join(root, 'repo-a');
  const repoB = join(root, 'repo-b');
  await mkdir(repoA);
  await mkdir(repoB);
  const projectsRoot = join(root, 'projects');

  const service = await ProjectService.open(projectsRoot, () => undefined);
  const projA = await service.create({
    name: 'Alpha',
    goal: 'Goal A',
    cwd: repoA,
    lead: { provider: 'droid' },
  });
  const projB = await service.create({
    name: 'Beta',
    goal: 'Goal B',
    cwd: repoB,
    lead: { provider: 'droid' },
  });

  await service.writeFile(projA.id, 'notes/report-a.md', 'Evidence from Project A');
  const { waitingId: waitA } = await service.askQuestion(
    projA.id,
    'Approve A?',
    ['Yes', 'No'],
    undefined,
    () => undefined,
  );

  // Every cross-project resource kind is rejected.
  const crossKinds = [
    'file',
    'attachment',
    'cache',
    'thumbnail',
    'download',
    'notification',
    'log',
    'backup',
    'search',
  ] as const;
  for (const kind of crossKinds) {
    await assert.rejects(
      service.assertResourceAccess(projB.id, { kind, targetProjectId: projA.id }),
      CrossProjectAccessError,
      kind,
    );
  }
  await assert.rejects(
    service.assertResourceAccess(projB.id, { kind: 'waiting', waitingId: waitA }),
    CrossProjectAccessError,
  );
  await assert.rejects(
    service.assertResourceAccess(projB.id, {
      kind: 'file',
      path: join(projectsRoot, projA.id, 'notes', 'report-a.md'),
    }),
    CrossProjectAccessError,
  );
  await assert.rejects(
    service.assertResourceAccess(projB.id, {
      kind: 'attachment',
      path: join(repoA, 'secret.txt'),
    }),
    CrossProjectAccessError,
  );

  // Symlink planted inside Project B pointing to Project A is refused.
  const escapeLink = join(projectsRoot, projB.id, 'notes', 'link-to-a.md');
  await mkdir(join(projectsRoot, projB.id, 'notes'), { recursive: true });
  await symlink(join(projectsRoot, projA.id, 'notes', 'report-a.md'), escapeLink);
  await assert.rejects(
    service.assertResourceAccess(projB.id, { kind: 'file', path: escapeLink }),
    CrossProjectAccessError,
  );
  await assert.rejects(
    service.readFile(projB.id, 'notes/link-to-a.md'),
    /must not link to another Project file or folder/,
  );

  // Implicit cross-project copy is rejected.
  await assert.rejects(
    service.copyReadOnlyFromProject(projA.id, 'notes/report-a.md', projB.id, 'copied-a', {
      explicitlySelectedByUser: false,
    }),
    CrossProjectAccessError,
  );

  // Explicit user-selected read-only copy carries provenance, is immutable, and grants ZERO permissions on A.
  const provenance = await service.copyReadOnlyFromProject(
    projA.id,
    'notes/report-a.md',
    projB.id,
    'copied-a',
    { explicitlySelectedByUser: true },
  );
  assert.equal(provenance.sourceProjectId, projA.id);
  assert.equal(provenance.sourcePath, 'notes/report-a.md');
  assert.equal(provenance.readOnly, true);
  assert.deepEqual(provenance.inheritedPermissions, []);

  const copied = await service.readFile(projB.id, provenance.targetPath);
  const parsedHeader = parseProvenanceHeader(copied.content);
  assert.ok(parsedHeader);
  assert.equal(parsedHeader.sourceProjectId, projA.id);
  assert.deepEqual(parsedHeader.inheritedPermissions, []);
  assert.ok(copied.content.includes('Evidence from Project A'));

  // Read-only provenance copy cannot be overwritten in target Project.
  await assert.rejects(
    service.writeFile(projB.id, provenance.targetPath, 'Tampered', copied.version),
    CrossProjectAccessError,
  );
  // Target Project still has zero access to Project A after copying.
  await assert.rejects(
    service.assertResourceAccess(projB.id, { kind: 'file', targetProjectId: projA.id }),
    CrossProjectAccessError,
  );
});

test('downgrade protection blocks legacy blind writes and preserves active restrictions on downgrade reconciliation', async (t) => {
  const root = await tempRoot(t);
  const projectsRoot = join(root, 'projects');
  const service = await ProjectService.open(projectsRoot, () => undefined);

  const restricted = await service.create({
    name: 'Local Only Project',
    goal: 'Keep work strictly local',
    cwd: root,
    lead: { provider: 'droid' },
  });
  const unrestricted = await service.create({
    name: 'Normal Project',
    goal: 'Standard work',
    cwd: root,
    lead: { provider: 'droid' },
  });

  await service.setDowngradeProtection(restricted.id, {
    minWriterVersion: PROJECT_STORAGE_FORMAT_VERSION,
    reasons: ['Active local-only restriction (ruleRevision 1)'],
    ruleRevision: 1,
    activeRestrictions: 1,
    pendingIntents: 1,
    updatedAt: Date.now(),
  });

  // Legacy records.json mirror only exports compatible projects, never exposing the restricted project unprotected.
  const legacyMirror = JSON.parse(await readFile(join(projectsRoot, 'records.json'), 'utf8'));
  assert.deepEqual(
    legacyMirror.map((entry: { id: string }) => entry.id),
    [unrestricted.id],
  );
  assert.equal(existsSync(join(projectsRoot, 'downgrade-reconcile.json')), true);

  // Explicit downgrade reconciliation shows restricted project held read-only and blocks legacy takeover.
  const downgrade = await service.prepareDowngrade();
  assert.equal(downgrade.canLegacyTakeOver, false);
  assert.deepEqual(
    downgrade.compatibleRecords.map((r) => r.id),
    [unrestricted.id],
  );
  assert.equal(downgrade.heldReadOnlyProjects.length, 1);
  assert.equal(downgrade.heldReadOnlyProjects[0].projectId, restricted.id);
  assert.equal(downgrade.heldReadOnlyProjects[0].ruleRevision, 1);

  // A legacy v1 writer attempting a blind save is blocked without modifying any files on disk.
  const beforeDisk = await snapshotFiles(projectsRoot);
  const legacyStore = new ProjectStore(join(projectsRoot, 'records.json'), { writerVersion: 1 });
  await assert.rejects(legacyStore.save(downgrade.compatibleRecords), DowngradeProtectionError);
  assert.deepEqual(await snapshotFiles(projectsRoot), beforeDisk);

  // Even if an external legacy tool tampers with records.json to re-inject the restricted project without its guard,
  // reopening rejects the legacy override and preserves the v2 record and its restrictions intact.
  const protectedRecord = service.find(restricted.id);
  assert.ok(protectedRecord);
  const stripped = { ...protectedRecord };
  delete stripped.downgradeProtection;
  await writeFile(join(projectsRoot, 'records.json'), JSON.stringify([unrestricted, stripped]));

  const reopened = await ProjectService.open(projectsRoot, () => undefined);
  assert.ok(reopened.storageDiagnostics().downgradeBlockedLegacyOverrides.includes(restricted.id));
  const preserved = reopened.find(restricted.id);
  assert.ok(preserved?.downgradeProtection);
  assert.equal(preserved.downgradeProtection.activeRestrictions, 1);
  assert.equal(preserved.downgradeProtection.ruleRevision, 1);
});

async function loadRealBaseline771d245aProjectStore(workRoot: string): Promise<{
  ProjectStore: new (path: string) => {
    load(): Promise<ProjectRecord[]>;
    save(records: ProjectRecord[]): Promise<void>;
  };
}> {
  const baselineDir = join(workRoot, 'baseline-771d245a');
  const srcProjects = join(baselineDir, 'sidecar', 'src', 'projects');
  await mkdir(srcProjects, { recursive: true });
  const files = [
    'sidecar/src/projects/projectStore.ts',
    'sidecar/src/projects/atomicWrite.ts',
    'sidecar/src/projects/portRanges.ts',
    'sidecar/src/projects/projectInputs.ts',
    'sidecar/src/projects/types.ts',
  ];
  for (const rel of files) {
    const { stdout } = await execFileAsync('git', ['show', `771d245a:${rel}`], {
      cwd: REPO_ROOT,
      maxBuffer: 4 * 1024 * 1024,
    });
    const dest = join(baselineDir, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, stdout, 'utf8');
  }
  const outfile = join(baselineDir, 'baseline-projectStore.mjs');
  await esbuild({
    entryPoints: [join(srcProjects, 'projectStore.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    external: ['node:*'],
    alias: {
      '@droidex/protocol/wire': join(REPO_ROOT, 'packages', 'protocol', 'src', 'wire.ts'),
      '@droidex/protocol': join(REPO_ROOT, 'packages', 'protocol', 'src', 'index.ts'),
    },
    nodePaths: [join(REPO_ROOT, 'sidecar', 'node_modules'), join(REPO_ROOT, 'node_modules')],
  });
  return (await import(pathToFileURL(outfile).href)) as {
    ProjectStore: new (path: string) => {
      load(): Promise<ProjectRecord[]>;
      save(records: ProjectRecord[]): Promise<void>;
    };
  };
}

test('B5 real baseline 771d245a ProjectStore.load() opens v2 mirror cleanly (including non-Git & planned projects), and v2 re-upgrade preserves protected conditions & restrictions 100%', async (t) => {
  const root = await tempRoot(t);
  const nonGitDir = join(root, 'plain-folder');
  const gitDir = join(root, 'git-repo');
  await mkdir(nonGitDir, { recursive: true });
  await mkdir(gitDir, { recursive: true });
  await initWorktreeRepo(gitDir);

  const projectsRoot = join(root, 'projects');
  const service = await ProjectService.open(projectsRoot, () => undefined);

  // 1. Plain non-Git folder project (hasGit: false)
  const plainFolder = await service.create({
    name: 'Plain Research Folder',
    goal: 'Write local notes',
    cwd: nonGitDir,
    lead: { provider: 'droid' },
  });
  assert.equal(service.find(plainFolder.id)?.hasGit, false);

  // 2. Ordinary Git project with PLAN.md (carries doneWhenSnapshot / taskRevision: 1)
  const ordinaryGit = await service.create({
    name: 'Ordinary Git Repo',
    goal: 'Build feature',
    cwd: gitDir,
    lead: { provider: 'droid' },
  });
  await service.updatePlan(ordinaryGit.id, undefined, () => undefined, [
    {
      id: 'T1',
      title: 'Implement parser',
      owner: 'builder',
      harness: 'droid',
      order: 1,
      doneWhen: 'Parser tests pass',
      assumptions: ['Node 22'],
    },
  ]);

  // 3. Protected v2 project with active restriction AND acceptance conditions
  const protectedV2 = await service.create({
    name: 'Protected V2 Project',
    goal: '现在起只在本机做，修好离线导出',
    cwd: gitDir,
    lead: { provider: 'claude' },
  });
  await service.updateConditionsWithRevision(protectedV2.id, 0, [
    { id: 'C1', title: 'Repro blank page', kind: 'reproduction' },
    { id: 'C2', title: 'Verify fix', kind: 'fix-verification' },
  ]);

  // Load the REAL baseline 771d245a ProjectStore (with its real .strict() schema) and open records.json!
  const { ProjectStore: Baseline771Store } = await loadRealBaseline771d245aProjectStore(root);
  const legacyStore = new Baseline771Store(join(projectsRoot, 'records.json'));
  const legacyLoaded = await legacyStore.load();

  // Real baseline opens plain non-Git + ordinary Git cleanly; protected v2 project is held read-only out of mirror.
  assert.deepEqual(legacyLoaded.map((r) => r.id).sort(), [plainFolder.id, ordinaryGit.id].sort());

  // Real baseline mutates plainFolder's name and saves records.json!
  const editedLegacy = legacyLoaded.map((r) =>
    r.id === plainFolder.id
      ? { ...r, name: 'Renamed By 771d245a', updatedAt: r.updatedAt + 5_000 }
      : r,
  );
  await legacyStore.save(editedLegacy);

  // Upgrade back to v2: legacy rename is kept, hasGit:false preserved, AND protected v2 project retains 100% conditions & restrictions!
  const upgraded = await ProjectService.open(projectsRoot, () => undefined);
  assert.equal(upgraded.find(plainFolder.id)?.name, 'Renamed By 771d245a');
  assert.equal(upgraded.find(plainFolder.id)?.hasGit, false);
  const restoredProtected = upgraded.find(protectedV2.id);
  assert.ok(restoredProtected);
  assert.equal(restoredProtected.conditions?.length, 2);
  assert.equal(restoredProtected.conditions?.[0].id, 'C1');
  assert.equal(upgraded.activeRestrictions(protectedV2.id).length, 1);
  assert.equal(upgraded.activeRestrictions(protectedV2.id)[0].kind, 'local-only');
});

test('F7: corrupt index rebuild never overwrites original records.legacy.backup.json', async (t) => {
  const root = await tempRoot(t);
  const projectsRoot = join(root, 'projects');
  await mkdir(projectsRoot, { recursive: true });
  const a = makeRecord({ cwd: root, name: 'Original A' });
  const b = makeRecord({ cwd: root, name: 'Original B' });
  const originalLegacyJson = JSON.stringify([a, b]);
  await writeFile(join(projectsRoot, 'records.json'), originalLegacyJson);

  // Initial migration creates original 2-project backup.
  const service = await ProjectService.open(projectsRoot, () => undefined);
  assert.equal(
    await readFile(join(projectsRoot, 'records.legacy.backup.json'), 'utf8'),
    originalLegacyJson,
  );

  // Protect project B so records.json mirror shrinks to 1 project (A only).
  await service.ingestTrustedUserMessage(b.id, {
    text: '现在起只在本机',
    source: 'project.message',
  });
  const shrunkenMirror = JSON.parse(await readFile(join(projectsRoot, 'records.json'), 'utf8'));
  assert.equal(shrunkenMirror.length, 1);

  // Corrupt index.json and reopen (triggers index rebuild / migrateLegacy).
  await writeFile(join(projectsRoot, 'index.json'), '{CORRUPT INDEX');
  const rebuilt = await ProjectService.open(projectsRoot, () => undefined);
  assert.equal(rebuilt.list().length, 2);
  // Original 2-project backup MUST remain completely untouched!
  assert.equal(
    await readFile(join(projectsRoot, 'records.legacy.backup.json'), 'utf8'),
    originalLegacyJson,
  );
});

test('F1: ProjectStore.save only rewrites the modified project record.json among 30 projects', async (t) => {
  const root = await tempRoot(t);
  const projectsRoot = join(root, 'projects');
  const service = await ProjectService.open(projectsRoot, () => undefined);
  const ids: string[] = [];
  for (let i = 0; i < 30; i += 1) {
    const p = await service.create({
      name: `Proj-${String(i)}`,
      goal: `Goal ${String(i)}`,
      cwd: root,
      lead: { provider: 'droid' },
    });
    ids.push(p.id);
  }
  const beforeInodes = new Map<string, number>();
  for (const id of ids) {
    const st = await stat(join(projectsRoot, id, 'record.json'));
    beforeInodes.set(id, st.ino);
  }

  await service.rename(ids[0], 'Proj-0-Renamed');

  let rewrittenCount = 0;
  for (const id of ids) {
    const st = await stat(join(projectsRoot, id, 'record.json'));
    if (st.ino !== beforeInodes.get(id)) rewrittenCount += 1;
  }
  assert.equal(
    rewrittenCount,
    1,
    'Expected only the single renamed project record.json to be rewritten',
  );
});
