import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const [, , npm, logFile] = process.argv;
const log = openSync(logFile, 'w');
let app;
try {
  app = spawn(process.execPath, [npm, 'run', 'electron', '--', '--remote-debugging-port=4164'], {
    stdio: ['ignore', log, log],
    windowsHide: true,
  });
} finally {
  closeSync(log);
}
const stopped = new Promise((resolve, reject) => {
  app.once('error', reject);
  app.once('exit', (code, signal) => {
    resolve(new Error(`npm run electron exited with ${code ?? signal}`));
  });
});

try {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const result = await Promise.race([
      stopped,
      fetch('http://127.0.0.1:4164/json/list', { signal: AbortSignal.timeout(1000) })
        .then((response) => response.json())
        .catch(() => []),
    ]);
    if (result instanceof Error) throw result;
    if (result.some(({ type, url }) => type === 'page' && url.startsWith('http://127.0.0.1:4163/'))) {
      console.log('Electron opened from source in the standard Windows account.');
      process.exitCode = 0;
      break;
    }
    const error = await Promise.race([stopped, delay(1000)]);
    if (error) throw error;
  }
  if (process.exitCode !== 0) {
    throw new Error('The standard Windows account did not open an Electron development window.');
  }
} catch (error) {
  console.log(error.message);
  process.exitCode = 1;
} finally {
  if (app.pid && app.exitCode === null && app.signalCode === null) {
    spawnSync('taskkill.exe', ['/pid', String(app.pid), '/t', '/f'], { windowsHide: true });
  }
}
