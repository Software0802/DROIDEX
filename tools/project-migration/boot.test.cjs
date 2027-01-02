// Runs against the built sidecar in CI with a new HOME and no live CLI accounts.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const os = require('node:os');
const { test } = require('node:test');
const { fs, path } = require('./files.cjs');
const { fixture, projectId, put } = require('./fixture.cjs');

const sidecar = path.resolve(__dirname, '../../sidecar/dist/sidecar.mjs');

async function boot(profile, env, protocol) {
  const token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [sidecar], {
    env: { ...env, DROIDEX_USER_DATA_DIR: profile, DROIDEX_HISTORY_DIR: path.join(profile, 'history'),
      BRIDGE_TOKEN: token, CANVAS_ASSET_SECRET: token, BRIDGE_PORT: '0', BRIDGE_EXIT_ON_STDIN_CLOSE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = once(child, 'exit');
  let ws;
  let readyTimer;
  const requests = new Set();
  const events = [];
  function ask(command, type) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        requests.delete(waiter);
        const recent = events.slice(-8).map(({ type }) => type).join(', ');
        reject(new Error(`No ${type} from sidecar. Recent events: ${recent}. ${stderr}`));
      }, 15_000);
      function waiter(event) {
        if (event.requestId && event.requestId !== command.requestId) return;
        if (event.type !== type && !(event.requestId && event.ok === false)) return;
        clearTimeout(timeout);
        requests.delete(waiter);
        if (event.type === type) resolve(event);
        else reject(new Error(`${command.type} failed: ${event.message ?? event.error}`));
      }
      requests.add(waiter);
      ws.send(JSON.stringify(command));
    });
  }
  try {
    const ready = new Promise((resolve, reject) => {
      readyTimer = setTimeout(() => reject(new Error(`Sidecar startup timed out. ${stderr}`)), 15_000);
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        const port = /SIDECAR_READY (\d+)/.exec(stdout)?.[1];
        if (port) resolve(port);
      });
    });
    const port = await Promise.race([ready, exited.then(([code]) => { throw new Error(`Early sidecar exit ${code}. ${stderr}`); })]);
    ws = new WebSocket(`ws://127.0.0.1:${port}?token=${token}&bridgeProtocol=${protocol}`);
    ws.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      // Project and automation events are batched. Bot commands reply directly.
      const payloads = message.type === 'events.batch' ? message.events.map(({ event }) => event) : [message];
      for (const event of payloads) {
        events.push(event);
        for (const waiter of requests) waiter(event);
      }
    });
    await once(ws, 'open', { signal: AbortSignal.timeout(15_000) });
    const projects = await ask({ type: 'projects.list' }, 'projects.snapshot');
    assert.deepEqual(projects.projects.map(({ id }) => id), [projectId]);
    assert.equal(projects.projects[0].paused, true);
    const plan = await ask({ type: 'project.plan.read', projectId, requestId: 'plan' }, 'project.plan.result');
    assert.equal(plan.ok, true, plan.error);
    assert.equal(plan.plan.tasks[0].title, 'Verify the copy');
    const roster = await ask({ type: 'bot.list', requestId: 'bots' }, 'bot.roster');
    assert.equal(roster.bots.length, 1);
    // Reading Home history leaves the harness catalog alone. The Customize
    // snapshot explicitly probes installed CLIs and their logins on request.
    const home = await ask({ type: 'bot.home.read', botId: roster.bots[0].botId, requestId: 'home' }, 'bot.home.page');
    assert.deepEqual(home.messages, []);
    const automations = await ask({ type: 'automations.list', requestId: 'automations' }, 'automations.snapshot');
    assert.deepEqual(automations.snapshot.automations, []);
    const health = await fetch(`http://127.0.0.1:${port}/health?token=${token}`);
    assert.equal(health.ok, true);
    const { workingSessions, reportWakesDue } = await health.json();
    assert.deepEqual({ workingSessions, reportWakesDue }, { workingSessions: 0, reportWakesDue: 0 });
  } finally {
    clearTimeout(readyTimer);
    ws?.close();
    const stopTimer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.stdin.end();
    try {
      const [code, signal] = await exited;
      assert.equal(code, 0, signal || stderr);
    } finally {
      clearTimeout(stopTimer);
    }
  }
  assert.doesNotMatch(stderr, /already has an active writer/);
  assert.equal(fs.existsSync(path.join(profile, 'dedicated', '.writer.lock')), false);
  assert.equal(events.some((event) => event.type === 'session.created' ||
    (event.type === 'session.updated' && event.session.streaming)), false);
  const invocations = fs.existsSync(env.MIGRATION_INVOCATIONS)
    ? fs.readFileSync(env.MIGRATION_INVOCATIONS, 'utf8')
    : '';
  assert.equal(invocations, '', 'Unexpected startup CLI calls');
}

test('the built sidecar loads Bots and keeps the migrated Project idle across restarts',
  { skip: !process.env.CI_MIGRATION_BOOT, timeout: 75_000 }, async (t) => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'project-migration-boot-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const data = fixture(root);
    const home = path.join(root, 'home');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(root, 'repo'));
    fs.mkdirSync(path.join(root, 'worker'));
    for (const name of ['codex', 'droid', 'claude', 'gh', 'opencode', 'copilot', 'grok', 'devin']) {
      put(root, 'bin/' + name, '#!/bin/sh\n' +
        'if [ "$1" = "--version" ]; then printf "0.180.0\\n"; exit 0; fi\n' +
        'printf "%s %s %s\\n" "${0##*/}" "${1-}" "${2-}" >> "$MIGRATION_INVOCATIONS"\nexit 1\n');
      fs.chmodSync(path.join(bin, name), 0o700);
    }
    const env = {
      HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, TMPDIR: root,
      PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_TERMINAL_PROMPT: '0',
      MIGRATION_INVOCATIONS: path.join(root, 'invocations'),
    };
    const run = (...args) => JSON.parse(execFileSync(process.execPath, [
      '--experimental-transform-types', path.join(__dirname, 'migrate.cjs'), ...args,
    ], { env, encoding: 'utf8' }));
    const { seal } = run('pack', data.source, data.specPath, data.output);
    run('enable', data.output, seal);
    const { readBridgeProtocolVersion } = await import('../readBridgeProtocolVersion.mjs');
    const protocol = readBridgeProtocolVersion();
    await boot(data.targetProfile, env, protocol);
    for (let restart = 0; restart < 3; restart++) await boot(data.targetProfile, env, protocol);
  });
