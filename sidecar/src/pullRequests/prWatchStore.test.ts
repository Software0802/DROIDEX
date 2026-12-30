import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { PrWatchService } from './PrWatchService.js';
import { PrWatchStore } from './prWatchStore.js';

const prUrl = 'https://github.com/o/r/pull/1';
const appSessionId = 'chat';
const target = { appSessionId, prUrl };
const refuseDelete =
  "CREATE TRIGGER refuse_delete BEFORE DELETE ON pr_watches BEGIN SELECT RAISE(ABORT, 'full'); END";
const refuseSave =
  "CREATE TRIGGER refuse_save BEFORE INSERT ON pr_watches BEGIN SELECT RAISE(ABORT, 'full'); END";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'pr-watch-'));
  const db = new DatabaseSync(join(dir, 'pr-watches.sqlite'));
  const events: unknown[] = [];
  const open = () =>
    new PrWatchService(
      new PrWatchStore(dir),
      {
        cwd: () => dir,
        canRunOutsideWatch: () => true,
        isAutoFixTurn: () => false,
        emit: (event) => events.push(event),
        deliver: async () => assert.fail('No delivery'),
      },
      async () => {
        throw new Error('offline');
      },
    );
  let service = open();
  t.after(async () => {
    db.close();
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    db,
    service,
    events,
    async restart() {
      await service.close();
      service = open();
      await service.check();
      return service;
    },
  };
}

test('failed changes leave followers and Auto-fix intact until a retry succeeds', async (t) => {
  const { service, db, restart, events } = await fixture(t);
  await service.set({ ...target, mode: 'notify' });
  const rows = db.prepare('SELECT * FROM pr_watches');
  const fail = async (change: Parameters<PrWatchService['set']>[0]) => {
    db.exec(refuseSave);
    db.exec(refuseDelete);
    const before = structuredClone(service.snapshot());
    const saved = rows.all();
    const updates = events.length;
    await assert.rejects(service.set(change), /full/);
    assert.deepEqual(service.snapshot(), before);
    assert.equal(events.length, updates);
    assert.deepEqual(rows.all(), saved);
    db.exec('DROP TRIGGER refuse_save; DROP TRIGGER refuse_delete');
  };
  await fail({ ...target, mode: 'fix' });
  await fail({ ...target, mode: 'once' });
  await fail({ prUrl, mode: 'notify', appSessionId: 'other' });
  await service.set({ ...target, mode: 'fix' });
  await fail({ ...target, mode: 'notify' });
  await fail({ ...target, mode: 'off' });
  await service.set({ prUrl, mode: 'notify', appSessionId: 'other' });
  await fail({ ...target, mode: 'off' });
  assert.ok(service.autoFixes(appSessionId));
  await service.set({ ...target, mode: 'off' });
  assert.deepEqual(service.status(appSessionId), []);
  assert.deepEqual((await restart()).snapshot()[0].chats, ['other']);
});

test('stopping every watch rolls back the shared PR when deleting the last PR fails', async (t) => {
  const { service, db, restart } = await fixture(t);
  await service.set({ ...target, mode: 'fix' });
  await service.set({ prUrl, mode: 'notify', appSessionId: 'other' });
  await service.set({ appSessionId, mode: 'notify', prUrl: 'https://github.com/o/r/pull/2' });
  db.exec(refuseDelete);
  const saved = service.snapshot();
  await assert.rejects(service.set({ appSessionId, mode: 'off' }), /full/);
  assert.ok(service.autoFixes(appSessionId));
  assert.deepEqual((await restart()).snapshot(), saved);
});

test('an old PR link cannot bring back Auto-fix when the initial repair failed', async (t) => {
  const { service, db, restart } = await fixture(t);
  await service.set({ ...target, mode: 'fix' });
  db.exec("INSERT INTO pr_watches SELECT pr_url || '#review', watch FROM pr_watches");
  db.exec(refuseDelete);
  const loaded = await restart();
  assert.ok(loaded.autoFixes(appSessionId));
  db.exec('DROP TRIGGER refuse_delete');
  await loaded.set({ ...target, mode: 'off' });
  assert.deepEqual((await restart()).snapshot(), []);
});

test('a PR without followers is backed up and retired before polling', async (t) => {
  const { db, restart } = await fixture(t);
  const empty = JSON.stringify({ prUrl, prNumber: 1, chats: [], handled: [] });
  db.prepare('INSERT INTO pr_watches VALUES (?, ?)').run(prUrl, empty);
  assert.deepEqual((await restart()).snapshot(), []);
  assert.deepEqual(db.prepare('SELECT * FROM pr_watches').all(), []);
  assert.equal(db.prepare('SELECT watch FROM pr_watches_backup').get()?.watch, empty);
});
