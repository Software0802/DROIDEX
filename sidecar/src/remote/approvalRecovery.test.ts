import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { createApprovalRecovery } from './approvalRecovery.js';

test('clean restart issues a new generation and keeps only current grants', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'approval-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'state.json');
  const first = createApprovalRecovery(file);
  const old = await first.recoverOne({ deviceId: 'one', appSessionId: 'chat' });
  assert.equal(first.canDecide('one', 'chat', old), true);
  await first.closeCleanly();
  assert.equal(first.canDecide('one', 'chat', old), false);
  const next = createApprovalRecovery(file);
  assert.equal(await next.begin(), true);
  const current = next.epoch()!;
  assert.notEqual(current, old);
  assert.equal(next.canDecide('one', 'chat', old), false);
  assert.equal(next.canDecide('one', 'chat', current), true);
  next.revokeDevice('one');
  await next.closeCleanly();
  const restarted = createApprovalRecovery(file);
  assert.equal(await restarted.begin(), true);
  assert.equal(restarted.canDecide('one', 'chat', restarted.epoch()!), false);
});

test('failed checkpoint and abnormal exit cannot reactivate an older snapshot', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'approval-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'state.json');
  const initial = createApprovalRecovery(file);
  await initial.recoverOne({ deviceId: 'one', appSessionId: 'chat' });
  await initial.closeCleanly();
  let calls = 0;
  const failing = createApprovalRecovery(file, async (target, text) => {
    calls++;
    if (calls === 2) throw new Error('synthetic write failure');
    const { writeFileAtomically } = await import('../projects/atomicWrite.js');
    await writeFileAtomically(target, text);
  });
  assert.equal(await failing.begin(), true);
  const generation = failing.epoch()!;
  failing.revokeDevice('one');
  await assert.rejects(failing.closeCleanly());
  assert.equal(failing.canDecide('one', 'chat', generation), false);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).state, 'dirty');
  const restarted = createApprovalRecovery(file);
  assert.equal(await restarted.begin(), false);
  assert.equal(restarted.canDecide('one', 'chat', generation), false);
  await restarted.recoverOne({ deviceId: 'two', appSessionId: 'other' });
  assert.equal(restarted.canDecide('one', 'chat', restarted.epoch()!), false);
});

test('missing, corrupt and unclean states fail closed', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'approval-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'state.json');
  assert.equal(await createApprovalRecovery(file).begin(), false);
  await writeFile(file, '{bad');
  assert.equal(await createApprovalRecovery(file).begin(), false);
  await writeFile(file, JSON.stringify({ version: 1, state: 'dirty', grants: [{ deviceId: 'one', appSessionId: 'chat' }] }));
  assert.equal(await createApprovalRecovery(file).begin(), false);
});

test('a failed dirty marker never enables decisions in that run', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'approval-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'state.json');
  await writeFile(file, JSON.stringify({ version: 1, state: 'clean', grants: [{ deviceId: 'one', appSessionId: 'chat' }] }));
  const failing = createApprovalRecovery(file, async () => { throw new Error('synthetic write failure'); });
  assert.equal(await failing.begin(), false);
  assert.equal(failing.epoch(), undefined);
  assert.equal(failing.canDecide('one', 'chat', 'old'), false);
});

test('a revoked grant is not recovered after the dirty marker could not be saved', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'approval-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'state.json');
  await writeFile(file, JSON.stringify({ version: 1, state: 'clean', grants: [{ deviceId: 'one', appSessionId: 'chat' }] }));
  const failing = createApprovalRecovery(file, async () => { throw new Error('synthetic write failure'); });
  assert.equal(await failing.begin(), false);
  failing.revokeDevice('one');
  const restarted = createApprovalRecovery(file);
  assert.equal(await restarted.begin(), false);
});
