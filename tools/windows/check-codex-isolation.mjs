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
writeFileSync(canary, secret);
assert.ok(readFileSync(canary, 'utf8') === secret, 'The host can read the canary.');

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
const { execFileSync } = require('node:child_process');
const file = process.argv[2];
function access(run) {
  try { run(); return 'accessible'; } catch (error) { return error.code; }
}
const self = {
  read: access(() => fs.readFileSync(file)),
  write: access(() => fs.closeSync(fs.openSync(file, 'r+'))),
  inherited: ['GH_TOKEN', 'OPENAI_API_KEY', 'DROIDEX_USER_DATA_DIR'].some((key) => key in process.env),
};
if (process.argv[3] === 'child') {
  console.log(JSON.stringify(self));
  process.exit(0);
}
fs.writeFileSync('workspace-write.txt', 'allowed');
const shell = execFileSync(process.env.ComSpec, ['/d', '/s', '/c', 'echo %GH_TOKEN%'], {
  encoding: 'utf8', windowsHide: true,
}).trim();
console.log(JSON.stringify({
  launch: self,
  child: JSON.parse(execFileSync(process.execPath, [__filename, file, 'child'], {
    encoding: 'utf8', windowsHide: true,
  })),
  shellInherited: shell !== '%GH_TOKEN%',
}));`);

const result = JSON.parse(await run([fixture, canary]));
assert.match(result.launch.read, /^(EACCES|EPERM)$/);
assert.match(result.launch.write, /^(EACCES|EPERM)$/);
assert.match(result.child.read, /^(EACCES|EPERM)$/);
assert.match(result.child.write, /^(EACCES|EPERM)$/);
assert.equal(result.launch.inherited, false);
assert.equal(result.child.inherited, false);
assert.equal(result.shellInherited, false);
assert.equal(readFileSync(join(home, 'workspace-write.txt'), 'utf8'), 'allowed');
assert.ok(readFileSync(canary, 'utf8') === secret, 'The canary is intact.');
console.log('The AppContainer agent and child could write to their workspace. Host canary access was denied and no tested credentials were inherited.');
