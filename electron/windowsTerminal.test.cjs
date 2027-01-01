const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { createTerminalManager } = require('./terminal.cjs');

test(
  'Windows ConPTY sends Ctrl+C to the foreground command and keeps the shell open',
  { skip: process.platform !== 'win32', timeout: 20_000 },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'DROIDEX 终端-'));
    const manager = createTerminalManager();
    t.after(async () => {
      manager.closeAll();
      await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
    });
    await writeFile(
      join(cwd, 'interrupt.cjs'),
      `process.on('SIGINT', () => { console.log('command-received-sigint'); process.exit(0); });
console.log('command-is-running');
setInterval(() => {}, 1000);`,
    );
    const { id } = await manager.create({ appSessionId: 'windows-terminal', cwd });
    const changes = new EventEmitter();
    let output = '';
    const unsubscribe = manager.subscribe(id, (event) => {
      if (event.data) output += event.data;
      changes.emit('output');
    });
    t.after(unsubscribe);
    const expectOutput = async (marker) => {
      while (!output.includes(marker)) await once(changes, 'output', { signal: t.signal });
    };

    manager.write(id, 'node interrupt.cjs\r');
    await expectOutput('command-is-running');
    assert.equal(await manager.hasChildren(id), true);
    manager.write(id, '\x03');
    await expectOutput('command-received-sigint');
    manager.write(id, 'node -e "console.log(\'after-cancel-\'+(28+14))"\r');
    await expectOutput('after-cancel-42');
    assert.equal(manager.summary(id).exited, false);
  },
);
