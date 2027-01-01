const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The sidecar bundles this module and is told the profile in its environment. The
// host has to arrive at the same identity from the folder Electron gives it, which
// off the Mac (or under XDG_CONFIG_HOME) is not where a Mac would keep it. Two
// identities would let one instance refuse, or delete, its own temporary worktrees.
test('the main process and the sidecar read one instance identity', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-identity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const config = path.join(root, 'xdg-config');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: config };
  delete env.DROIDEX_USER_DATA_DIR;
  const run = (script, extra) => {
    const result = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      timeout: 15_000,
      env: { ...env, ...extra },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.match(/^identity=(.+)$/m)?.[1];
  };
  const file = (name) => JSON.stringify(path.join(__dirname, name));
  const print = `process.stdout.write('identity=' + require(${file('instanceIdentity.cjs')}).instanceIdentity() + '\\n');process.exit(0);`;

  // The stub's appData stands in for the folder Electron derives from XDG_CONFIG_HOME.
  const host = run(
    `const stub = require(${file('mainBootEval.cjs')});
     stub.installElectronStub(stub.createElectronStub({
       appRoot: ${JSON.stringify(path.resolve(__dirname, '..'))},
       userData: ${JSON.stringify(config)},
       version: '0.0.0',
     }), ${JSON.stringify(root)});
     require(${file('main.cjs')});
     ${print}`,
  );
  const profile = path.join(config, 'appData', 'DROIDEX');
  const sidecar = run(print, { DROIDEX_USER_DATA_DIR: profile });

  assert.equal(host, sidecar);
  assert.equal(fs.readFileSync(path.join(profile, 'instance-id'), 'utf8').trim(), host);
  assert.equal(fs.existsSync(path.join(home, 'Library')), false);
});
