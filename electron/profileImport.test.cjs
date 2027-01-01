const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { afterEach, beforeEach, describe, it } = require('node:test');
const { finish, stage, status } = require('./profileImport.cjs');

const darwin = process.platform === 'darwin';

describe('importing an installed DROIDEX', { skip: !darwin }, () => {
  let home, old, history, profile, savedHome;

  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
  const tree = (root) =>
    fs
      .readdirSync(root, { recursive: true })
      .sort()
      .map((name) => {
        const info = fs.lstatSync(path.join(root, name));
        return [name, info.ino, info.mtimeMs, info.isFile() && read(root, name)];
      });
  const worker = { id: 'W1', state: 'queued' };
  const records = () => JSON.parse(read(profile, 'projects/records.json'));
  const beside = () => fs.readdirSync(path.dirname(profile)).sort();

  beforeEach(() => {
    savedHome = process.env.HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-import-'));
    process.env.HOME = home;
    const support = path.join(home, 'Library/Application Support');
    old = path.join(support, 'DROIDEX');
    history = path.join(home, '.factory/droidex');
    profile = path.join(support, 'DROIDEX Dev');
    write(
      path.join(old, 'projects/records.json'),
      JSON.stringify([
        { id: 'a', cwd: path.join(old, 'chats/x'), tasks: [{ workers: [worker] }], wakes: [1] },
        { id: 'b', cwd: '/repo', tasks: [], archivedAt: 5 },
      ]),
    );
    // One that older versions must not write is only in its own file.
    write(
      path.join(old, 'projects/c/record.json'),
      JSON.stringify({ formatVersion: 2, record: { id: 'c', cwd: '/repo', tasks: [] } }),
    );
    write(
      path.join(old, 'automations.json'),
      JSON.stringify({ automations: [{ title: 'Daily', enabled: true }] }),
    );
    write(path.join(old, 'agent-secrets.bin'), 'encrypted');
    for (const file of ['bot.json', '0f0e0d0c-0b0a-4908-8706-050403020100.json']) {
      const homeFolder = path.join(old, 'bot/home', file);
      const bot = { paused: false, homeFolder, commitments: [{}] };
      write(path.join(history, 'bot', file), JSON.stringify({ version: 2, bot }));
    }
    fs.mkdirSync(history, { recursive: true });
    const db = new DatabaseSync(path.join(history, 'session-index.sqlite'));
    db.exec('CREATE TABLE app_sessions (app_session_id TEXT, cwd TEXT)');
    db.prepare('INSERT INTO app_sessions VALUES (?, ?)').run('s', path.join(old, 'chats/x'));
    db.close();
    write(path.join(profile, 'mine.json'), 'mine');
  });

  afterEach(() => {
    process.env.HOME = savedHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('holds what would start by itself and leaves the old data alone', async () => {
    const before = [tree(old), tree(history)];
    await stage(profile);
    assert.equal(read(profile, 'mine.json'), 'mine');
    finish(profile);
    const own = JSON.parse(read(profile, 'projects/c/record.json')).record;
    assert.equal(own.paused, true);
    assert.equal(typeof own.archivedAt, 'number');

    assert.deepEqual([tree(old), tree(history)], before);
    const [active, putAway] = records();
    assert.equal(active.paused, true);
    assert.ok(active.archivedAt);
    assert.deepEqual(active.wakes, [1]);
    assert.equal(active.cwd, path.join(profile, 'chats/x'));
    assert.deepEqual([putAway.archivedAt, putAway.paused], [5, undefined]);
    assert.equal(JSON.parse(read(profile, 'automations.json')).automations[0].enabled, false);
    assert.equal(fs.existsSync(path.join(profile, 'agent-secrets.bin')), false);
    const bots = fs.readdirSync(path.join(profile, 'history/bot'));
    assert.equal(bots.length, 2);
    for (const file of bots) {
      const { bot } = JSON.parse(read(profile, 'history/bot', file));
      assert.equal(bot.paused, true);
      assert.equal(bot.homeFolder, path.join(profile, 'bot/home', file));
    }
    const result = JSON.parse(read(profile, 'import-result.json'));
    assert.equal(result.botPaused, true);
    assert.deepEqual(result.signIns, ['Passwords & keys']);
  });

  it('refuses while the old app runs, and only then', async () => {
    const app = path.join(home, 'DROIDEX');
    fs.copyFileSync('/bin/sleep', app);
    fs.chmodSync(app, 0o755);
    const child = spawn(app, ['60']);
    try {
      await once(child, 'spawn');
      fs.symlinkSync(`host.local-${child.pid}`, path.join(old, 'SingletonLock'));
      assert.equal(status(profile).running, true);
      await assert.rejects(stage(profile), /Quit DROIDEX first/);
    } finally {
      child.kill();
      await once(child, 'exit');
    }
    // A crash leaves the lock behind.
    assert.equal(status(profile).running, false);
  });

  it('keeps the profile when the old data is damaged, and works once it is not', async () => {
    const file = path.join(old, 'usage.sqlite');
    write(file, 'not a database, only text that is long enough to be read as one');
    await assert.rejects(stage(profile));
    finish(profile);
    assert.deepEqual(beside(), ['DROIDEX', 'DROIDEX Dev']);
    assert.equal(read(profile, 'mine.json'), 'mine');

    fs.rmSync(file);
    await stage(profile);
    finish(profile);
    assert.equal(records().length, 2);
  });

  it('brings over the rest beside projects in a shape it does not know', async () => {
    const [known] = JSON.parse(read(old, 'projects/records.json'));
    const list = [known, { id: 'x', cwd: '/repo', tasks: { T1: {} } }, { id: 'y', name: 'Y' }];
    write(path.join(old, 'projects/records.json'), JSON.stringify(list));
    write(path.join(old, 'projects/d/record.json'), '{"formatVersion":2,"record":');
    await stage(profile);
    finish(profile);
    assert.equal(records()[0].paused, true);
    assert.deepEqual(records()[1].tasks, { T1: {} });
    assert.deepEqual(records()[2], { id: 'y', name: 'Y' });
    assert.equal(read(profile, 'projects/d/record.json'), '{"formatVersion":2,"record":');
  });

  it('never uses a copy that was cut off', () => {
    write(path.join(`${profile}.import`, 'projects/records.json'), '[]');
    finish(profile);
    assert.equal(read(profile, 'mine.json'), 'mine');
  });

  it('finishes a swap that a crash cut in two, and keeps what was there', async () => {
    await stage(profile);
    const { previous } = JSON.parse(read(`${profile}.import`, 'import-ready.json'));
    fs.renameSync(profile, previous);
    fs.mkdirSync(path.join(profile, 'Logs'), { recursive: true });
    finish(profile);
    assert.equal(records().length, 2);
    assert.equal(read(previous, 'mine.json'), 'mine');
  });

  it('still says what to do when a crash came right after the swap', async () => {
    await stage(profile);
    fs.renameSync(profile, `${profile}.old`);
    fs.renameSync(`${profile}.import`, profile);
    finish(profile);
    finish(profile);
    assert.deepEqual(JSON.parse(read(profile, 'import-result.json')).automationsOff, ['Daily']);
  });
});
