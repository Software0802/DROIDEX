import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { removeWorktree } from '../../../electron/gitWorktrees.cjs';
import { git } from '../gitWorktrees.js';
import { createThreadWorkspace } from '../projects/threadWorkspace.js';
import { createAgentProcessMonitor } from './createAgentProcessMonitor.js';
import { listListeningPorts } from './listeningPorts.js';
import { defaultCommandRunner } from './processTree.js';

const windowsOnly = { skip: process.platform !== 'win32', timeout: 25_000 };

function runNode(
  t: TestContext,
  code: string,
  cwd?: string,
  graceful = false,
  registerCleanup = true,
) {
  const child = spawn(process.execPath, ['-e', code], {
    cwd,
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const exited = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (graceful) child.stdin.end();
      else child.kill();
    }
    await exited;
  };
  if (registerCleanup) t.after(stop);
  assert.ok(child.pid);
  return { child, exited, stop, output: createInterface({ input: child.stdout }) };
}

const listener = `
const server = require('node:net').createServer();
server.listen(0, '127.0.0.1', () => console.log(process.pid + ' ' + server.address().port));`;

const sessionListener = `
const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(listener)}], {
  stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
});
child.on('error', (error) => { throw error; });
process.stdin.resume();
process.stdin.on('end', () => { child.kill(); });`;

async function cleanWorktree(root: string, holders: ReturnType<typeof runNode>[]) {
  for (const holder of holders) await holder.stop();
  await rm(root, { recursive: true, force: true });
}

test('closing a Windows session leaves unrelated listeners alive', windowsOnly, async (t) => {
  const unrelated = runNode(t, listener);
  const session = runNode(t, sessionListener, undefined, true);
  const reports = await Promise.all([once(unrelated.output, 'line'), once(session.output, 'line')]);
  const [unrelatedPid, unrelatedPort] = String(reports[0][0]).split(' ').map(Number);
  const [descendantPid, descendantPort] = String(reports[1][0]).split(' ').map(Number);
  const monitor = createAgentProcessMonitor({ emit: () => undefined });
  t.after(() => monitor.dispose());
  assert.ok(session.child.pid);
  monitor.track('owned-session', session.child.pid, () => session.child.exitCode === null);
  assert.equal(await monitor.hasOwnedProcesses('owned-session'), true);
  const ports = await listListeningPorts(defaultCommandRunner);
  assert.deepEqual(ports?.get(descendantPid), [descendantPort]);
  assert.deepEqual(ports?.get(unrelatedPid), [unrelatedPort]);

  await monitor.killSession('owned-session');
  const after = await listListeningPorts(defaultCommandRunner);
  assert.ok(after);
  assert.equal(after.has(descendantPid), false);
  assert.deepEqual(after.get(unrelatedPid), [unrelatedPort]);
  assert.equal(unrelated.child.exitCode, null);
});

test('Windows retains a worktree while a process uses it', windowsOnly, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'DROIDEX 占用-'));
  const holders: ReturnType<typeof runNode>[] = [];
  t.after(() => cleanWorktree(root, holders));
  await git(root, ['init', '-b', 'main']);
  await writeFile(join(root, 'tracked.txt'), 'tracked work');
  await git(root, ['add', '.']);
  await git(root, [
    '-c',
    'user.name=Walk',
    '-c',
    'user.email=walk@example.invalid',
    'commit',
    '-m',
    'base',
  ]);
  const { cwd } = await createThreadWorkspace({ cwd: root, title: 'occupied' });
  const holder = runNode(t, 'console.log("ready"); setInterval(() => {}, 1000)', cwd, false, false);
  holders.push(holder);
  await once(holder.output, 'line');

  assert.deepEqual(await removeWorktree(root, { path: cwd }), { ok: false, reason: 'unsafe' });
  assert.equal(await readFile(join(cwd, 'tracked.txt'), 'utf8'), 'tracked work');
  holder.child.kill();
  await holder.exited;
  assert.equal((await removeWorktree(root, { path: cwd })).ok, true);
});

test(
  'failed assertions promptly clean up Windows session and worktree processes',
  windowsOnly,
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'DROIDEX cleanup-'));
    const holders: ReturnType<typeof runNode>[] = [];
    t.after(() => cleanWorktree(root, holders));
    const session = runNode(t, sessionListener, undefined, true);
    const holder = runNode(
      t,
      'console.log("ready"); setInterval(() => {}, 1000)',
      root,
      false,
      false,
    );
    holders.push(holder);
    const [report] = await Promise.all([once(session.output, 'line'), once(holder.output, 'line')]);
    const descendantPid = Number(String(report[0]).split(' ')[0]);
    assert.ok(session.child.pid && holder.child.pid && descendantPid);

    const assertCleanup = async (label: string, pids: number[], cleanup: () => Promise<void>) => {
      const started = Date.now();
      const message = `synthetic ${label} failure`;
      await assert.rejects(
        async () => {
          try {
            assert.fail(message);
          } finally {
            await cleanup();
          }
        },
        (error: unknown) => error instanceof assert.AssertionError && error.message === message,
      );
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
          throw error;
        }
      };
      const remaining = pids.filter(alive);
      console.info(
        `[cleanup-regression] ${label} pids=${pids.join(',')} remaining=${remaining.join(',')} elapsedMs=${Date.now() - started} testPid=${process.pid}`,
      );
      assert.deepEqual(remaining, []);
      assert.ok(Date.now() - started < 5_000, `${label} cleanup took too long`);
    };

    await assertCleanup('session', [session.child.pid, descendantPid], session.stop);
    await assertCleanup('worktree', [holder.child.pid], () => cleanWorktree(root, holders));
  },
);
