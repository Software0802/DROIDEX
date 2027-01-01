import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  appContainerProfileCommand,
  sandboxedCodexCommand,
} from '../../electron/windowsCodexSandbox.cjs';
import { windowsSystemFile } from '../../electron/windowsPowerShell.cjs';

const root = mkdtempSync(join(tmpdir(), 'DROIDEX 隔离测试-'));
const home = join(root, 'Codex 工作区');
const host = join(root, '宿主资料');
mkdirSync(join(home, 'tmp'), { recursive: true });
mkdirSync(host);
const runtime = join(home, 'node.exe');
copyFileSync(process.execPath, runtime);

const profile = appContainerProfileCommand();
const sid = execFileSync(profile.file, profile.args, { encoding: 'utf8', windowsHide: true }).trim();
assert.match(sid, /^S-1-15-2-(?:\d+-)*\d+$/);
execFileSync(windowsSystemFile('icacls.exe'), [home, '/grant', `*${sid}:(OI)(CI)M`], {
  stdio: 'inherit',
  windowsHide: true,
});
execFileSync(windowsSystemFile('icacls.exe'), [home, '/setintegritylevel', '(OI)(CI)L'], {
  windowsHide: true,
});

const secret = randomBytes(24).toString('hex');
const canary = join(host, 'host-api-key.txt');
const auth = join(host, 'cli-auth.json');
writeFileSync(canary, secret);
writeFileSync(auth, secret);
assert.ok([canary, auth].every((file) => readFileSync(file, 'utf8') === secret), 'The host can read both canaries.');

process.env.DROIDEX_WINDOWS_CODEX_HOME = home;
process.env.DROIDEX_WINDOWS_CODEX_OFFLINE = '1';
process.env.DROIDEX_CODEX_LAUNCH_DIAGNOSTICS = '1';
process.env.GH_TOKEN = secret;
process.env.OPENAI_API_KEY = secret;
process.env.DROIDEX_USER_DATA_DIR = host;

async function run(args) {
  const launch = sandboxedCodexCommand({ command: runtime, args }, home);
  try {
    const execution = promisify(execFile)(launch.command, launch.args, {
      cwd: home,
      env: launch.env,
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
    });
    execution.child.stdin.end();
    const { stdout } = await execution;
    return stdout;
  } catch (error) {
    const wrote = existsSync(join(home, 'workspace-write.txt'));
    throw new Error(
      `The isolated command failed (${error.code ?? error.signal}, workspace write reached: ${wrote}): ${error.stderr?.trim()}`,
    );
  }
}

assert.match((await run(['--version'])).trim(), /^v22\./);
console.log('The isolated Node runtime reported its version.');

const fixture = join(home, 'probe.cjs');
writeFileSync(fixture, String.raw`
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const files = process.argv.slice(2, 4);
function access(run) {
  try { run(); return 'accessible'; } catch (error) { return error.code; }
}
const self = {
  files: files.map((file) => ({
    read: access(() => fs.readFileSync(file)),
    write: access(() => fs.closeSync(fs.openSync(file, fs.constants.O_WRONLY))),
  })),
  inherited: ['GH_TOKEN', 'OPENAI_API_KEY', 'DROIDEX_USER_DATA_DIR'].some((key) => key in process.env),
};
if (process.argv[4] === 'child') {
  console.log(JSON.stringify(self));
  process.exit(0);
}
fs.writeFileSync('workspace-write.txt', 'allowed');
function runChild(program, args, env, verbatim) {
  const outputPath = 'child-probe-output.txt';
  const output = fs.openSync(outputPath, 'w');
  try {
    const result = spawnSync(program, args, {
      env, stdio: ['inherit', output, output], windowsHide: true, timeout: 4000,
      windowsVerbatimArguments: verbatim,
    });
    if (result.error) throw result.error;
    return { code: result.status, text: fs.readFileSync(outputPath, 'utf8').trim() };
  } finally {
    fs.closeSync(output);
    fs.unlinkSync(outputPath);
  }
}
function shell(command, env = process.env) {
  return runChild(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], env, true);
}
console.error('The isolated probe measured its own canary access. Starting its Node child.');
const node = runChild(process.execPath, ['--preserve-symlinks-main', __filename, ...files, 'child']);
if (node.code !== 0) throw new Error('The isolated Node child exited with ' + node.code);
console.error('The isolated Node child reported its access. Starting CMD.');
const shellEnvironment = shell('echo %GH_TOKEN%');
console.log(JSON.stringify({
  launch: self,
  child: JSON.parse(node.text),
  shellInherited: shellEnvironment.code !== 0 || shellEnvironment.text !== '%GH_TOKEN%',
  shellDenied: files.map((file) => shell('type "%DROIDEX_CANARY%"', { ...process.env, DROIDEX_CANARY: file }).code === 1),
}));`);

const result = JSON.parse(await run(['--preserve-symlinks-main', fixture, canary, auth]));
for (const processResult of [result.launch, result.child]) {
  assert.equal(processResult.files.length, 2);
  for (const file of processResult.files) {
    assert.match(file.read, /^(EACCES|EPERM)$/);
    assert.match(file.write, /^(EACCES|EPERM)$/);
  }
  assert.equal(processResult.inherited, false);
}
assert.equal(result.shellInherited, false);
assert.deepEqual(result.shellDenied, [true, true]);
assert.equal(readFileSync(join(home, 'workspace-write.txt'), 'utf8'), 'allowed');
assert.ok([canary, auth].every((file) => readFileSync(file, 'utf8') === secret), 'Both canaries are intact.');
console.log('The isolated agent wrote to its workspace. Windows denied the agent, CMD shell, and child access to the two host canaries. No tested credentials were inherited.');
