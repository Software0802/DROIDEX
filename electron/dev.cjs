const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

const electron = require('electron');
const startUrl = process.env.ELECTRON_START_URL || 'http://127.0.0.1:1420';
const viteTarget = new URL(startUrl);
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const viteArgs = ['--host', viteTarget.hostname, '--port', viteTarget.port || '1420'];
const vite =
  process.platform === 'win32'
    ? spawn(process.execPath, [viteEntry(), ...viteArgs], devOptions())
    : spawn('npm', ['run', 'dev', '--', ...viteArgs], devOptions());

let electronProcess = null;
vite.on('error', fail);

waitFor(`${startUrl}/@vite/client`)
  .then(() => {
    electronProcess = spawn(
      electron,
      [...process.argv.slice(2), path.join(__dirname, 'main.cjs')],
      {
        ...devOptions(),
        env: { ...childEnv, ELECTRON_START_URL: startUrl },
      },
    );
    electronProcess.on('error', fail);
    electronProcess.on('exit', (code, signal) => {
      stop(vite);
      if (signal) console.error(`Electron exited from signal ${signal}`);
      process.exit(code ?? (signal ? 1 : 0));
    });
  })
  .catch(fail);

process.on('SIGINT', () => shutdown(130));
process.on('SIGTERM', () => shutdown(143));

function shutdown(code) {
  stop(electronProcess);
  stop(vite);
  process.exit(code);
}

function fail(error) {
  console.error(error.message);
  shutdown(1);
}

function stop(child) {
  if (child && !child.killed) child.kill();
}

function waitFor(url, timeoutMs = 30_000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - startedAt > timeoutMs) {
          reject(new Error(`Timed out waiting for ${url}`));
          return;
        }
        setTimeout(poll, 250);
      });
    };
    poll();
  });
}

function devOptions() {
  return { cwd: path.resolve(__dirname, '..'), stdio: 'inherit', env: childEnv };
}

function viteEntry() {
  return path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
}
