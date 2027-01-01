// Starts the installed background service as the app does and asks it, over the
// app's own protocol, to install each agent and then to find it.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const PROTOCOL = 18;
const HARNESSES = ['claude', 'codex', 'devin', 'opencode', 'copilot', 'grok', 'antigravity'];
const INSTALL_TIMEOUT_MS = 10 * 60_000;

const token = randomBytes(32).toString('hex');
const sidecar = spawn(process.execPath, ['/opt/droidex-dev/resources/sidecar/dist/sidecar.mjs'], {
  env: {
    ...process.env,
    BRIDGE_PORT: '0',
    BRIDGE_TOKEN: token,
    CANVAS_ASSET_SECRET: token,
    BRIDGE_EXIT_ON_STDIN_CLOSE: '1',
    DROIDEX_USER_DATA_DIR: join(homedir(), '.config', 'DROIDEX Dev'),
  },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const port = await new Promise((resolve, reject) => {
  sidecar.once('exit', (code) => reject(new Error(`the service exited with ${code}`)));
  sidecar.stdout.on('data', (chunk) => {
    const ready = /SIDECAR_READY (\d+)/.exec(String(chunk));
    if (ready) resolve(ready[1]);
  });
});

const socket = new WebSocket(`ws://127.0.0.1:${port}?token=${token}&bridgeProtocol=${PROTOCOL}`);
const waiting = new Set();
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  for (const { event } of message.events ?? []) {
    if (event.type.endsWith('install.progress')) console.log(`  | ${event.line}`);
    for (const waiter of waiting) waiter(event);
  }
});
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve);
  socket.addEventListener('error', () => reject(new Error('no connection to the service')));
});

// Sends a command and resolves with the first event that matches.
function ask(command, matches) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no answer to ${command.type}`)),
      INSTALL_TIMEOUT_MS,
    );
    const waiter = (event) => {
      if (!matches(event)) return;
      clearTimeout(timer);
      waiting.delete(waiter);
      resolve(event);
    };
    waiting.add(waiter);
    socket.send(JSON.stringify(command));
  });
}

const environment = async () =>
  (await ask({ type: 'env.detect' }, (event) => event.type === 'env.report')).report;

const failures = [];
const { availableChannels } = await environment();
console.log(`offered installers: ${availableChannels.join(', ')}`);
if (availableChannels.join() !== 'script') failures.push('expected only the script installers');

console.log('== droid');
const droid = await ask(
  { type: 'cli.install', channel: 'script' },
  (event) => event.type === 'cli.install.done',
);
if (!droid.ok) failures.push(`droid: the installer exited with ${droid.exitCode}`);

for (const provider of HARNESSES) {
  console.log(`== ${provider}`);
  try {
    const done = await ask(
      { type: 'harness.cli.install', provider, channel: 'script' },
      (event) => event.type === 'harness.cli.install.done' && event.provider === provider,
    );
    if (!done.ok) failures.push(`${provider}: the installer exited with ${done.exitCode}`);
  } catch (error) {
    failures.push(`${provider}: ${error.message}`);
  }
}

// What the app itself then shows, not what the installers claimed.
const { cli } = await environment();
const { clis } = await ask(
  { type: 'harness.cli.check' },
  (event) => event.type === 'harness.cli.report',
);
const found = [{ provider: 'droid', installed: cli.present, path: cli.path, version: cli.version }];
for (const state of [...found, ...clis]) {
  console.log(`${state.provider}: ${state.installed ? `${state.version} at ${state.path}` : 'missing'}`);
  if (!state.installed || !state.version) failures.push(`${state.provider}: not found with a version`);
}

sidecar.kill('SIGKILL');
if (failures.length > 0) {
  console.error(`FAILED:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('every agent installed without npm');
process.exit(0);
